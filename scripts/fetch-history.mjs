#!/usr/bin/env node
/**
 * 从 Binance 官方免费归档 (data.binance.vision) 下载 K 线历史，输出前端可直接 fetch 的 JSON。
 *
 *   node scripts/fetch-history.mjs --symbol BTCUSDT --tf 1m --from 2026-01 --to 2026-12
 *
 * 特性：
 *   - 月度 zip 优先；当月月度包还没发布时，自动降级为该月的每日 zip
 *   - SHA256 校验（.CHECKSUM），校验不过就重下
 *   - 断点续传：已下载且通过校验的月份直接跳过
 *   - 重试退避：网络抖动不致命
 *   - 合并去重：同一根 bar 可能出现在多个月份文件的边界
 *   - 紧凑输出：[[time,o,h,l,c,v], ...]，比对象数组省一半体积
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

const BASE = 'https://data.binance.vision/data/spot';

// ── 参数 ────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
function arg(name, fallback) {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
}
const SYMBOL = arg('symbol', 'BTCUSDT').toUpperCase();
const TF = arg('tf', '1m');
const FROM = arg('from', '2025-01'); // YYYY-MM
const TO = arg('to', monthOf(new Date()));
const OUT_DIR = join(process.cwd(), arg('out', 'public/data'));
const CACHE_DIR = join(process.cwd(), arg('cache', '.cache/klines'));
const NO_VERIFY = args.includes('--no-verify');

function monthOf(d) {
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
function monthsBetween(from, to) {
    const out = [];
    let [y, m] = from.split('-').map(Number);
    const [ty, tm] = to.split('-').map(Number);
    while (y < ty || (y === ty && m <= tm)) {
        out.push(`${y}-${String(m).padStart(2, '0')}`);
        m += 1;
        if (m > 12) { m = 1; y += 1; }
    }
    return out;
}

// ── HTTP（带重试退避） ──────────────────────────────────────────────────────
async function fetchWithRetry(url, { binary = false, tries = 4 } = {}) {
    let lastErr;
    for (let attempt = 1; attempt <= tries; attempt++) {
        try {
            const res = await fetch(url, { redirect: 'follow' });
            if (res.status === 404) return null;
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return binary ? Buffer.from(await res.arrayBuffer()) : await res.text();
        } catch (err) {
            lastErr = err;
            if (attempt < tries) {
                const wait = 800 * 2 ** (attempt - 1);
                process.stdout.write(`    重试 ${attempt}/${tries - 1}（${wait}ms）: ${err.message}\n`);
                await new Promise((r) => setTimeout(r, wait));
            }
        }
    }
    throw lastErr;
}

// ── ZIP 解压（只支持 deflate/store，够用且无依赖） ──────────────────────────
function unzip(buffer) {
    // 找 End of Central Directory
    let eocd = -1;
    for (let i = buffer.length - 22; i >= 0 && i > buffer.length - 66000; i--) {
        if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('不是有效的 zip');
    const count = buffer.readUInt16LE(eocd + 10);
 let offset = buffer.readUInt32LE(eocd + 16);
    const files = [];
    for (let n = 0; n < count; n++) {
        if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('zip 中央目录损坏');
        const method = buffer.readUInt16LE(offset + 10);
        const compSize = buffer.readUInt32LE(offset + 20);
        const nameLen = buffer.readUInt16LE(offset + 28);
        const extraLen = buffer.readUInt16LE(offset + 30);
        const commentLen = buffer.readUInt16LE(offset + 32);
        const localOffset = buffer.readUInt32LE(offset + 42);
        const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLen);
        // 本地头
        const lNameLen = buffer.readUInt16LE(localOffset + 26);
        const lExtraLen = buffer.readUInt16LE(localOffset + 28);
        const dataStart = localOffset + 30 + lNameLen + lExtraLen;
        const raw = buffer.subarray(dataStart, dataStart + compSize);
        files.push({ name, data: method === 0 ? raw : inflateRawSync(raw) });
        offset += 46 + nameLen + extraLen + commentLen;
    }
    return files;
}

// ── CSV 解析 ────────────────────────────────────────────────────────────────
/** Binance 的时间戳：2025 年前的文件是毫秒，之后是微秒。按位数判断。 */
function normalizeTime(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return null;
    return raw.length >= 16 ? Math.floor(n / 1000) : n;
}

function parseCsv(text, out) {
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
        if (!line) continue;
        const c = line.split(',');
        if (c.length < 6) continue;
        const time = normalizeTime(c[0]);
        if (time === null) continue;
        const open = Number(c[1]);
        if (!Number.isFinite(open)) continue; // 表头
        out.push([
            time,
            +open,
            +c[2],
            +c[3],
            +c[4],
            +c[5],
        ]);
    }
}

