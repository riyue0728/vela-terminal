/**
 * 想改配置只改这个文件。
 *
 * 复盘模式的数据来自 /public/data/{symbol}-{tf}.json —— 用
 *   node scripts/fetch-history.mjs --symbol BTCUSDT --tf 5m --from 2025-01 --to 2026-12
 * 下载。
 */

export type Mode = 'replay' | 'live';

export interface CellConfig {
    /** 单元身份（持久化、sync 分组都用它），别用纯数字 */
    name: string;
    symbol: string;
    timeframe: string;
}

export interface TimeframeOption {
    label: string;
    /** Vela 的周期字符串：'1' = 1 分钟，'60' = 1 小时，'D' = 1 天 */
    tf: string;
    /** 本地数据文件的周期后缀，复盘模式用 */
    file?: string;
}

export const CONFIG = {
    brand: '行情终端',

    /** 实时模式的多图网格 */
    cells: [
        { name: 'btc', symbol: 'BTCUSDT', timeframe: '60' },
        { name: 'eth', symbol: 'ETHUSDT', timeframe: '60' },
        { name: 'sol', symbol: 'SOLUSDT', timeframe: '60' },
        { name: 'bnb', symbol: 'BNBUSDT', timeframe: '60' },
    ] as CellConfig[],

    /** 复盘模式：本地有的历史数据 */
    replay: {
        symbol: 'BTCUSDT',
        warmupBars: 5000,
        /** 单次加载的硬上限，防止误操作把整库塞进内存 */
        maxBars: 120000,
        timeframes: [
            { label: '1 分钟', file: '1m', tf: '1' },
            { label: '5 分钟', file: '5m', tf: '5' },
        ] as TimeframeOption[],
    },

    /** 实时模式的周期列表 */
    liveTimeframes: [
        { label: '1 分钟', tf: '1' },
        { label: '5 分钟', tf: '5' },
        { label: '15 分钟', tf: '15' },
        { label: '1 小时', tf: '60' },
        { label: '4 小时', tf: '240' },
        { label: '1 天', tf: 'D' },
    ] as TimeframeOption[],

    layout: '4',
    theme: 'dark' as const,
    timezone: 'Etc/UTC',
};
