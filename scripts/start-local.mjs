import { preview } from 'vite';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
if (!existsSync('dist/index.html')) throw new Error('请在 D:\\vela\\app 运行 npm run build');
const port = 4174;
const url = 'http://localhost:' + port + '/';
const running = await fetch(url + 'local-reports/index', {
    signal: AbortSignal.timeout(2500), headers: { 'X-Vela-Local': 'reports' },
}).then(response => response.json()).catch(() => null);
if (!Array.isArray(running?.available)) {
    const server = await preview({ preview: { host: 'localhost', port, strictPort: true, open: process.argv.includes('--open') } });
    server.printUrls();
    console.log('保持此窗口打开，按 Ctrl+C 停止本地网页。独立运行的命令行回测不受影响。');
} else {
    console.log('行情终端正在运行', url);
    if (process.argv.includes('--open')) {
        const { spawn } = await import('node:child_process');
        spawn('explorer.exe', [url], { windowsHide: true, stdio: 'ignore' }).unref();
    }
}
