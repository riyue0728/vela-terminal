import { VelaWorkspace } from '@luxalgo/vela/workspace';
import { BinanceProvider } from '@luxalgo/vela/providers/binance';
import { registerLocale } from '@luxalgo/vela/plugin';
import zhHans from '@luxalgo/vela/locales/zh-Hans';
import { CONFIG, type Mode, type TimeframeOption } from './config';
import { toPineTS } from './pine/compat';
import { validateReport } from './pine/report';
import type { TestResult } from './pine/history';
import './styles.css';

// 中文界面：导入语言包 → 注册 → 设 locale（导入本身不注册）
registerLocale(zhHans);

interface Bar {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
}

interface HistoryFile {
    symbol: string;
    timeframe: string;
    bars: number[][];
}

const $ = <T extends HTMLElement>(id: string): T => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`missing element #${id}`);
    return el as T;
};

const statusEl = $('status');
const replayStateEl = $('replay-state');
const dataNoteEl = $('data-note');

let mode: Mode = 'replay';
let ws: VelaWorkspace | null = null;
let light = false;
let playing = false;
/** 当前已加载的复盘窗口的时间范围（毫秒），用来判断起点是否需要重挂载 */
let loadedWindowFrom: number | undefined;
let loadedWindowTo: number | undefined;

const historyCache = new Map<string, Bar[]>();

function setStatus(text: string, error = false): void {
    statusEl.textContent = text;
    statusEl.classList.toggle('error', error);
}

function fmtDate(ms: number): string {
    return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
}

async function loadHistory(symbol: string, file: string): Promise<Bar[]> {
    const key = `${symbol}-${file}`;
    const cached = historyCache.get(key);
    if (cached) return cached;
    setStatus(`正在读取本地行情 ${key}…`);
    const res = await fetch(`./data/${key}.json`);
    if (!res.ok) throw new Error(`缺少本地行情 ${key}.json，请先下载`);
    const json = (await res.json()) as HistoryFile;
    if (json.symbol !== symbol || json.timeframe !== file || !json.bars.length) throw new Error('本地行情不匹配或为空');
    const bars: Bar[] = json.bars.map((r) => ({
        time: r[0],
        open: r[1],
        high: r[2],
        low: r[3],
        close: r[4],
        volume: r[5],
    }));
    historyCache.set(key, bars);
    return bars;
}

/** 当前选中的复盘起点（毫秒） */
function replayStartMs(): number {
    const raw = ($('replay-date') as HTMLInputElement).value;
    return raw ? Date.parse(`${raw}T00:00:00Z`) : Date.now() - 30 * 86400_000;
}

function replayWindow(full: Bar[]): Bar[] {
    const startMs = replayStartMs();
    let idx = full.findIndex((b) => b.time >= startMs);
    if (idx < 0) idx = full.length - 1;
    const from = Math.max(0, idx - CONFIG.replay.warmupBars);
    return full.slice(from, from + CONFIG.replay.maxBars);
}

function fillSelect(el: HTMLSelectElement, items: { label: string; value: string }[], selected?: string): void {
    el.innerHTML = '';
    for (const it of items) {
        const o = document.createElement('option');
        o.value = it.value;
        o.textContent = it.label;
        el.appendChild(o);
    }
    if (selected) el.value = selected;
}

function currentSymbol(): string {
    return ($('symbol') as HTMLSelectElement).value;
}

function currentTimeframe(): TimeframeOption {
    const tf = ($('timeframe') as HTMLSelectElement).value;
    const pool = mode === 'replay' ? CONFIG.replay.timeframes : CONFIG.liveTimeframes;
    return pool.find((t) => t.tf === tf) ?? pool[0];
}

function refreshSelectors(): void {
    const symbolSel = $('symbol') as HTMLSelectElement;
    const tfSel = $('timeframe') as HTMLSelectElement;
    const symbols = CONFIG.cells.map((c) => ({ label: c.symbol, value: c.symbol }));
    if (mode === 'replay') {
        fillSelect(symbolSel, symbols, CONFIG.replay.symbol);
        fillSelect(
            tfSel,
            CONFIG.replay.timeframes.map((t) => ({ label: t.label, value: t.tf })),
            CONFIG.replay.timeframes[0].tf,
        );
    } else {
        fillSelect(symbolSel, symbols, CONFIG.cells[0].symbol);
        fillSelect(
            tfSel,
            CONFIG.liveTimeframes.map((t) => ({ label: t.label, value: t.tf })),
            CONFIG.liveTimeframes[3].tf,
        );
    }
}

