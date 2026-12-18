import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { validateReport } from '../src/pine/report.ts';

const pathFor = name => new URL('./' + name, import.meta.url);
const reports = [
    ['ema-cross-full', 'EMA 交叉', 'ema-cross', 505440],
    ['rsi-reversal-full', 'RSI 反转', 'rsi-reversal', 505440],
    ['chan-30000', '缠论 MAX 近期', 'chanlun-max', 30000],
    ['chan-continuous-full', '缠论 MAX 全库', 'chanlun-max', 505440],
];

function audit(name, label, script, count) {
    const report = JSON.parse(readFileSync(pathFor(name + '.json'), 'utf8'));
    validateReport(report);
    const { stats, tradeSummary, chunks, trades, openTrades, range } = report;
    assert.equal(report.symbol, 'BTCUSDT');
    assert.equal(report.timeframe, '1m');
    assert.equal(report.script, script);
    assert.equal(report.bars, count);
    assert.equal(range.to, '2026-12-17T23:59:00.000Z');
    if (script === 'chanlun-max') assert.equal(report.inputs.p_max_cyc_bar, 0);
    let nextTime = Date.parse(range.from);
    let closed = 0;
    for (const chunk of chunks) {
        assert.equal(chunk.from, nextTime);
        assert.ok(chunk.bars > 0 && chunk.bars <= report.pageSize);
        nextTime += 60000 * chunk.bars;
        assert.equal(chunk.to, nextTime - 60000);
        closed += chunk.closed;
    }
    assert.equal(nextTime, Date.parse(range.to) + 60000);
    assert.equal(closed, trades.length);
    assert.equal(stats.wins + stats.losses + stats.evens, closed);
    assert.ok(Math.abs(tradeSummary.differenceFromEngine) < 0.00001, '逐笔盈亏与引擎有差额');
    assert.ok(Math.abs(stats.initialCapital + stats.netPnl + stats.openPnl - stats.equity) < 0.00001, '权益不一致');
    const fees = trades.reduce((sum, trade) => sum + (trade.commission ?? 0), 0);
    assert.ok(Math.abs(fees - tradeSummary.closedCommission) < 0.00001);
    const csv = readFileSync(pathFor(name + '.csv'), 'utf8').trimEnd().split(/\r?\n/).slice(1);
    const ledger = [...trades, ...openTrades];
    assert.equal(csv.length, ledger.length);
    for (const [index, trade] of ledger.entries()) {
        const fields = csv[index].split(',');
        const expected = [index + 1, trade.side, trade.entryPrice, trade.exitPrice ?? '', trade.qty, trade.profit ?? '',
            trade.commission ?? '', new Date(trade.entryTime).toISOString(),
            trade.exitTime == null ? '' : new Date(trade.exitTime).toISOString()];
        assert.deepEqual(fields, expected.map(String));
    }
    return `| [${label}](${name}.json) | ${count} | ${closed} / ${openTrades.length} | ${tradeSummary.winRate.toFixed(2)}% | ${stats.netPnl.toFixed(2)} | ${stats.equity.toFixed(2)} | ${stats.maxDrawdown.toFixed(2)} | ${fees.toFixed(2)} | [明细](${name}.csv) |`;
}

function summarize(status) {
    const rows = [];
    let failed = false;
    for (const [name, label, script, count] of reports) {
        if (!existsSync(pathFor(name + '.json')) || !existsSync(pathFor(name + '.csv'))) continue;
        try {
            rows.push(audit(name, label, script, count));
            console.log(name, '校验通过');
        } catch (error) {
            console.error(name, error.message);
            rows.push(`| ${label} | 校验未通过，请核对原始报告 | | | | | | | |`);
            failed = true;
        }
    }
    const body = [
        '# BTCUSDT 现货 1 分钟连续回测核对表',
        '',
        '数据截至 2026-12-17 23:59 UTC。全库从 2026-01-01 00:00 开始，近期样本从 2026-11-27 04:00 开始。',
        '',
        '| 策略 | 根数 | 已平 / 未平 | 胜率 | 净盈亏 | 权益 | 最大回撤 | 已平仓手续费 | CSV |',
        '|---|---:|---:|---:|---:|---:|---:|---:|---|',
        ...rows,
        '',
        rows.length < reports.length ? status : '',
        '',
        '核对范围包括分页时间、根数、交易笔数、逐笔净盈亏、手续费、权益和 CSV 与 JSON 一致性。此处为 PineTS 本机模拟，未与 TradingView 对照。各脚本采用自身资金单位，未做汇率核验。',
    ];
    writeFileSync(pathFor('回测核对表.md'), body.join('\n') + '\n', 'utf8');
    if (failed) process.exitCode = 1;
}

const job = Number(process.argv[2]);
if (Number.isSafeInteger(job) && job > 0) {
    while (!existsSync(pathFor('chan-continuous-full.csv'))) {
        try { process.kill(job, 0); } catch { break; }
        await delay(15000);
    }
    await delay(2000);
    summarize('缠论全库任务已停止，缺少完整输出。请查看 chan-continuous-full.err.log。');
} else {
    summarize('缠论全库尚无完整结果。请查看网页的「本机报告」或 chan-continuous-full.log。');
}
