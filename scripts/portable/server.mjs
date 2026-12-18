import { createServer } from 'node:http';
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('.', import.meta.url));
const checking = process.argv.includes('--check');
const reportNames = ['chan-30000', 'ema-cross-full', 'rsi-reversal-full', 'chan-continuous-full'];
const reports = reportNames.filter(name => existsSync(join(root, 'reports', name + '.json')));
const contentTypes = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json' };
const entries = new Map([['/', 'app/dist/index.html'], ['/index.html', 'app/dist/index.html']]);
for (const file of readdirSync(join(root, 'app/dist/assets'))) {
    if (/^[a-zA-Z0-9_.-]+\.(js|css)$/.test(file)) entries.set('/assets/' + file, 'app/dist/assets/' + file);
}
for (const tf of ['1m', '5m']) {
    const file = 'BTCUSDT-' + tf + '.json';
    entries.set('/data/' + file, 'app/public/data/' + file);
}
for (const name of reports) entries.set('/local-reports/' + name, 'reports/' + name + '.json');

if (checking) {
    const hashes = JSON.parse(readFileSync(join(root, 'checksums.json'), 'utf8'));
    for (const [filename, expected] of Object.entries(hashes)) {
        const hash = createHash('sha256').update(readFileSync(join(root, filename))).digest('hex');
        assert.equal(hash, expected, '文件已更改或不完整 ' + filename);
    }
    console.log('安装包完整性检查通过，共 ' + Object.keys(hashes).length + ' 个文件。');
}
const server = createServer((request, response) => {
    const address = '127.0.0.1:' + server.address().port;
    const pathname = request.url.split('?')[0];
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    response.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    if (request.headers.host !== address ||
        (request.headers.origin && request.headers.origin !== 'http://' + address) ||
        (pathname.startsWith('/local-reports/') && request.headers['x-vela-local'] !== 'reports')) {
        return response.writeHead(403).end();
    }
    if (!['GET', 'HEAD'].includes(request.method)) return response.writeHead(405).end();
    if (pathname === '/local-reports/index') {
        response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return response.end(JSON.stringify({ available: reports, progress: null }));
    }
    const entry = entries.get(pathname);
    if (!entry) return response.writeHead(404).end();
    const path = join(root, entry);
    const info = statSync(path, { throwIfNoEntry: false });
    if (!info?.isFile()) return response.writeHead(404).end();
    response.writeHead(200, { 'Content-Type': contentTypes[extname(path)] + '; charset=utf-8', 'Content-Length': info.size });
    if (request.method === 'HEAD') return response.end();
    const stream = createReadStream(path);
    stream.on('error', () => response.destroy());
    response.on('close', () => stream.destroy());
    stream.pipe(response);
});

function listen(port) {
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
            server.off('error', reject);
            resolve();
        });
    });
}
try {
    await listen(checking ? 0 : 4180);
} catch (error) {
    if (!['EACCES', 'EADDRINUSE'].includes(error.code)) throw error;
    await listen(0);
}
const base = 'http://127.0.0.1:' + server.address().port;
if (checking) {
    try {
        const headers = { 'X-Vela-Local': 'reports' };
        const index = await (await fetch(base + '/local-reports/index', { headers })).json();
        assert.deepEqual(index.available, reports);
        const { validateReport } = await import('./app/src/pine/report.ts');
        for (const name of reports) {
            const report = await (await fetch(base + '/local-reports/' + name, { headers })).json();
            validateReport(report);
            console.log(name, report.bars, '根，已平仓', report.trades.length, '笔');
        }
        for (const file of entries.keys()) {
            const result = await fetch(base + file, { method: 'HEAD', headers });
            assert.equal(result.status, 200, file);
            assert.ok(Number(result.headers.get('content-length')) > 0);
        }
        assert.equal((await fetch(base + '/local-reports/index')).status, 403);
        assert.equal((await fetch(base + '/app/src/pine/chanlun-max.pine')).status, 404);
        console.log('网页服务和报告检查通过。');
    } finally {
        server.close();
    }
    await import('./app/scripts/check-history.mjs');
    console.log('全部自检通过，可以启动行情终端。');
} else {
    console.log('\n行情终端仅供本机访问。浏览器地址为 ' + base + '/');
    console.log('请保留此窗口。结束测试时关闭窗口或按 Ctrl+C。\n');
    if (!process.argv.includes('--no-open')) {
        const browser = spawn('explorer.exe', [base + '/'], { windowsHide: true, stdio: 'ignore' });
        browser.on('error', () => console.log('请复制上方网址，粘贴到 Edge 或 Chrome 中。'));
        browser.unref();
    }
}
