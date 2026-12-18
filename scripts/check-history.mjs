import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { PineTS, Indicator } from 'pinets';
import { runHistory } from '../src/pine/history.ts';
import { toPineTS } from '../src/pine/compat.ts';
import { validateReport } from '../src/pine/report.ts';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const rows = JSON.parse(read('public/data/BTCUSDT-5m.json')).bars.slice(-3000);
const common = { symbol: 'BTCUSDT', tf: '5m', tfMs: 300000, rows, full: true, inputs: {}, pageSize: 137 };
const noop = () => {};
const text = 'strategy("for int index = 8")\n// for int foo = 0\n    for int index = 0 to 4';
assert.equal(toPineTS(text).code, text.replace('    for int index', '    for index'));
const chanSource = 'src/pine/chanlun-max.pine';
if (existsSync(new URL('../' + chanSource, import.meta.url))) {
    assert.equal(toPineTS(read(chanSource)).applied.length, 3);
}

for (const script of ['ema-cross', 'rsi-reversal']) {
    const source = read('src/pine/' + script + '.pine');
    const code = toPineTS(source).code;
    const request = { ...common, source, code, script };
    const raw = rows.map(([openTime, open, high, low, close, volume]) =>
        ({ openTime, open, high, low, close, volume, closeTime: openTime + common.tfMs - 1 }));
    const full = await new PineTS(raw, common.symbol, '5').run(new Indicator(code));
    const result = await runHistory(request, noop);
    validateReport(result);
    assert.equal(result.chunks.at(-1).bars, rows.length % common.pageSize);
    assert.ok(result.trades.length > 0);
    assert.equal(result.stats.netPnl, full.strategy.netprofit);
    assert.equal(result.stats.equity, full.strategy.equity);
    assert.equal(result.stats.maxDrawdown, full.strategy.max_drawdown);
    for (const [actual, expected] of [[result.trades, full.strategy.closedtrades], [result.openTrades, full.strategy.opentrades]]) {
        assert.deepEqual(actual.map(trade => [trade.entryTime, trade.entryPrice, trade.exitTime,
            trade.exitPrice, trade.profit, trade.commission, trade.side, trade.qty]),
            expected.map(trade => [trade.entry_time, trade.entry_price, trade.exit_time, trade.exit_price,
                trade.profit, trade.commission, trade.size > 0 ? 'long' : 'short', Math.abs(trade.size)]));
    }
    assert.throws(() => validateReport({ ...result, analysisBars: 200 }), /完整区间/);
    const damaged = structuredClone(result);
    damaged.trades[0].profit += 1;
    assert.throws(() => validateReport(damaged), /净盈亏/);
    await assert.rejects(runHistory({ ...request, rows: [rows[0], rows[2]] }, noop), /间断/);
    await assert.rejects(runHistory({ ...request, rows: [[0, 1, 2, 1, null, 0]] }, noop), /数值异常/);
    console.log(script, '5m 连续分页与单次执行一致', result.trades.length, '笔已平仓', result.openTrades.length, '笔未平仓');
}

const code = `//@version=6
strategy("费用检查", commission_type=strategy.commission.percent, commission_value=0.05)
if bar_index % 30 == 0
    strategy.entry("long", strategy.long, qty=0.01)
if bar_index % 30 == 10
    strategy.close("long")`;
const paid = await runHistory({ ...common, source: code, code, script: 'fees' }, noop);
assert.ok(paid.tradeSummary.closedCommission > 0);
assert.ok(Math.abs(paid.tradeSummary.differenceFromEngine) < 0.00001);
assert.equal(paid.trades.length, 100);
console.log('手续费、行情完整性及报告校验通过');
