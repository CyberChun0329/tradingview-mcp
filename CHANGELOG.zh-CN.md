# 版本记录

[English](CHANGELOG.md) · **简体中文** · [项目说明](README.zh-CN.md)

这里收录 [CyberChun0329](https://github.com/CyberChun0329/tradingview-mcp) 维护的版本。原仓库 `tradesdontlie/tradingview-mcp` 截至 [`c05b8f5`](https://github.com/CyberChun0329/tradingview-mcp/commit/c05b8f5755ed8e64ea242de88ddbf46aa24d56a4) 的提交历史完整保留。日期采用 UTC，测试数量取自各版发布时的验证记录。

## [v1.2.0](https://github.com/CyberChun0329/tradingview-mcp/releases/tag/v1.2.0) · Pine 源码与图表应用结果校验

2026-12-31 · [提交 `c64e8e7`](https://github.com/CyberChun0329/tradingview-mcp/commit/c64e8e74d8ca9cc73834119cda8e4106b485fb5a) · [与v1.1.0比较](https://github.com/CyberChun0329/tradingview-mcp/compare/v1.1.0...v1.2.0)

编译工具会核对编辑器全文、本次编译诊断和活动图表上的指标或策略。三者一致时才报告成功。

### 应用草稿

1. `pine_set_source` 写入后回读全文，返回 `source_sha256`。将它传入可选参数 `expected_source_sha256`，文本不一致时会在应用前停止。
2. `pine_compile` 和 `pine_smart_compile` 任选其一，调用一次即可。它们与 CLI、`scripts/pine_push.js` 共用校验逻辑。应用流程不会尝试保存、发布或改用快捷键。
3. 只有 `verified` 表示成功。`failed` 表示本次编译出现错误，`not_started` 表示尚未点击，`unknown` 表示证据不足。遇到 `unknown` 时，请先检查编辑器和图表，再决定是否重试。

摘要只核对文本。操作期间请保持同一张图表处于活动状态。

### 验证范围

210 项离线测试全部通过。MCP 握手返回 `1.2.0` 和 84 个工具。已在 TradingView Desktop 4.0.0 上只读验证连接和图表读取。Pine 使用离线样例，未在真实编辑器中应用脚本。

## [v1.1.0](https://github.com/CyberChun0329/tradingview-mcp/releases/tag/v1.1.0) · macOS 图表连接复用与离线测试

2026-12-31 · [提交 `6437cef`](https://github.com/CyberChun0329/tradingview-mcp/commit/6437cef1803f0f7e63fd134a520658c48ee07525) · [与上游基线比较](https://github.com/CyberChun0329/tradingview-mcp/compare/c05b8f5755ed8e64ea242de88ddbf46aa24d56a4...v1.1.0)

在 macOS 上，`tv_launch` 和 `tv launch` 会优先复用已连接的 TradingView 图表。若应用已打开但没有启用调试端口，默认保留当前窗口并返回 `CDP_RESTART_REQUIRED`。

### 连接与诊断

- `kill_existing` 默认为 `false`。在 macOS 上明确要求重启时，启动器只请求正常退出。若应用仍在运行，启动流程会停止。
- `tv_health_check` 和 `tv status` 分别检查调试端口、图表及图表 API 的就绪状态。两者都不会向 GitHub 查询更新。
- MCP 握手从 `package.json` 读取正在运行的版本号。

### 验证范围

`npm test` 默认只跑离线测试。`npm run test:online` 会将样例发送给在线编译器。`npm run test:e2e` 使用真实桌面，可能改变图表和编辑器。

173 项离线测试全部通过。MCP 握手返回 `1.1.0` 和 84 个工具。
