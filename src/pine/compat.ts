/**
 * Pine v6 → PineTS 兼容层。
 *
 * PineTS (AGPL-3.0) 是一个独立的 Pine 运行时，它覆盖了 Pine v5/v6 的大部分语义，
 * 但仍有少量 v6 语法与声明项不被支持。直接把这些脚本丢给引擎会在转译期报错，
 * 或者在运行期静默地少画东西——后者最危险，因为用户看不到任何错误提示。
 *
 * 这个模块在脚本进入引擎之前做一次确定性的源码改写，并把所有改写记录下来，
 * 方便在界面上告诉用户"你的脚本被改了什么"。
 */

export interface CompatResult {
    /** 改写后的 Pine 源码 */
    code: string;
    /** 实际执行的改写项，供 UI 展示 */
    applied: string[];
    /** 只提示、不改写的兼容性风险 */
    warnings: string[];
}

/** PineTS 不支持的 v6 类型化 for 循环变量：`for int i = 0 to n` → `for i = 0 to n` */
const TYPED_FOR_LOOP = /^([ \t]*)for[ \t]+(?:int|float|bool|string|color)[ \t]+([A-Za-z_]\w*)[ \t]*=/gm;

/** PineTS 的闭世界校验不接受 `println`（它不是 PineTS 的内置函数） */
const PRINTLN_CALL = /^[ \t]*println\s*\(([^\n]*)\)[ \t]*$/gm;

const UNUSED_PEN_READS = /^    Pen _lastSegementFirstPen = array\.get\(_pens,_lastSegment\.startPenIndex\)\r?\n    Pen _preSegmentLastPen = array\.get\(_pens,_preSegment\.endPenIndex -1\)\r?$/m;

const COUNT_PROPS = ['max_lines_count', 'max_boxes_count', 'max_labels_count', 'max_polylines_count'];

/** PineTS 声明参数 schema 的上限 */
const PINETS_PROP_MAXVAL: Record<string, number> = {
    max_lines_count: 500,
    max_boxes_count: 500,
    max_labels_count: 500,
    max_polylines_count: 100,
};

/** 找到 `strategy(` / `indicator(` 声明的参数列表文本，以及它的结束下标 */
function findDeclaration(code: string, name: string): { args: string; end: number } | null {
    const m = new RegExp(`^[ \\t]*${name}\\s*\\(`, "m").exec(code);
    if (!m) return null;
    const start = m.index + m[0].length;
    let depth = 1;
    let i = start;
    let inStr = false;
    let quote = '';
    while (i < code.length && depth > 0) {
        const ch = code[i];
        if (inStr) {
            if (ch === '\\') {
                i += 2;
                continue;
            }
            if (ch === quote) inStr = false;
        } else if (ch === '"' || ch === "'") {
            inStr = true;
            quote = ch;
        } else if (ch === '/' && code[i + 1] === '/') {
            const newline = code.indexOf('\n', i);
            if (newline < 0) return null;
            i = newline;
        } else if (ch === '(') {
            depth++;
        } else if (ch === ')') {
            depth--;
        }
        i++;
    }
    if (depth !== 0) return null;
    return { args: code.slice(start, i - 1), end: i };
}

function readNumberArg(args: string, key: string): number | undefined {
    const m = new RegExp(`(?:^|[,(\\s])${key}\\s*=\\s*(-?\\d+(?:\\.\\d+)?)`).exec(args);
    return m ? Number(m[1]) : undefined;
}

function readBoolArg(args: string, key: string): boolean | undefined {
    const m = new RegExp(`(?:^|[,(\\s])${key}\\s*=\\s*(true|false)`).exec(args);
    return m ? m[1] === 'true' : undefined;
}

export function toPineTS(source: string): CompatResult {
    const applied: string[] = [];
    const warnings: string[] = [];
    let code = source;

    const typedFor = [...code.matchAll(TYPED_FOR_LOOP)];
    if (typedFor.length) {
        const names = [...new Set(typedFor.map((m) => m[2]))];
        code = code.replace(TYPED_FOR_LOOP, (_match, indent, name) => `${indent}for ${name} =`);
        applied.push(`类型化 for 循环变量 → 无类型（${typedFor.length} 处：${names.join(', ')}）`);
    }

    if (PRINTLN_CALL.test(code)) {
        PRINTLN_CALL.lastIndex = 0;
        code = code.replace(PRINTLN_CALL, (_m, args) => `// [兼容层] println 已被移除：${args.trim()}`);
        applied.push('println(...) → 注释（PineTS 无此内置函数）');
    }
    PRINTLN_CALL.lastIndex = 0;

    if (code.includes('strategy("缠论MAX策略"') && UNUSED_PEN_READS.test(code)) {
        code = code.replace(UNUSED_PEN_READS, '\n');
        applied.push('缠论MAX 兼容处理：省略 checkChangeSegment 中两处未使用且可能越界的取笔操作');
    }

    const strategyDecl = findDeclaration(code, 'strategy');
    if (strategyDecl) {
        const parts: string[] = [];
        const overlay = readBoolArg(strategyDecl.args, 'overlay');
        parts.push(`overlay=${overlay === true}`);
        for (const key of COUNT_PROPS) {
            const v = readNumberArg(strategyDecl.args, key);
            if (v === undefined) continue;
            const cap = PINETS_PROP_MAXVAL[key];
            if (v > cap) {
                warnings.push(`${key}=${v} 超过 PineTS 上限 ${cap}，已按 ${cap} 处理`);
            }
            parts.push(`${key}=${Math.min(v, cap)}`);
        }
        if (parts.length === 1) return { code, applied, warnings };
        const title = strategyDecl.args.trim().match(/^("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/)?.[1] ?? '"策略"';
        const dummy = `indicator(${title}, ${parts.join(', ')})`;
        code = `${code.slice(0, strategyDecl.end)}\n${dummy}${code.slice(strategyDecl.end)}`;
        applied.push(
            `绘图上限补齐：${parts.join(', ')}（PineTS 的 strategy() 路径不填 context.indicator，会把上限硬卡在 50）`,
        );
    }

    return { code, applied, warnings };
}
