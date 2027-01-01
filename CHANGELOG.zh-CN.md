# 版本记录

[English](CHANGELOG.md) · **简体中文** · [项目说明](README.zh-CN.md)

这里收录 [CyberChun0329](https://github.com/CyberChun0329/tradingview-mcp) 维护的版本。原仓库 `tradesdontlie/tradingview-mcp` 截至 [`c05b8f5`](https://github.com/CyberChun0329/tradingview-mcp/commit/c05b8f5755ed8e64ea242de88ddbf46aa24d56a4) 的提交历史完整保留。日期采用 UTC，测试数量取自各版发布时的验证记录。

## v1.3.0

[English](https://github.com/CyberChun0329/tradingview-mcp/releases/tag/v1.3.0) · **简体中文**

**适配 macOS 上的 TradingView Desktop 4**

2027-01-01 · [提交 `4541ede`](https://github.com/CyberChun0329/tradingview-mcp/commit/4541ede4c62835f2350ddff037203aad6d92a24e) · [与 v1.2.0 比较](https://github.com/CyberChun0329/tradingview-mcp/compare/v1.2.0...v1.3.0)

**标签发布后的修复。** [main 分支](https://github.com/CyberChun0329/tradingview-mcp/compare/v1.3.0...main)已修复回放退出后残留的日期弹窗和工具栏，并在实时行情恢复后还原手动价格轴范围。原 v1.3.0 标签及其下载包保持不变。

- 适配 Desktop 4.0 的回放组件按需加载。只读诊断区分 `not_loaded` 和 `unavailable`。启动时等待日期选择完成，单步未推进时报告错误，退出时核实回放已停止。
- 增加可选的详细健康检查和稳定的图表标签页 ID。核验品种与周期切换，报告恢复失败，避免误截整个窗口。
- Pine 离线分析对可能的数组越界标注行列位置。84 个工具名称及依赖集合保持不变。
- 使用原生 Pine 编辑器并核对文档切换。逐行读取 Desktop 4 控制台，结合编译诊断和指标变化确认上图，保护未保存的编辑。桌面测试使用临时模板，只移除自己创建的绘图。
- 回放重选日期后重新核对时钟。支持定位到最新 K 线内部。普通行情读取等待批量任务恢复图表，指标搜索和添加绑定选中的图表，兼容 Desktop 4 改名前的 EMA 名称。
- 核验桌面标签页关闭、布局唯一匹配和回测面板最小化。自选列表在元数据可用时优先使用元数据。拒绝含义不清的批量删除警报请求，操作失败时命令行返回非零状态。

**发布验证。** 代码检查、338 项离线测试、5 项在线编译样例均通过。STDIO 握手返回 1.3.0，保留全部 84 个工具名称。相比 1.2.0，`tab_switch` 可传入非负整数 `index` 或从 `tab_list` 获取的稳定 `tab_id`，二选一。`tv_health_check` 可传入 `detailed: true` 获取只读兼容性报告。`chart_manage_indicator` 的输入定义仅更新了 EMA 名称说明。

**macOS Desktop 4.0.0 实测。** 使用临时 Pine 样例分别验证了摘要不匹配时的拦截和实际应用到图表。回放选取两个起点，三次单步均与历史上的下一根 4 小时 K 线吻合。另测了范围、截图、标签页、临时绘图、指标参数和显隐、回测面板、1 小时与 4 小时并发读取、布局匹配及自选读取。原图视野已恢复。未修改已保存脚本、警报或自选列表，未交易，未运行完整桌面套件。Desktop 已启用自动保存。

**策略限制。** 内置 MACD 策略返回 19 项指标，报告未提供品种和周期。批量模式在切换图表前拒绝该报告。单独读取仍可取得指标，并返回 `series_verified: false`。

## v1.2.0

[English](https://github.com/CyberChun0329/tradingview-mcp/releases/tag/v1.2.0) · **简体中文**

**Pine 源码与图表应用结果校验**

2026-12-31 · [提交 `c64e8e7`](https://github.com/CyberChun0329/tradingview-mcp/commit/c64e8e74d8ca9cc73834119cda8e4106b485fb5a) · [与v1.1.0比较](https://github.com/CyberChun0329/tradingview-mcp/compare/v1.1.0...v1.2.0)

编译工具会核对编辑器全文、本次编译诊断和活动图表上的指标或策略。三者一致时才报告成功。

### 应用草稿

1. `pine_set_source` 写入后回读全文，返回 `source_sha256`。将它传入可选参数 `expected_source_sha256`，文本不一致时会在应用前停止。
2. `pine_compile` 和 `pine_smart_compile` 任选其一，调用一次即可。它们与 CLI、`scripts/pine_push.js` 共用校验逻辑。应用流程不会尝试保存、发布或改用快捷键。
3. 只有 `verified` 表示成功。`failed` 表示本次编译出现错误，`not_started` 表示尚未点击，`unknown` 表示证据不足。遇到 `unknown` 时，请先检查编辑器和图表，再决定是否重试。

摘要只核对文本。操作期间请保持同一张图表处于活动状态。

### 验证范围

210 项离线测试全部通过。MCP 握手返回 `1.2.0` 和 84 个工具。已在 TradingView Desktop 4.0.0 上只读验证连接和图表读取。Pine 使用离线样例，未在真实编辑器中应用脚本。

## v1.1.0

[English](https://github.com/CyberChun0329/tradingview-mcp/releases/tag/v1.1.0) · **简体中文**

**macOS 图表连接复用与离线测试**

2026-12-31 · [提交 `6437cef`](https://github.com/CyberChun0329/tradingview-mcp/commit/6437cef1803f0f7e63fd134a520658c48ee07525) · [与上游基线比较](https://github.com/CyberChun0329/tradingview-mcp/compare/c05b8f5755ed8e64ea242de88ddbf46aa24d56a4...v1.1.0)

在 macOS 上，`tv_launch` 和 `tv launch` 会优先复用已连接的 TradingView 图表。若应用已打开但没有启用调试端口，默认保留当前窗口并返回 `CDP_RESTART_REQUIRED`。

### 连接与诊断

- `kill_existing` 默认为 `false`。在 macOS 上明确要求重启时，启动器只请求正常退出。若应用仍在运行，启动流程会停止。
- `tv_health_check` 和 `tv status` 分别检查调试端口、图表及图表 API 的就绪状态。两者都不会向 GitHub 查询更新。
- MCP 握手从 `package.json` 读取正在运行的版本号。

### 验证范围

`npm test` 默认只跑离线测试。`npm run test:online` 会将样例发送给在线编译器。`npm run test:e2e` 使用真实桌面，可能改变图表和编辑器。

173 项离线测试全部通过。MCP 握手返回 `1.1.0` 和 84 个工具。