async function createWorkspace(): Promise<VelaWorkspace> {
    const container = $('chart');
    container.innerHTML = '';

    if (mode === 'replay') {
        const opt = currentTimeframe();
        const symbol = currentSymbol();
        let bars: Bar[] = [];
        try {
            const full = await loadHistory(symbol, opt.file ?? opt.tf);
            const firstDay = fmtDate(full[0].time).slice(0, 10);
            const lastDay = fmtDate(full.at(-1)!.time).slice(0, 10);
            for (const id of ['test-start', 'test-end']) {
                const input = $<HTMLInputElement>(id);
                input.min = firstDay;
                input.max = lastDay;
                if (!input.value || input.value < firstDay || input.value > lastDay) {
                    input.value = id === 'test-start' ? fmtDate(full.at(-Math.min(full.length, 3000))!.time).slice(0, 10) : lastDay;
                }
            }
            bars = replayWindow(full);
        } catch (err) {
            setStatus((err as Error).message, true);
            dataNoteEl.textContent = '';
            return new VelaWorkspace(container, { layout: '1', theme: CONFIG.theme, live: false });
        }
        dataNoteEl.textContent =
            `本地 ${symbol} ${opt.file} · ${bars.length.toLocaleString()} 根 · UTC ` +
            `${fmtDate(bars[0].time)} -> ${fmtDate(bars[bars.length - 1].time)}`;
        loadedWindowFrom = bars[0]?.time;
        loadedWindowTo = bars[bars.length - 1]?.time;
        setStatus('本地复盘');

        return new VelaWorkspace(container, {
            layout: '1',
            theme: light ? 'light' : CONFIG.theme,
            timezone: CONFIG.timezone,
            locale: 'zh-Hans',
            live: false,
            // 复盘是固定数据集：不做持久化，避免上次保存的单元 id / 布局盖掉这次的初始状态
            persist: false,
            symbol,
            timeframe: opt.tf,
            data: bars as never,
        });
    }

    dataNoteEl.textContent = '币安现货 · 实时行情';
    setStatus('正在连接实时行情…');
    return new VelaWorkspace(container, {
        layout: CONFIG.layout,
        theme: light ? 'light' : CONFIG.theme,
        timezone: CONFIG.timezone,
        locale: 'zh-Hans',
        live: true,
        persist: 'vela-terminal-live',
        providers: { binance: () => new BinanceProvider() },
        cells: Object.fromEntries(CONFIG.cells.map((c) => [c.name, { symbol: c.symbol, timeframe: c.timeframe }])),
    });
}

async function mount(): Promise<void> {
    stopTest();
    $('batch-results').replaceChildren();
    for (const mounted of chartScripts.values()) mounted.remove();
    chartScripts.clear();
    reportVersion++;
    clearStats();
    $('pine-message').textContent = '';
    updatePanel();
    void refreshLibrary();
    ws?.destroy();
    ws = null;
    loadedWindowFrom = loadedWindowTo = undefined;
    const workspace = await createWorkspace();
    ws = workspace;
    wireReplayEvents();
}

function wireReplayEvents(): void {
    if (!ws) return;
    const chart = ws.chart as unknown as {
        on: (event: string, cb: (payload: Record<string, unknown>) => void) => void;
    };
    chart.on('replay:start', (e) => {
        const t = e.cursorTime as number | undefined;
        replayStateEl.textContent = `起点 ${t ? fmtDate(t) : '?'} · 余 ${e.remaining ?? '?'} 根`;
        setPlaying(false);
    });
    chart.on('replay:step', (e) => {
        replayStateEl.textContent = `剩余 ${e.remaining ?? '?'} 根`;
    });
    chart.on('replay:play', () => setPlaying(true));
    chart.on('replay:pause', () => setPlaying(false));
    chart.on('replay:end', () => {
        replayStateEl.textContent = '已结束';
        setPlaying(false);
    });
}

function setPlaying(on: boolean): void {
    playing = on;
    $('replay-play').textContent = on ? '暂停' : '播放';
}

function bindControls(): void {
    for (const btn of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-mode]'))) {
        btn.addEventListener('click', () => {
            const next = btn.dataset.mode as Mode;
            if (next === mode) return;
            mode = next;
            for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-mode]'))) {
                b.classList.toggle('active', b.dataset.mode === mode);
            }
            $('replay-bar').style.display = mode === 'replay' ? 'flex' : 'none';
            replayStateEl.textContent = '未开始';
            refreshSelectors();
            void mount();
        });
    }

    for (const btn of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-layout]'))) {
        btn.addEventListener('click', () => {
            if (!ws) return;
            ws.setLayout(btn.dataset.layout === 'false' ? '1' : btn.dataset.layout!);
            for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-layout]'))) {
                b.classList.toggle('active', b === btn);
            }
        });
    }

    ($('symbol') as HTMLSelectElement).addEventListener('change', () => void mount());
    ($('timeframe') as HTMLSelectElement).addEventListener('change', () => void mount());

    $('theme-toggle').addEventListener('click', () => {
        light = !light;
        document.body.classList.toggle('light', light);
        ws?.setTheme(light ? 'light' : 'dark');
    });

    $('replay-start').addEventListener('click', () => {
        if (!ws) return;
        const from = replayStartMs();
        // 起点落在已加载窗口之外时，先重挂载（换一个窗口）再开始
        const loaded = loadedWindowFrom;
        const loadedTo = loadedWindowTo;
        if (loaded !== undefined && loadedTo !== undefined && (from < loaded || from > loadedTo)) {
            setStatus('正在切换复盘区间…');
            void mount().then(() => {
                void ws?.chart.replay
                    .start({ from })
                    .then(() => setStatus('复盘中'))
                    .catch((err: Error) => setStatus(`复盘失败 ${err.message}`, true));
            });
            return;
        }
        setStatus('正在定位起点…');
        void ws.chart.replay
            .start({ from })
            .then(() => setStatus('复盘中'))
            .catch((err: Error) => setStatus(`复盘失败 ${err.message}`, true));
    });

    $('replay-step').addEventListener('click', () => ws?.chart.replay.step());

    $('replay-play').addEventListener('click', () => {
        if (!ws) return;
        if (playing) ws.chart.replay.pause();
        else ws.chart.replay.play(400);
    });

    $('replay-stop').addEventListener('click', () => {
        if (!ws) return;
        ws.chart.replay.stop();
        replayStateEl.textContent = '未开始';
    });
}

$('brand-name').textContent = CONFIG.brand;
($('replay-date') as HTMLInputElement).value = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
refreshSelectors();
bindControls();

// ── Pine 策略（AGPL-3.0 运行时，按需动态加载） ──────────────────────────────
const pineFiles = import.meta.glob('./pine/*.pine', {
    query: '?raw',
    import: 'default',
    eager: true,
}) as Record<string, string>;

