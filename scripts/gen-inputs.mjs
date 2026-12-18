/**
 * 生成 src/pine/manifest.json —— 每个 .pine 脚本的完整参数表。
 *
 * 目的：让前端像 TradingView 一样列出脚本的每一个 input（开关/下拉/数值），
 * 用户可以逐项调整，也可以一键"全部开启"。参数元数据由 PineTS 的
 * Indicator.getInputsMeta() 提供（title / type / defval / options / group）。
 *
 * 运行：node scripts/gen-inputs.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Indicator } from 'pinets';
import { toPineTS } from '../src/pine/compat.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const pineDir = path.join(here, '..', 'src', 'pine');

const manifest = {};
for (const file of fs.readdirSync(pineDir).filter((f) => f.endsWith('.pine')).sort()) {
    const raw = fs.readFileSync(path.join(pineDir, file), 'utf8');
    const code = toPineTS(raw).code;
    let inputs = [];
    try {
        const ind = new Indicator(code);
        ind.prepare();
        inputs = ind.getInputsMeta().map((m) => ({
            title: m.title ?? m.varId ?? m.id,
            varId: m.varId ?? m.id,
            type: m.type,
            defval: m.defval,
            group: m.group ?? '',
            inline: m.inline ?? '',
            tooltip: m.tooltip ?? '',
            options: m.options?.map(String),
            minval: m.minval,
            maxval: m.maxval,
            step: m.step,
        }));
    } catch (e) {
        console.error(`  ! ${file}: ${e.message}`);
    }
    const declared = raw.match(/^[ \t]*(strategy|indicator)\s*\(\s*(?:title\s*=\s*)?["']([^"']+)["']/m);
    manifest[file] = {
        id: file.replace(/\.pine$/, ''),
        title: declared?.[2] ?? file,
        kind: declared?.[1] === 'strategy' ? 'strategy' : 'indicator',
        inputCount: inputs.length,
        inputs,
    };
    console.log(`  ${file}: ${inputs.length} inputs`);
}

const out = path.join(pineDir, 'manifest.json');
fs.writeFileSync(out, JSON.stringify(manifest, null, 2), 'utf8');
console.log(`\n-> ${out}`);
