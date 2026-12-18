import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

function localReports(): Plugin {
    const directory = join(process.cwd(), 'scripts');
    const reports = ['chan-30000', 'ema-cross-full', 'rsi-reversal-full', 'chan-continuous-full'];
    return {
        name: 'local-reports',
        configurePreviewServer(server) {
            server.middlewares.use('/local-reports', async (request, response, next) => {
                const remote = request.socket.remoteAddress;
                if (request.method !== 'GET' || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote ?? '') ||
                    !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(request.headers.host ?? '') ||
                    request.headers['x-vela-local'] !== 'reports' ||
                    (request.headers.origin && request.headers.origin !== 'http://' + request.headers.host)) {
                    response.writeHead(403).end();
                    return;
                }
                response.setHeader('Cache-Control', 'no-store');
                response.setHeader('Content-Type', 'application/json');
                try {
                    if (request.url === '/index') {
                        const available = [];
                        for (const name of reports) {
                            const info = await stat(join(directory, name + '.json')).catch(() => null);
                            if (info?.isFile()) available.push(name);
                        }
                        const base = join(directory, 'chan-continuous-full');
                        const log = await readFile(base + '.log', 'utf8').catch(() => '');
                        const errors = await stat(base + '.err.log').catch(() => null);
                        const last = [...log.matchAll(/已处理 (\d+)\/(\d+) 根，已平仓 (\d+) 笔/g)].at(-1);
                        const modified = await stat(base + '.log').catch(() => null);
                        const progress = last && !available.includes('chan-continuous-full') ? {
                            processed: Number(last[1]), total: Number(last[2]), closed: Number(last[3]),
                            updated: modified?.mtimeMs, checkLog: Boolean(errors?.size),
                        } : null;
                        response.end(JSON.stringify({ available, progress }));
                        return;
                    }
                    const match = reports.find(name => request.url === '/' + name);
                    if (!match) return response.writeHead(404).end();
                    response.end(await readFile(join(directory, match + '.json')));
                } catch (error) {
                    next(error);
                }
            });
        },
    };
}

export default defineConfig({
    base: './',
    plugins: [localReports()],
    preview: { host: 'localhost', cors: false },
    build: {
        target: 'es2022',
        chunkSizeWarningLimit: 3000,
    },
    server: {
        host: true,
        port: 5173,
    },
});
