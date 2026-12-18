本目录存放本地行情 JSON，格式为 { symbol, timeframe, bars: [[时间, 开, 高, 低, 收, 量], ...] }。

文件体积较大（1 分钟约 29 MB），因此不纳入版本库。请用 Binance 官方归档
https://data.binance.vision/ 下载对应品种和周期的压缩包后自行转换，或使用配套的
fetch-history 下载脚本。放入文件后重新构建，网页即可读取。
