import { runHistory, type TestRequest } from './history';

type Job = Omit<TestRequest, 'rows'> & { url: string; count: number; from?: number; until?: number };

self.onmessage = async ({ data }: MessageEvent<Job>) => {
    try {
        const response = await fetch(data.url);
        if (!response.ok) throw new Error('找不到本地行情文件');
        const history = await response.json();
        if (history.symbol !== data.symbol || history.timeframe !== data.tf || !Array.isArray(history.bars)) {
            throw new Error('本地行情与所选品种或周期不符');
        }
        if (data.count > history.bars.length) throw new Error(`本地仅有 ${history.bars.length} 根`);
        let rows: number[][] = history.bars;
        if (data.count === -1) {
            const { from, until } = data;
            if (from === undefined || until === undefined || !(until > from)) throw new Error('日期范围无效');
            rows = rows.filter(row => row[0] >= from && row[0] < until);
            if (rows[0]?.[0] !== from || rows.at(-1)?.[0] !== until - data.tfMs) {
                throw new Error('本地行情未覆盖所选日期，请检查开始和结束时间');
            }
        } else if (data.count) rows = rows.slice(-data.count);
        const result = await runHistory({ ...data, rows }, (processed, closed) => {
            self.postMessage({ processed, total: rows.length, closed });
        });
        if (!result.stats) throw new Error('脚本没有返回策略统计');
        self.postMessage({ result });
    } catch (error) {
        self.postMessage({ error: (error as Error).message });
    }
};