interface PineScript {
    id: string;
    label: string;
    kind: 'indicator' | 'strategy';
    source: string;
}

const pineScripts: PineScript[] = Object.entries(pineFiles)
    .map(([path, source]) => {
        const id = (path.split('/').pop() ?? path).replace(/\.pine$/, '');
        const declared = source.match(/^[ \t]*(strategy|indicator)\s*\(\s*(?:title\s*=\s*)?["']([^"']+)["']/m);
        return {
            id,
            label: declared?.[2] ?? id,
            kind: declared?.[1] === 'strategy' ? ('strategy' as const) : ('indicator' as const),
            source,
        };
    })
    .sort((a, b) => a.label.localeCompare(b.label, 'zh-Hans'));

// ── 参数表（构建期由 scripts/gen-inputs.mjs 生成） ──────────────────────
interface PineInputMeta {
    title: string;
    varId: string;
    type: string;
    defval: unknown;
    group: string;
    inline: string;
    tooltip: string;
    options?: string[];
    minval?: number;
    maxval?: number;
    step?: number;
}

interface ScriptManifest {
    id: string;
    title: string;
    kind: string;
    inputCount: number;
    inputs: PineInputMeta[];
}

const manifestRaw = import.meta.glob('./pine/manifest.json', {
    query: '?raw',
    import: 'default',
    eager: true,
}) as Record<string, string>;

const MANIFEST: Record<string, ScriptManifest> = JSON.parse(Object.values(manifestRaw)[0] ?? '{}');

/** 当前脚本参数的现场值：varId -> value */
const inputValues = new Map<string, unknown>();
/** 相对默认值被改动过的 varId */
const inputDirty = new Set<string>();
const savedInputs = new Map<string, Record<string, string | number | boolean>>();

function manifestFor(id: string): ScriptManifest | undefined {
    return MANIFEST[`${id}.pine`] ?? Object.values(MANIFEST).find((m) => m.id === id);
}

function renderInputs(id: string): void {
    const host = $('pine-inputs');
    host.innerHTML = '';
    inputValues.clear();
    inputDirty.clear();
    const mf = manifestFor(id);
    const countEl = $('pine-input-count');
    $('pine-options').hidden = !mf?.inputs.length;
    $('pine-all-on').hidden = id !== 'chanlun-max';
    $('pine-defaults').hidden = !mf?.inputs.length;
    if (!mf || mf.inputs.length === 0) {
        countEl.textContent = '';
        return;
    }
    countEl.textContent = `${mf.inputs.length} 个参数`;

    let lastGroup = '';
    mf.inputs.forEach((meta) => {
        if (meta.group && meta.group !== lastGroup) {
            lastGroup = meta.group;
            const g = document.createElement('div');
            g.className = 'group';
            g.textContent = meta.group;
            host.appendChild(g);
        }
        const field = document.createElement('div');
        field.className = 'field';
        const label = document.createElement('label');
        label.textContent = meta.title;
        label.title = meta.tooltip || meta.title;
        field.appendChild(label);

        inputValues.set(meta.varId, meta.defval);

        if (meta.type === 'bool') {
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = meta.defval === true;
            cb.addEventListener('change', () => {
                inputValues.set(meta.varId, cb.checked);
                if (cb.checked !== (meta.defval === true)) inputDirty.add(meta.varId);
                else inputDirty.delete(meta.varId);
            });
            field.appendChild(cb);
        } else if (meta.options?.length) {
            const sel = document.createElement('select');
            for (const opt of meta.options) {
                const o = document.createElement('option');
                o.value = opt;
                o.textContent = opt;
                sel.appendChild(o);
            }
            sel.value = String(meta.defval ?? meta.options[0]);
            sel.addEventListener('change', () => {
                inputValues.set(meta.varId, typeof meta.defval === 'number' ? Number(sel.value) : sel.value);
                if (sel.value !== String(meta.defval)) inputDirty.add(meta.varId);
                else inputDirty.delete(meta.varId);
            });
            field.appendChild(sel);
        } else if (meta.type === 'int' || meta.type === 'float') {
            const num = document.createElement('input');
            num.type = 'number';
            num.required = true;
            num.step = meta.type === 'int' ? '1' : 'any';
            num.value = String(meta.defval ?? 0);
            if (meta.minval !== undefined) num.min = String(meta.minval);
            if (meta.maxval !== undefined) num.max = String(meta.maxval);
            if (meta.step !== undefined) num.step = String(meta.step);
            num.addEventListener('change', () => {
                const v = num.valueAsNumber;
                inputValues.set(meta.varId, Number.isNaN(v) ? meta.defval : v);
                if (inputValues.get(meta.varId) !== meta.defval) inputDirty.add(meta.varId);
                else inputDirty.delete(meta.varId);
            });
            field.appendChild(num);
        } else {
            const txt = document.createElement('input');
            txt.type = 'text';
            txt.value = String(meta.defval ?? '');
            txt.style.width = '110px';
            txt.addEventListener('change', () => {
                inputValues.set(meta.varId, txt.value);
                if (txt.value !== String(meta.defval)) inputDirty.add(meta.varId);
                else inputDirty.delete(meta.varId);
            });
            field.appendChild(txt);
        }
        const control = field.querySelector<HTMLInputElement | HTMLSelectElement>('input,select')!;
        control.id = `setting-${meta.varId}`;
        label.htmlFor = control.id;
        const saved = savedInputs.get(id)?.[meta.varId];
        if (saved !== undefined) {
            if (control instanceof HTMLInputElement && control.type === 'checkbox') control.checked = saved === true;
            else control.value = String(saved);
            control.dispatchEvent(new Event('change'));
        }
        host.appendChild(field);
    });
}

/** 只把"用户改过"的参数传给引擎，其余用脚本声明的默认值 */
function collectInputOverrides(): Record<string, string | number | boolean> {
    const out: Record<string, string | number | boolean> = {};
    const mf = manifestFor(($('pine-select') as HTMLSelectElement).value);
    if (!mf) return out;
    for (const meta of mf.inputs) {
        if (!inputDirty.has(meta.varId)) continue;
        const v = inputValues.get(meta.varId);
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
            out[meta.varId] = v;
        }
    }
    return out;
}