// ── 下载一个月 ──────────────────────────────────────────────────────────────
async function downloadMonth(month) {
    const monthlyName = `${SYMBOL}-${TF}-${month}.zip`;
    const monthlyUrl = `${BASE}/monthly/klines/${SYMBOL}/${TF}/${monthlyName}`;

    let buf = await fetchWithRetry(monthlyUrl, { binary: true });
    let source = 'monthly';
    let buffers = [];
    if (!buf) {
        // 月度包还没发布 → 该月用每日包拼
        const days = await dailyFilesOf(month);
        if (days.length === 0) return { rows: [], source: 'none', bytes: 0 };
        const parts = [];
        for (const day of days) {
            const b = await fetchWithRetry(day.url, { binary: true });
            if (b) parts.push(b);
        }
        if (parts.length === 0) return { rows: [], source: 'none', bytes: 0 };
        buffers = parts;
        source = `daily x${parts.length}`;
    } else {
        buffers = [buf];
    }

    // 校验和（月度包才有）
    if (!NO_VERIFY && source === 'monthly') {
        const sum = await fetchWithRetry(`${monthlyUrl}.CHECKSUM`);
        if (sum) {
            const expected = sum.trim().split(/\s+/)[0];
            const actual = createHash('sha256').update(buf).digest('hex');
            if (expected && expected !== actual) {
                throw new Error(`SHA256 不匹配（期望 ${expected.slice(0, 12)}… 实得 ${actual.slice(0, 12)}…）`);
            }
        }
    }

    // 每个 zip 单独解压 —— 多个 zip 不能拼成一块再解（各自的中央目录偏移是相对的）
    const rows = [];
    for (const b of buffers) {
        for (const f of unzip(b)) {
            if (!f.name.toLowerCase().endsWith('.csv')) continue;
            parseCsv(f.data.toString('utf8'), rows);
        }
    }
    return { rows, source, bytes: buffers.reduce((a, b) => a + b.length, 0) };
}

async function dailyFilesOf(month) {
    // data.binance.vision 的目录列表是 XML，这里直接按日期构造 URL 并探测
    const out = [];
    const [y, m] = month.split('-').map(Number);
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const now = new Date();
    for (let day = 1; day <= days; day++) {
        // 不下载未来日期
        const at = Date.UTC(y, m - 1, day);
        if (at > now.getTime()) break;
        const dm = `${month}-${String(day).padStart(2, '0')}`;
        const name = `${SYMBOL}-${TF}-${dm}.zip`;
        out.push({ url: `${BASE}/daily/klines/${SYMBOL}/${TF}/${name}` });
    }
    return out;
}

// ── 主流程 ──────────────────────────────────────────────────────────────────
async function main() {
    await mkdir(OUT_DIR, { recursive: true });
    await mkdir(CACHE_DIR, { recursive: true });

    const months = monthsBetween(FROM, TO);
    console.log(`\n下载 ${SYMBOL} ${TF}  ${FROM} → ${TO}  （${months.length} 个月）\n`);

    const byTime = new Map();
    let downloaded = 0;
    let skipped = 0;
    let bytes = 0;

    for (const month of months) {
        const cachePath = join(CACHE_DIR, `${SYMBOL}-${TF}-${month}.csv`);
        process.stdout.write(`  ${month} … `);
        try {
            if (existsSync(cachePath)) {
                const text = await readFile(cachePath, 'utf8');
                const rows = [];
                parseCsv(text, rows);
                rows.forEach(row => byTime.set(row[0], row));
                const start = Date.parse(month + '-01T00:00:00Z');
                const end = new Date(start);
                end.setUTCMonth(end.getUTCMonth() + 1);
                const interval = { '1m': 60000, '5m': 300000, '15m': 900000, '1h': 3600000, '1d': 86400000 }[TF];
                if (interval && rows.length * interval === end.getTime() - start &&
                    rows.every((row, index) => row[0] === start + index * interval)) {
                    skipped++;
                    console.log(`缓存命中 ${rows.length} 根`);
                    continue;
                }
                process.stdout.write('检查归档更新… ');
            }
            const { rows, source, bytes: n } = await downloadMonth(month);
            if (rows.length === 0) {
                console.log('无数据');
                continue;
            }
            await writeFile(cachePath, rows.map((r) => r.join(',')).join('\n'), 'utf8');
            rows.forEach((r) => byTime.set(r[0], r));
            downloaded++;
            bytes += n;
            console.log(`${rows.length} 根 (${source}, ${(n / 1048576).toFixed(1)} MB)`);
        } catch (err) {
            console.log(`失败：${err.message}`);
        }
    }

    // 与已有输出合并（增量更新：只下载新增的月份，老数据保留）
    const outPath = join(OUT_DIR, `${SYMBOL}-${TF}.json`);
    if (existsSync(outPath)) {
        try {
            const prev = JSON.parse(await readFile(outPath, 'utf8'));
            if (Array.isArray(prev?.bars)) {
                for (const row of prev.bars) {
                    if (!byTime.has(row[0])) byTime.set(row[0], row);
                }
                console.log(`  合并已有输出 ${prev.bars.length} 根`);
            }
        } catch {
            console.log('  已有输出无法解析，忽略');
        }
    }

    const bars = [...byTime.values()].sort((a, b) => a[0] - b[0]);
    if (bars.length === 0) {
        console.error('\n没有拿到任何数据。');
        process.exitCode = 1;
        return;
    }

    const payload = { symbol: SYMBOL, timeframe: TF, source: 'binance.vision', generated: new Date().toISOString(), bars };
    await writeFile(outPath, JSON.stringify(payload), 'utf8');
    const size = (await stat(outPath)).size;
    const from = new Date(bars[0][0]).toISOString().slice(0, 10);
    const to = new Date(bars[bars.length - 1][0]).toISOString().slice(0, 10);

    console.log(`\n完成：${bars.length} 根 bar  ${from} → ${to}`);
    console.log(`  新下载 ${downloaded} 个月 / 缓存命中 ${skipped} 个月 / 共 ${(bytes / 1048576).toFixed(1)} MB zip`);
    console.log(`  输出 ${outPath}  (${(size / 1048576).toFixed(1)} MB)\n`);
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});

