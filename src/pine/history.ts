import { Indicator, PineTS, type Context } from 'pinets';

type Trade = NonNullable<Context['strategy']>['closedtrades'][number];

export interface TestRequest {
    script: string;
    symbol: string;
    tf: string;
    tfMs: number;
    pageSize: number;
    rows: number[][];
    source: string;
    code: string;
    inputs: Record<string, unknown>;
    full: boolean;
}

async function isKnownChan(source: string): Promise<boolean> {
    if (!source.includes('p_max_cyc_bar') || !globalThis.crypto?.subtle) return false;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
    const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    return hex === 'fddc364396bae3ff828cd1e0d243d5287e049ec6803a93aeb4e7ebb951f767a8';
}

function readStrategy(ctx: Context) {
    const state = ctx.strategy;
    const closed = state?.closedtrades ?? [];
    const open = state?.opentrades ?? [];
    const stats = state ? {
        initialCapital: state.initial_capital,
        currency: state.config.currency,
        equity: state.equity,
        netPnl: state.netprofit,
        openPnl: state.openprofit,
        positionSize: state.position_size,
        wins: state.wintrades,
        losses: state.losstrades,
        evens: state.eventrades,
        maxDrawdown: state.max_drawdown,
        maxRunup: state.max_runup,
        grossProfit: state.grossprofit,
        grossLoss: state.grossloss,
        sharpe: state.sharpe_ratio,
        sortino: state.sortino_ratio,
        returnMonths: state._monthly_equity?.length ?? 0,
        buyHoldPnl: state.buy_and_hold_pnl,
        outperformance: state.strategy_outperformance,
        closedTrades: closed.length,
        openTrades: open.length,
    } : null;
    return { stats, closed, open };
}

const nPlot = (ctx: Context, k: string) => {
    const d = ctx.plots?.[k]?.data;
    if (!d || !d.length) return 0;
    const v = d[d.length - 1]?.value;
    return Array.isArray(v) ? v.length : 0;
};

function mapTrade(t: Trade) {
    return {
        entryComment: t.entry_comment,
        exitComment: t.exit_comment,
        id: t.id,
        side: t.size > 0 ? 'long' : 'short',
        qty: Math.abs(t.size ?? 0),
        entryPrice: t.entry_price,
        entryTime: t.entry_time,
        exitPrice: t.exit_price,
        exitTime: t.exit_time,
        profit: t.profit,
        commission: t.commission,
        maxDrawdown: t.max_drawdown,
        maxRunup: t.max_runup,
    };
}

function compactChanHistory(context: Context) {
    const retain = 5002;
    for (const scope of [context, ...context.lctx.values()]) {
        for (const group of ['const', 'var', 'let', 'params']) {
            for (const series of Object.values(scope[group] ?? {})) {
                const history = Array.isArray(series) ? series : (series as { data?: unknown[] })?.data;
                if (Array.isArray(history) && history.length > retain) history.splice(0, history.length - retain);
            }
        }
    }
}

export async function runHistory(request: TestRequest, progress: (processed: number, closed: number) => void) {
    const { script, symbol, tf, tfMs, pageSize, rows, source, code, full } = request;
    const inputs = { ...request.inputs };
    const isChan = await isKnownChan(source);
    const ind = new Indicator(code);
    for (const [key, value] of Object.entries(inputs)) ind.input[key] = value;
    if (full && 'p_max_cyc_bar' in ind.input) {
        if (!isChan) throw new Error('缠论脚本版本变化或缺少安全上下文，无法自动解除分析限制。');
        ind.input.p_max_cyc_bar = 0;
        delete inputs['最大k线'];
        inputs.p_max_cyc_bar = 0;
    }
    const limit = Number(ind.input.p_max_cyc_bar ?? 0);
    const analysisBars = limit ? Math.min(rows.length, limit + 1) : rows.length;
    if (!rows.length) throw new Error('没有行情数据');
    if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw new Error('分页大小必须为正整数');
    const invalid = rows.findIndex(row => !Array.isArray(row) || row.length < 6 ||
        !Number.isSafeInteger(row[0]) || !row.slice(1, 6).every(Number.isFinite) ||
        row[2] < Math.max(row[1], row[3], row[4]) || row[3] > Math.min(row[1], row[4]) || row[5] < 0);
    if (invalid !== -1) throw new Error(`K线数值异常，位置 ${invalid}`);
    const gap = rows.findIndex((row, index) => index && row[0] - rows[index-1][0] !== tfMs);
    if (gap !== -1) throw new Error(`K线间断或重复，位置 ${gap}，请先检查本地文件`);

    const bars = rows.map((b) => ({
        openTime: b[0], open: b[1], high: b[2], low: b[3], close: b[4], volume: b[5],
        closeTime: b[0] + tfMs - 1,
    }));

    const started = Date.now();
    const engine = new PineTS(bars, symbol, tf === '1d' ? 'D' : String(tfMs / 60000));
    const chunks = [];
    let context: Context | undefined;
    let previous = 0;
    let closedCount = 0;
    for await (const page of engine.run(ind, bars.length, pageSize)) {
        context = page.fullContext;
        const processed = context.idx + 1;
        const count = context.strategy?.closedtrades.length ?? 0;
        chunks.push({ from: bars[previous].openTime, to: bars[processed - 1].openTime,
            bars: processed - previous, closed: count - closedCount });
        previous = processed;
        closedCount = count;
        progress(processed, count);
        if (isChan && processed < bars.length) compactChanHistory(context);
    }
    if (!context || previous !== bars.length) throw new Error('行情未处理完毕');
    const { stats, closed, open } = readStrategy(context);
    const trades = closed.map(mapTrade);
    const openTrades = open.map(mapTrade);
    let realized = 0;
    let peak = 0;
    let closedDrawdown = 0;
    let fees = 0;
    let wins = 0;
    let losses = 0;
    for (const trade of trades) {
        if (trade.profit === undefined || !Number.isFinite(trade.profit)) throw new Error(`缺少成交盈亏 ${trade.id}`);
        realized += trade.profit;
        fees += trade.commission ?? 0;
        peak = Math.max(peak, realized);
        closedDrawdown = Math.max(closedDrawdown, peak - realized);
        if (trade.profit > 0) wins++;
        if (trade.profit < 0) losses++;
    }
    const tradeSummary = stats && {
        closedTrades: trades.length, wins, losses, evens: trades.length - wins - losses,
        winRate: trades.length ? 100 * wins / trades.length : null,
        netPnl: realized, closedCommission: fees, closedDrawdown,
        closedEquity: stats.initialCapital + realized,
        differenceFromEngine: realized - stats.netPnl,
    };
    return {
        script, symbol, timeframe: tf, bars: bars.length, analysisBars,
        mode: 'continuous', pageSize, compactedHistory: isChan && bars.length > pageSize,
        range: { from: new Date(bars[0].openTime).toISOString(), to: new Date(bars.at(-1)!.openTime).toISOString() },
        warnings: context.warnings, inputs, elapsedSec: (Date.now() - started) / 1000,
        stats, tradeSummary,
        drawings: Object.fromEntries(['lines','boxes','labels','polylines','linefills'].map(key => [key,nPlot(context, `__${key}__`)])),
        chunks, trades, openTrades,
    };
}

export type TestResult = Awaited<ReturnType<typeof runHistory>>;