function setAllInputs(on: boolean): void {
    const mf = manifestFor(($('pine-select') as HTMLSelectElement).value);
    if (!mf) return;
    const host = $('pine-inputs');
    const boxes = Array.from(host.querySelectorAll<HTMLInputElement>('input[type=checkbox]'));
    const toggles = mf.inputs.filter(meta => meta.type === 'bool');
    boxes.forEach((cb, i) => {
        const meta = toggles[i];
        if (!meta || !/^(isShow|p_isShow|p_show|p_isBeforeDraw)/.test(meta.varId)) return;
        cb.checked = on;
        inputValues.set(meta.varId, on);
        if (on !== (meta.defval === true)) inputDirty.add(meta.varId);
        else inputDirty.delete(meta.varId);
    });
}

function resetInputs(): void {
    savedInputs.delete(selected().id);
    renderInputs(selected().id);
}

let pineEnginePromise: Promise<typeof import('@luxalgo/vela-pinets')> | null = null;
type ChartResult = Awaited<ReturnType<VelaWorkspace['chart']['runScript']>>;
type Run = NonNullable<ChartResult['run']>;
const chartScripts = new Map<string, ChartResult>();
const registered = new WeakSet<object>();
let reportVersion = 0;
let testWorker: Worker | null = null;
let reviewingHistory = false;
let lastReport: unknown;
let tradePage = 0;
const pageLength = 100;

function selected(): PineScript {
    return pineScripts.find(script => script.id === $<HTMLSelectElement>('pine-select').value)!;
}

function pineStatus(message: string, error = false): void {
    $('pine-message').title = '';
    $('pine-message').textContent = message;
    $('pine-message').classList.toggle('error', error);
}

function updatePanel(): void {
    const script = selected();
    $('history-actions').hidden = mode !== 'replay' || script.kind !== 'strategy';
    $('report').hidden = script.kind !== 'strategy';
    $('history-note').textContent = script.id === 'chanlun-max'
        ? '历史回测会把最大k线设为 0。全库耗时较长，可随时取消。'
        : '使用本地历史数据独立计算，图表保持原样。';
}

async function ensurePineEngine(chart: VelaWorkspace['chart']): Promise<void> {
    pineEnginePromise ??= import('@luxalgo/vela-pinets');
    const { PineWorkerEngine } = await pineEnginePromise;
    if (!registered.has(chart)) {
        chart.registerEngine('pine', new PineWorkerEngine());
        registered.add(chart);
    }
}

