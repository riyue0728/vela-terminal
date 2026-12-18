import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runHistory } from '../src/pine/history.ts';
import { toPineTS } from '../src/pine/compat.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(here, '..');
const dataDir = path.join(appDir, 'public', 'data');
const pineDir = path.join(appDir, 'src', 'pine');

function arg(name, dflt) {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}

const TF_MS = { '1m': 60_000, '5m': 300_000, '15m': 900_000, '1h': 3_600_000, '1d': 86_400_000 };

const scriptName = arg('pine', 'chanlun-max');
const symbol = arg('symbol', 'BTCUSDT');
const tf = arg('tf', '1m');
const barsArg = arg('bars', '');
const outFile = arg('out', '');
const csvFile = arg('csv', '');
const inputsJson = arg('inputs-json', '{}');
const chunkArg = arg('chunk', '');
const pageSize = Number(chunkArg || 2000);
if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw new Error('分页大小必须为正整数');
if (process.argv.includes('--warmup')) console.warn('同一运行上下文连续计算，已忽略旧的 --warmup 参数。');
const srcPath = path.join(pineDir, `${scriptName}.pine`);
if (!fs.existsSync(srcPath)) {
    console.error(`找不到脚本：${srcPath}`);
    process.exit(1);
}

const dataPath = path.join(dataDir, `${symbol}-${tf}.json`);
if (!fs.existsSync(dataPath)) {
    console.error(`找不到数据：${dataPath}`);
    process.exit(1);
}

console.log(`加载数据 ${path.basename(dataPath)} …`);
const raw = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
const tfMs = TF_MS[tf];
if (!tfMs) throw new Error('不支持的周期');
if (raw.symbol !== symbol || raw.timeframe !== tf || !Array.isArray(raw.bars)) throw new Error('本地行情文件与请求不匹配');
let rows = raw.bars;
if (barsArg) {
    const count = Number(barsArg);
    if (!Number.isSafeInteger(count) || count < 1 || count > rows.length) throw new Error('回测根数超出可用数据');
    rows = rows.slice(-count);
}
const rawSrc = fs.readFileSync(srcPath, 'utf8');
const compat = toPineTS(rawSrc);
console.log(`兼容层：${compat.applied.length ? compat.applied.join('；') : '无改动'}`);
for (const w of compat.warnings) console.log(`注意：${w}`);

const inputs = JSON.parse(inputsJson);
const report = await runHistory({
    script: scriptName, symbol, tf, tfMs, pageSize, rows, source: rawSrc, code: compat.code,
    inputs, full: process.argv.includes('--full'),
}, (processed, closed) => {
    console.log(`已处理 ${processed}/${rows.length} 根，已平仓 ${closed} 笔，RSS ${Math.round(process.memoryUsage().rss / 1048576)} MB`);
});
const result = {
    ...report, compat: { applied: compat.applied, warnings: compat.warnings },
    peakRssMB: Math.round(process.resourceUsage().maxRSS / 1024),
};
const { stats, trades, openTrades, tradeSummary } = result;
if (result.analysisBars < rows.length) console.warn(`缠论分析仅覆盖末尾 ${result.analysisBars} 根，使用 --full 可取消限制。`);
console.log(`耗时 ${result.elapsedSec}s，峰值内存 ${result.peakRssMB} MB`, result.drawings);
if (stats) {
    console.log(`已平仓 ${trades.length} 笔，持仓 ${openTrades.length} 笔，净盈亏 ${stats.netPnl}，权益 ${stats.equity}，最大回撤 ${stats.maxDrawdown}`);
    if (Math.abs(tradeSummary.differenceFromEngine) > 0.00001) console.warn('逐笔净盈亏与引擎存在差额，请核对未平仓手续费及成交记录');
}

if (outFile) {
    fs.writeFileSync(outFile, JSON.stringify(result, null, 2), 'utf8');
    console.log(`\n-> ${outFile}`);
}
if (csvFile) {
    const head = '序号,方向,开仓价,平仓价,数量,已扣费盈亏,手续费,开仓时间,平仓时间';
    const body = [...trades, ...openTrades]
        .map((t, i) =>
            [i + 1, t.side, t.entryPrice, t.exitPrice ?? '', t.qty, t.profit ?? '', t.commission ?? '',
                t.entryTime ? new Date(t.entryTime).toISOString() : '', t.exitTime ? new Date(t.exitTime).toISOString() : ''].join(','),
        )
        .join('\n');
    fs.writeFileSync(csvFile, `\uFEFF${head}\n${body}`, 'utf8');
    console.log(`-> ${csvFile}`);
}
