import type { TestResult } from './history';

export function validateReport(result: TestResult) {
    const { stats, trades, openTrades, range, tradeSummary } = result;
    if (result.mode !== 'continuous' || !Number.isSafeInteger(result.bars) || result.bars < 1 ||
        result.analysisBars !== result.bars || !stats || !tradeSummary ||
        ![stats.initialCapital, stats.equity, stats.netPnl, stats.openPnl, stats.positionSize,
            stats.wins, stats.losses, stats.evens, stats.maxDrawdown, tradeSummary.differenceFromEngine,
            result.elapsedSec].every(Number.isFinite) ||
        !Array.isArray(trades) || !Array.isArray(openTrades) || !Array.isArray(result.warnings) ||
        trades.length !== stats.closedTrades || openTrades.length !== stats.openTrades ||
        tradeSummary.closedTrades !== trades.length || !Number.isFinite(Date.parse(range?.from)) ||
        !Number.isFinite(Date.parse(range?.to)) || Date.parse(range.from) > Date.parse(range.to)) {
        throw new Error('请选择本终端导出的连续历史回测 JSON，需包含完整区间和成交明细。');
    }
    const interval = result.timeframe === '1m' ? 60_000 : result.timeframe === '5m' ? 300_000 : 0;
    if (!interval || Date.parse(range.to) - Date.parse(range.from) !== (result.bars - 1) * interval) {
        throw new Error('报告时间与 K 线根数不符或周期不支持');
    }
    let realized = 0;
    for (const [index, trade] of [...trades, ...openTrades].entries()) {
        const closed = index < trades.length;
        if (!['long', 'short'].includes(trade.side) ||
            ![trade.qty, trade.entryPrice, trade.entryTime, trade.commission ?? 0].every(Number.isFinite) ||
            !Number.isFinite(new Date(trade.entryTime).getTime()) ||
            [trade.entryComment, trade.exitComment].some(comment => comment != null && typeof comment !== 'string') ||
            (closed ? ![trade.exitPrice, trade.exitTime, trade.profit].every(Number.isFinite) ||
                !Number.isFinite(new Date(trade.exitTime!).getTime()) || trade.exitTime! < trade.entryTime
                : trade.exitTime != null || trade.exitPrice != null)) {
            throw new Error(`第 ${index + 1} 笔成交格式错误`);
        }
        if (closed) realized += trade.profit!;
    }
    if (!Number.isFinite(tradeSummary.netPnl) || Math.abs(realized - tradeSummary.netPnl) > 0.00001 ||
        Math.abs(realized - stats.netPnl - tradeSummary.differenceFromEngine) > 0.00001) {
        throw new Error('逐笔净盈亏与报告汇总不符');
    }
}