function fmtMoney(v: number | undefined): string {
    if (v === undefined || !Number.isFinite(v)) return '—';
    return v.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

function setStat(id: string, text: string, tone: '' | 'up' | 'down' = ''): void {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.className = tone;
}

function clearStats(): void {
    for (const item of document.querySelectorAll<HTMLElement>('#report dd')) setStat(item.id, '—');
    $('report-scope').textContent = '';
    $('draw-counts').textContent = '';
    $('curve').hidden = true;
    lastReport = undefined;
    lastTrades = [];
    renderTrades(lastTrades);
}

function plotEquity(closed: TradeRow[], initial: number): void {
    const figure = $('curve');
    figure.hidden = true;
    if (!closed.length || !Number.isFinite(initial)) return;
    const values = [initial];
    let low = initial;
    let high = initial;
    for (const trade of closed) {
        if (trade.pnl === undefined || !Number.isFinite(trade.pnl)) return;
        const value = values.at(-1)! + trade.pnl;
        low = Math.min(low, value);
        high = Math.max(high, value);
        values.push(value);
    }
    const ordinate = (value: number) => high > low ? 60 - 56 * (value - low) / (high - low) : 32;
    const baseline = figure.querySelector('line')!;
    baseline.setAttribute('y1', String(ordinate(initial)));
    baseline.setAttribute('y2', String(ordinate(initial)));
    const curve = figure.querySelector('polyline')!;
    curve.setAttribute('stroke', values.at(-1)! >= initial ? '#3ddc84' : '#ef5350');
    curve.setAttribute('points', values.map((value, index) =>
        `${(300 * index / closed.length).toFixed(2)},${ordinate(value).toFixed(2)}`).join(' '));
    figure.title = `最低 ${fmtMoney(low)} · 最高 ${fmtMoney(high)} · 期末 ${fmtMoney(values.at(-1))}`;
    figure.hidden = false;
}

function showReport(stats: Omit<NonNullable<Run['strategy']>, 'avgPrice'>, trades: TradeRow[], scope: string, report: unknown): void {
    $('report-scope').textContent = scope;
    lastReport = report;
    const closed = trades.filter(trade => !trade.open);
    plotEquity(closed, stats.initialCapital);
    const fees = closed.reduce((sum, trade) => sum + (trade.commission ?? 0), 0);
    setStat('s-start', fmtMoney(stats.initialCapital));
    setStat('s-open', fmtMoney(stats.openPnl));
    setStat('s-equity', fmtMoney(stats.equity));
    setStat('s-pnl', fmtMoney(stats.netPnl), stats.netPnl >= 0 ? 'up' : 'down');
    setStat('s-pos', String(stats.position));
    setStat('s-win', closed.length ? `${(100 * stats.wins / closed.length).toFixed(2)}% (${stats.wins}/${closed.length})` : '—');
    setStat('s-dd', fmtMoney(stats.maxDrawdown), stats.maxDrawdown > 0 ? 'down' : '');
    setStat('s-fees', fmtMoney(fees));
    const grossProfit = stats.grossProfit ?? closed.reduce((sum, trade) => sum + Math.max(0, trade.pnl ?? 0), 0);
    const grossLoss = stats.grossLoss ?? closed.reduce((sum, trade) => sum + Math.min(0, trade.pnl ?? 0), 0);
    setStat('s-factor', grossLoss ? fmtMoney(grossProfit / Math.abs(grossLoss)) : '—');
    setStat('s-sharpe', fmtMoney(stats.sharpe));
    setStat('s-outperf', fmtMoney(stats.outperformance));
    setStat('s-trades', `${closed.length} / ${trades.length - closed.length}`);
    lastTrades = trades;
    tradePage = 0;
    renderTrades(trades);
}

async function onScriptRun(run: Run, script: PineScript, overrides: Record<string, unknown>): Promise<void> {
    if (script.id !== selected().id || testWorker || reviewingHistory || !run.strategy) return;
    const version = ++reportVersion;
    const trades = await run.trades();
    if (version !== reportVersion) return;
    const limit = script.id === 'chanlun-max' ? Number(overrides.p_max_cyc_bar ?? 3000) : 0;
    const bars = run.bar + 1;
    const scope = `图表 · ${run.complete ? '' : '加载中 · '}${bars.toLocaleString()} 根` +
        (limit && limit + 1 < bars ? ` · 缠论仅分析末尾 ${limit + 1} 根` : '');
    showReport(run.strategy, [...trades], scope, {
        script: script.label, scope, inputs: overrides, time: run.time, stats: run.strategy, trades, warnings: run.warnings,
    });
}

interface TradeRow {
    id?: string;
    side?: string;
    qty?: number;
    entry?: { time?: number; price?: number; comment?: string };
    exit?: { time?: number; price?: number; comment?: string };
    open?: boolean;
    pnl?: number;
    commission?: number;
}

let lastTrades: TradeRow[] = [];

function renderTrades(trades: TradeRow[]): void {
    const host = $('pine-trades');
    const count = $('pine-trade-count');
    $('trade-pages').hidden = trades.length <= pageLength;
    $('trade-page').textContent = `${tradePage + 1} / ${Math.ceil(trades.length / pageLength)}`;
    $<HTMLButtonElement>('trade-prev').disabled = tradePage === 0;
    $<HTMLButtonElement>('trade-next').disabled = (tradePage + 1) * pageLength >= trades.length;
    $<HTMLButtonElement>('pine-export').disabled = !trades.length;
    $<HTMLButtonElement>('pine-export-json').disabled = !lastReport;
    count.textContent = trades.length ? `${trades.length} 笔` : '';
    if (!trades.length) {
        host.innerHTML = '<div class="hint">暂无成交</div>';
        return;
    }
    const rows = trades.slice(tradePage * pageLength, (tradePage + 1) * pageLength)
        .map((t, i) => {
            const side = t.side === 'long' ? '多' : t.side === 'short' ? '空' : '—';
            const cls = t.side === 'long' ? 'long' : t.side === 'short' ? 'short' : '';
            const pnl = typeof t.pnl === 'number' ? t.pnl.toFixed(2) : '—';
            return `<tr>
                <td>${tradePage * pageLength + i + 1}</td>
                <td class="${cls}">${side}</td>
                <td>${t.entry?.price?.toFixed?.(2) ?? '—'}</td>
                <td>${t.exit?.price?.toFixed?.(2) ?? (t.open ? '持仓' : '—')}</td>
                <td>${t.qty?.toFixed?.(4) ?? '—'}</td>
                <td>${t.pnl !== undefined ? pnl : '—'}</td>
                <td>${t.commission?.toFixed(4) ?? '—'}</td>
                <td>${t.entry?.time ? fmtDate(t.entry.time) : '—'}</td>
                <td>${t.exit?.time ? fmtDate(t.exit.time) : '—'}</td>
            </tr>`;
        })
        .join('');
    host.innerHTML = `<table><thead><tr>
        <th>#</th><th>方向</th><th>开仓价</th><th>平仓价</th><th>数量</th><th>净盈亏</th><th>手续费</th><th>开仓 UTC</th><th>平仓 UTC</th>
    </tr></thead><tbody>${rows}</tbody></table>`;
}

function download(name: string, mime: string, body: string): void {
    const blob = new Blob([mime.startsWith('text/csv') ? `\uFEFF${body}` : body], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportTradesCsv(): void {
    if (!lastTrades.length) return;
    const head = '序号,方向,开仓价,平仓价,数量,净盈亏,手续费,开仓时间 UTC,平仓时间 UTC,开仓备注,平仓备注';
    const body = lastTrades
        .map((t, i) =>
            [
                i + 1,
                t.side ?? '',
                t.entry?.price ?? '',
                t.exit?.price ?? '',
                t.qty ?? '',
                t.pnl ?? '',
                t.commission ?? '',
                t.entry?.time ? fmtDate(t.entry.time) : '',
                t.exit?.time ? fmtDate(t.exit.time) : '',
                t.entry?.comment ?? '',
                t.exit?.comment ?? '',
            ].map(csvField).join(','),
        )
        .join('\n');
    download(`pine-trades-${Date.now()}.csv`, 'text/csv;charset=utf-8', `${head}\n${body}`);
}

function csvField(value: string | number): string {
    if (typeof value === 'number') return String(value);
    const safe = /^[\s]*[=+@-]/.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
}

function exportTradesJson(): void {
    if (!lastReport) return;
    download(
        `pine-trades-${Date.now()}.json`,
        'application/json;charset=utf-8',
        JSON.stringify(lastReport, null, 2),
    );
}

function setTesting(running: boolean): void {
    $('history-test').textContent = running ? '取消回测' : '历史回测';
    $('history-progress').hidden = !running;
    for (const control of document.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>(
        '#pine-select, #pine-run, #pine-edit, #pine-stop, #history-count, #history-dates input, #history-all, #report-open, #pine-inputs input, #pine-inputs select, #pine-all-on, #pine-defaults, #batch-results button, #local-list button',
    )) control.disabled = running;
}

function stopTest(): void {
    testWorker?.terminate();
    testWorker = null;
    setTesting(false);
}

function showHistory(result: TestResult, compat: Pick<ReturnType<typeof toPineTS>, 'applied' | 'warnings'>): void {
    const stats = result.stats!;
    const ledger = [...result.trades, ...result.openTrades].map(trade => ({
        id: trade.id, qty: trade.qty, side: trade.side, open: trade.exitTime == null,
        pnl: trade.profit, commission: trade.commission,
        entry: { time: trade.entryTime, price: trade.entryPrice, comment: trade.entryComment },
        exit: trade.exitTime == null ? undefined : { time: trade.exitTime, price: trade.exitPrice, comment: trade.exitComment },
    }));
    reviewingHistory = true;
    const scope = `独立回测 · ${selected().label} · ${result.symbol} · ${result.timeframe} · ${result.analysisBars.toLocaleString()} 根 · ${stats.currency ?? '脚本货币'} · UTC ` +
        `${fmtDate(Date.parse(result.range.from))} 至 ${fmtDate(Date.parse(result.range.to))}`;
    showReport({
        ...stats, position: stats.positionSize, even: stats.evens,
        sharpe: (stats.returnMonths ?? 0) < 2 ? undefined : stats.sharpe,
    }, ledger, scope, { ...result, compat: { applied: compat.applied, warnings: compat.warnings } });
    const drawings = result.drawings;
    if (drawings && [drawings.lines, drawings.boxes, drawings.labels].some(value => value > 0)) {
        const capped = [drawings.lines, drawings.boxes, drawings.labels].some(value => value >= 500);
        $('draw-counts').textContent = `期末保留 · 线 ${drawings.lines} · 框 ${drawings.boxes} · 标签 ${drawings.labels}` +
            (capped ? ' · 已达到绘图上限，早期对象可能被移除' : '');
    }
    const mismatch = Math.abs(result.tradeSummary!.differenceFromEngine) > 0.00001;
    pineStatus(`回测完成 · ${result.elapsedSec.toFixed(1)} 秒` +
        (mismatch ? ' · 成交与引擎净盈亏有差额，请核对报告' : '') +
        (result.warnings.length ? ` · ${result.warnings.length} 条运行警告，详见 JSON` : ''), mismatch);
}

async function openReport(file: File): Promise<void> {
    try {
        const result = JSON.parse(await file.text());
        const script = pineScripts.find(item => item.id === result.script && item.kind === 'strategy');
        if (testWorker || mode !== 'replay') return;
        validateReport(result);
        if (!script) throw new Error('请先加载报告对应的 Pine 策略。');
        if (result.symbol !== currentSymbol() || result.timeframe !== currentTimeframe().file) {
            throw new Error('请先切换到报告对应的品种和周期。');
        }
        $<HTMLSelectElement>('pine-select').value = script.id;
        changeSelection();
        showHistory(result, result.compat ?? { applied: [], warnings: [] });
        const mismatch = Math.abs(result.tradeSummary.differenceFromEngine) > 0.00001;
        pineStatus(`已读取 ${file.name}，图表及参数未改变。` +
            (mismatch ? '成交与引擎净盈亏有差额。' : '') +
            (result.warnings.length ? `${result.warnings.length} 条运行警告，详见 JSON。` : ''), mismatch);
    } catch (error) {
        pineStatus(`读取失败 · ${(error as Error).message}`, true);
    }
}

const libraryNames: Record<string, string> = {
    'chan-30000': '缠论 MAX · 最近 30,000 根',
    'ema-cross-full': 'EMA 交叉 · 505,440 根',
    'rsi-reversal-full': 'RSI 反转 · 505,440 根',
    'chan-continuous-full': '缠论 MAX · 505,440 根',
};

async function localFile(name: string): Promise<Response> {
    const response = await fetch('./local-reports/' + name, { headers: { 'X-Vela-Local': 'reports' }, cache: 'no-store' });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
        throw new Error('未找到本机报告');
    }
    return response;
}

let libraryTimer: number | undefined;
let libraryVersion = 0;

async function refreshLibrary(): Promise<void> {
    const version = ++libraryVersion;
    window.clearTimeout(libraryTimer);
    const library = $('local-library');
    if (mode !== 'replay' || currentSymbol() !== 'BTCUSDT' || currentTimeframe().file !== '1m' ||
        !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
        library.hidden = true;
        return;
    }
    try {
        const { available, progress } = await (await localFile('index')).json();
        if (version !== libraryVersion) return;
        library.hidden = !available.length && !progress;
        const summary = $('local-summary');
        summary.textContent = `本机报告（${available.length}）`;
        if (progress) {
            const stale = progress.checkLog || Date.now() - progress.updated > 300000;
            summary.textContent += ` · 缠论全库 ${(100 * progress.processed / progress.total).toFixed(1)}% · ${stale ? '请检查日志' : '已平 ' + progress.closed + ' 笔'}`;
            libraryTimer = window.setTimeout(refreshLibrary, 15000);
        }
        const list = $('local-list');
        if (list.dataset.names === available.join(',')) return;
        list.dataset.names = available.join(',');
        list.replaceChildren();
        for (const name of available) {
            if (!Object.hasOwn(libraryNames, name)) continue;
            const button = document.createElement('button');
            button.className = 'mini';
            button.textContent = libraryNames[name];
            button.disabled = Boolean(testWorker);
            button.addEventListener('click', async () => {
                try {
                    const response = await localFile(name);
                    const file = new File([await response.blob()], name + '.json');
                    await openReport(file);
                } catch (error) {
                    pineStatus((error as Error).message, true);
                }
            });
            list.appendChild(button);
        }
    } catch {
        if (version === libraryVersion) library.hidden = true;
    }
}

function validInputs(): boolean {
    for (const input of document.querySelectorAll<HTMLInputElement>('#pine-inputs input')) {
        if (!input.validity.valid || (input.type === 'number' && !input.value)) {
            $<HTMLDetailsElement>('pine-options').open = true;
            input.focus();
            input.reportValidity();
            pineStatus('请检查参数范围及数值。', true);
            return false;
        }
    }
    return true;
}

function startTest(all = false): void {
    if (testWorker) {
        stopTest();
        pineStatus('已取消，当前任务未生成报告');
        return;
    }
    if (!validInputs()) return;
    if ($<HTMLSelectElement>('history-count').value === '-1') {
        const start = $<HTMLInputElement>('test-start');
        const end = $<HTMLInputElement>('test-end');
        if (!start.reportValidity() || !end.reportValidity()) return;
        if (end.valueAsNumber < start.valueAsNumber) {
            pineStatus('结束日期不能早于开始日期', true);
            return;
        }
    }
    savedInputs.set(selected().id, collectInputOverrides());
    const queue = all
        ? pineScripts.filter(script => script.kind === 'strategy').sort((left, right) => left.source.length - right.source.length)
        : [selected()];
    $('batch-results').replaceChildren();
    reviewingHistory = true;
    reportVersion++;
    clearStats();
    runNextTest(queue, queue.length);
}

function runNextTest(queue: PineScript[], total: number): void {
    const script = queue.shift()!;
    const prefix = total > 1 ? `[${total - queue.length}/${total}] ${script.label} · ` : '';
    const tf = currentTimeframe();
    const symbol = currentSymbol();
    const file = tf.file ?? tf.tf;
    const compat = toPineTS(script.source);
    const inputs = savedInputs.get(script.id) ?? {};
    const count = Number($<HTMLSelectElement>('history-count').value);
    const worker = new Worker(new URL('./pine/history.worker.ts', import.meta.url), { type: 'module' });
    testWorker = worker;
    pineStatus(prefix + '正在加载本地 K 线…');
    const progress = $<HTMLProgressElement>('history-progress');
    progress.removeAttribute('value');
    setTesting(true);
    const finish = (result?: TestResult, error?: string) => {
        if (testWorker !== worker) return;
        stopTest();
        const display = () => {
            if (testWorker) return;
            $<HTMLSelectElement>('pine-select').value = script.id;
            changeSelection();
            if (result) showHistory(result, compat);
            else pineStatus(error || '回测失败', true);
        };
        if (total > 1) {
            const item = document.createElement('button');
            item.className = 'mini';
            item.textContent = result?.stats
                ? `${script.label} · 已平 ${result.trades.length} 笔 · 净盈亏 ${fmtMoney(result.stats.netPnl)}`
                : `${script.label} · 失败，查看原因`;
            item.addEventListener('click', display);
            $('batch-results').appendChild(item);
        }
        if (queue.length) runNextTest(queue, total);
        else display();
    };
    worker.onerror = event => {
        finish(undefined, event.message || '运行线程中断，未生成结果');
    };
    worker.onmessage = ({ data }) => {
        if (testWorker !== worker) return;
        if (data.processed) {
            progress.max = data.total;
            progress.value = data.processed;
            pineStatus(prefix + `连续计算 ${data.processed.toLocaleString()} / ${data.total.toLocaleString()} 根 · 已平仓 ${data.closed} 笔`);
            return;
        }
        finish(data.result, data.error);
    };
    worker.postMessage({
        url: new URL(`./data/${symbol}-${file}.json`, document.baseURI).href,
        script: script.id, symbol, tf: file, tfMs: Number(tf.tf) * 60000, pageSize: 1000,
        from: $<HTMLInputElement>('test-start').valueAsNumber,
        until: $<HTMLInputElement>('test-end').valueAsNumber + 86400000,
        source: script.source, code: compat.code, inputs, count, full: script.id === 'chanlun-max',
    });
}

let activeScript = '';
function changeSelection(): void {
    reviewingHistory = false;
    const previous = manifestFor(activeScript);
    if (previous) {
        const values = Object.fromEntries(previous.inputs.filter(meta => inputDirty.has(meta.varId))
            .map(meta => [meta.varId, inputValues.get(meta.varId) as string | number | boolean]));
        savedInputs.set(activeScript, values);
    }
    activeScript = selected().id;
    reportVersion++;
    clearStats();
    renderInputs(activeScript);
    updatePanel();
    pineStatus(chartScripts.has(activeScript) ? '已在图表上，点击运行可更新参数。' : '');
}

async function runChart(): Promise<void> {
    if (!ws || !validInputs()) return;
    reviewingHistory = false;
    const chart = ws.chart;
    const script = selected();
    const compat = toPineTS(script.source);
    const inputs = collectInputOverrides();
    const version = ++reportVersion;
    clearStats();
    pineStatus('正在计算图表…');
    const button = $<HTMLButtonElement>('pine-run');
    button.disabled = true;
    try {
        await ensurePineEngine(chart);
        if (version !== reportVersion) return;
        chartScripts.get(script.id)?.remove();
        chartScripts.delete(script.id);
        const result = await chart.runScript(compat.code, { language: 'pine', inputs, title: script.label });
        if (version !== reportVersion) {
            result.remove();
            return;
        }
        if (!result.ok || !result.run) throw result.error ?? new Error('无运行结果');
        chartScripts.set(script.id, result);
        const render = (run: Run) => {
            if (chartScripts.get(script.id) !== result || script.id !== selected().id || testWorker) return;
            void onScriptRun(run, script, inputs).catch(error => pineStatus(error.message, true));
        };
        result.onUpdate(render);
        render(result.run);
        const notes = [...compat.warnings, ...result.run.warnings.map(warning => warning.message)];
        pineStatus([`已绘制 · ${script.label}`, ...notes].join(' · '));
        $('pine-message').title = compat.applied.join('\n');
    } catch (error) {
        if (version === reportVersion) pineStatus(`运行失败 · ${(error as Error).message}`, true);
    } finally {
        if (!testWorker) button.disabled = false;
    }
}

async function loadEditor(): Promise<void> {
    const source = $<HTMLTextAreaElement>('pine-source').value.trim();
    const declaration = source.match(/^[ \t]*(strategy|indicator)\s*\(\s*(?:title\s*=\s*)?["']([^"']+)["']/m);
    try {
        if (!/^\/\/@version=[56]\s*$/m.test(source) || !declaration) throw new Error('请粘贴带版本和标题的 Pine v5 或 v6 脚本。');
        const { Indicator } = await import('pinets');
        const indicator = new Indicator(toPineTS(source).code);
        indicator.prepare();
        const hash = globalThis.crypto?.subtle
            ? new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source)))
            : crypto.getRandomValues(new Uint8Array(32));
        const id = 'local-' + Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
        const select = $<HTMLSelectElement>('pine-select');
        if (pineScripts.some(script => script.id === id)) {
            select.value = id;
            changeSelection();
            $<HTMLDialogElement>('editor').close();
            return;
        }
        const kind = declaration[1] === 'strategy' ? 'strategy' : 'indicator';
        const label = declaration[2];
        const inputs = indicator.getInputsMeta().map(meta => ({
            ...meta, varId: meta.varId ?? meta.id, title: meta.title ?? meta.varId ?? meta.id,
            group: meta.group ?? '', inline: meta.inline ?? '', tooltip: meta.tooltip ?? '',
            options: meta.options?.map(String),
        }));
        MANIFEST[`${id}.pine`] = { id, title: label, kind, inputCount: inputs.length, inputs };
        pineScripts.push({ id, label, source, kind });
        select.add(new Option(`${label} [本页]`, id));
        select.value = id;
        changeSelection();
        $<HTMLDialogElement>('editor').close();
        pineStatus('已加载，可调整参数后运行。');
    } catch (error) {
        $('editor-error').textContent = (error as Error).message;
    }
}

