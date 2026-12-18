# 行情终端 · Vela Terminal

基于 [LuxAlgo Vela™](https://github.com/LuxAlgo/Vela)（Apache-2.0）的自建行情网页应用，可运行 Pine v5/v6 指标与策略，并做连续历史回测。
**双模式**：离线历史复盘 + 实时行情。界面为中文。

> 本仓库按 **AGPL-3.0-only** 发布。图表内核为 Apache-2.0 的 Vela，Pine 运行时 PineTS 与 vela-pinets 为 AGPL-3.0-only。详见 [许可证与合规](#许可证与合规)。

## 如何给别人使用

**方式一：下载免安装包（推荐给不熟悉开发环境的人）**

打开仓库的 Releases 页面，下载 `vela-terminal-windows-x64.zip`。解压后双击 `启动行情终端.cmd` 即可，压缩包已内置 Node 运行时和 BTC 历史行情，无需安装任何东西。

**方式二：克隆源码自行构建**

```powershell
git clone https://github.com/riyue0728/vela-terminal.git
cd vela-terminal
npm ci
node scripts/fetch-history.mjs --symbol BTCUSDT --tf 1m --from 2026-01 --to 2026-12
node scripts/fetch-history.mjs --symbol BTCUSDT --tf 5m --from 2026-01 --to 2026-12
npm run build
npm run preview
```

行情文件放在 `public/data/`，下载脚本支持断点续传和 SHA256 校验。

**方式三：局域网内一起看**

`npm run dev` 已开启 `host: true`，同一 Wi-Fi 下的朋友可用 `http://<你的IP>:5173` 访问。这是纯内网直连，不做账号和权限控制，只适合熟人环境。

## 快速开始

```powershell
git clone https://github.com/riyue0728/vela-terminal.git
cd vela-terminal
npm ci
npm run dev          # http://localhost:5173
```

生产构建与本地预览：

```powershell
npm run build        # 生成 dist\（静态文件）
npm run preview      # 预览 dist，含本机报告读取入口
```

Windows 用户也可运行 `scripts/portable/package.py` 生成免安装便携包，内置 Node 运行时和本地行情。

## 如何运行自己的 Pine

1. 在「复盘」中选择品种和周期，展开右上方「Pine 指标与策略」。
2. 点「粘贴代码」，加载含 `//@version=5` 或 `//@version=6` 且带标题的 `indicator()` 或 `strategy()` 的完整可信脚本。参数表从脚本自动提取。粘贴的代码只保留在当前页面，刷新后清除。
3. 点「运行」把脚本画到图表。可同时运行多个脚本。重复运行同一脚本会替换旧图层，「移除」只清除所选脚本。
4. 长期使用的脚本放进 `src/pine/*.pine` 后重新构建。构建会通过 `scripts/gen-inputs.mjs` 生成参数表。

仓库内置 EMA 交叉、RSI 反转、EMA + RSI 三个示例脚本。**本仓库不含私有策略源码**，你自己的脚本请自行保留在本地，不要提交到公开仓库。

## 如何回测和查看结果

- 回测范围可选最近 3,000 根、最近 30,000 根、本地全部 K 线或自选 UTC 日期。结束日期包含当天，行情有缺口或异常会报错。
- 「历史回测」只计算所选策略，「全部策略」按顺序计算列表中所有策略并可切换查看。纯指标没有下单逻辑，不产生交易绩效。
- 同一 PineTS 上下文连续分页计算，资金、持仓、笔和线段不重置。成交利润已含引擎手续费，不再二次扣除。未平仓单独统计。
- 「成交明细」每页 100 笔，可导出 CSV 与 JSON。权益含未平仓浮盈亏，资金曲线按已平仓顺序累计，最大回撤取引擎统计。
- 「打开本地回测报告（JSON）」读取本终端导出的完整区间连续回测报告，先切换到对应品种和周期。
- 独立指标没有下单规则，因此没有交易回测结果。要让指标产生交易报告，脚本需明确入场、出场、仓位和费用规则。

## 行情数据

数据来自 [Binance 官方免费归档](https://data.binance.vision/)，`scripts/fetch-history.mjs` 产出紧凑 JSON：

```json
{ "symbol": "BTCUSDT", "timeframe": "1m", "bars": [[时间, 开, 高, 低, 收, 量], ...] }
```

放到 `public/data/{SYMBOL}-{tf}.json` 后重新构建。只依赖本地数据的脚本可离线回测。实时模式使用 Binance 网络行情。

## 命令行连续回测

```powershell
node scripts/backtest.mjs --pine ema-cross --full --out full.json --csv full.csv
node scripts/audit-reports.mjs        # 校验报告并生成核对表
npm test                              # 分页与单次执行逐笔对照（需要 public/data/BTCUSDT-5m.json）
```

`--chunk` 只指定每次返回进度的根数。Node 需 ≥ 22.23.4（脚本直接 import TypeScript 源文件）。

## Pine 兼容边界

PineTS 是独立运行时，并非 TradingView 的 Pine。兼容层 `src/pine/compat.ts` 在脚本进入引擎前做确定性改写，并记录在报告的 `compat` 字段：

| 规则 | 说明 |
|---|---|
| `for int i = 0 to n` → `for i = 0 to n` | 类型化循环变量，PineTS 转译期报错 |
| `println(...)` → 注释 | PineTS 闭世界校验拒绝 |
| `strategy()` 补一条哑 `indicator()` 声明 | PineTS 的 `strategy()` 路径不填 `context.indicator`，绘图上限被硬卡在 50 |

**限制**：未与 TradingView 逐笔对拍，不保证所有 Pine v6 脚本、库导入、跨周期、盘中路径、滑点或保证金行为一致。脚本声明的线、框、标签上限各 500 个，较早图形会被清理。

## 许可证与合规

| 组件 | 许可 |
|---|---|
| 本项目代码 | AGPL-3.0-only（因链接 AGPL-3.0-only 的 PineTS） |
| `@luxalgo/vela` | Apache-2.0，图表上保留 Vela 署名 |
| `@luxalgo/vela-pinets`、`pinets` | AGPL-3.0-only |
| 使用者自带的 `src/pine/*.pine` | 由作者自行声明，例如 MPL-2.0 |

第三方许可证全文见 `licenses/`。分发或提供网络服务前，请核对上述许可、源码提供义务、署名要求以及行情与脚本的再分发许可。本项目暂无商业授权，闭源交付需先解决授权问题。