function bindPinePanel(): void {
    const sel = $('pine-select') as HTMLSelectElement;
    sel.innerHTML = '';
    for (const p of pineScripts) {
        const o = document.createElement('option');
        o.value = p.id;
        o.textContent = `${p.label}${p.kind === 'strategy' ? '  [策略]' : '  [指标]'}`;
        sel.appendChild(o);
    }

    $('pine-toggle').addEventListener('click', () => {
        $('pine-panel').classList.toggle('collapsed');
    });

    changeSelection();
    sel.addEventListener('change', changeSelection);
    $('pine-all-on').addEventListener('click', () => {
        setAllInputs(true);
        pineStatus('已开启显示项，点击运行更新图表。');
    });
    $('pine-defaults').addEventListener('click', resetInputs);
    $('pine-export').addEventListener('click', exportTradesCsv);
    $('pine-export-json').addEventListener('click', exportTradesJson);
    $('trade-prev').addEventListener('click', () => { tradePage--; renderTrades(lastTrades); });
    $('trade-next').addEventListener('click', () => { tradePage++; renderTrades(lastTrades); });
    $('history-count').addEventListener('change', () => {
        $('history-dates').hidden = $<HTMLSelectElement>('history-count').value !== '-1';
    });
    $('history-test').addEventListener('click', () => startTest());
    $('history-all').addEventListener('click', () => startTest(true));
    const fileInput = $<HTMLInputElement>('report-file');
    $('report-open').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
        const file = fileInput.files?.[0];
        if (file) void openReport(file);
        fileInput.value = '';
    });
    $('pine-run').addEventListener('click', runChart);
    $('pine-stop').addEventListener('click', () => {
        reportVersion++;
        chartScripts.get(sel.value)?.remove();
        chartScripts.delete(sel.value);
        clearStats();
        pineStatus('已移除当前脚本');
    });
    $('pine-edit').addEventListener('click', () => {
        $('editor-error').textContent = '';
        $<HTMLDialogElement>('editor').showModal();
    });
    $('pine-cancel').addEventListener('click', () => $<HTMLDialogElement>('editor').close());
    $('pine-apply').addEventListener('click', loadEditor);
}

bindPinePanel();
void mount();
