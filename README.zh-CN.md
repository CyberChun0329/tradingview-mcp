# TradingView MCP Bridge

[English](README.md) · **简体中文**

[安装指南](SETUP_GUIDE.zh-CN.md) · [版本记录](CHANGELOG.zh-CN.md) · [贡献指南](CONTRIBUTING.zh-CN.md) · [安全说明](SECURITY.zh-CN.md)

通过 Chrome DevTools Protocol（CDP）将 Claude Code 等 MCP 客户端连接到本机的 TradingView Desktop。你可以读取图表、开发 Pine Script、操作桌面界面，也可以用命令行完成常用任务。

本项目延续 `tradesdontlie/tradingview-mcp` 的开发，保留了原仓库的提交历史。[版本记录](CHANGELOG.zh-CN.md)提供了原始基线、各版验证范围和差异链接。

| 发布版本 | 主要变化 |
|---|---|
| [v1.3.0](CHANGELOG.zh-CN.md#v130) | 适配 TradingView Desktop 4，改进回放、Pine 编辑器和图表操作。 |
| [v1.2.0](CHANGELOG.zh-CN.md#v120) | 核对 Pine 源码，并确认指标或策略是否成功应用到图表。 |
| [v1.1.0](CHANGELOG.zh-CN.md#v110) | 复用 macOS 图表连接，默认只运行离线测试。 |

> [!WARNING]
> 本项目与 TradingView Inc. 无隶属或合作关系，也未获其认可。使用前请阅读[免责声明](#免责声明)。

> [!IMPORTANT]
> 请使用已安装的 TradingView Desktop 和有效订阅。本工具沿用客户端已有的访问权限。

> [!NOTE]
> MCP 桥接服务在本机运行。你请求读取的图表数据或源码可能进入所用的 MCP 客户端。`pine_check` 会将源码发给 TradingView 进行在线编译检查。离线静态分析可用 `pine_analyze`。

> [!CAUTION]
> 本项目经 Electron 调试接口使用 TradingView 未公开的内部接口。客户端更新可能导致相关功能失效。对稳定性有要求时，可固定已验证的 Desktop 版本。

## v1.3.0 维护说明

保留全部 84 个工具的名称，未增加依赖。

- 运行 `tv status --detailed` 或向 `tv_health_check` 传入 `{"detailed":true}`。成功表示图表接口有响应。报告分别列出窗格焦点、指标、编辑器元素和回放接口状态。检查不会打开编辑器、读取源码、截图或编译。
- 回放诊断中的 `not_loaded` 表示 Desktop 具备加载入口，尚未初始化回放组件。直接调用回放工具（包括 `replay_status`）可以加载组件。只有 `replay_start` 会启动回放。
- `tab_switch` 接受从 0 开始的 `index` 或 `tab_list` 返回的 `tab_id`，二选一。ID 在标签页关闭前有效。当前 MCP 会话丢失选中标签页后，需要重新选择。命令行为 `tv tab switch --tab-id ID`。
- 指定品种的 `quote_get` 和 `batch_run` 核验目标数据序列，退出时复核原品种、周期和窗格。`pane_set_symbol` 保留指定品种，只恢复焦点。失败时查看 `restore.status` 和 `restore.after`。即便返回了有效数据，恢复仍可能失败。操作期间请避免手动切换图表。遇到意外状态时工具会停止，无法撤销联动窗格、脚本、指标或回放产生的变化。
- `chart_set_symbol` 和 `chart_set_timeframe` 在无法验证目标序列时返回错误。批量操作逐项记录失败。请求等待渲染时会检查画布尺寸和加载状态，尺寸稳定仍不能证明画面内容正确。找不到指定图表或策略区域时，CDP 截图会报错，避免误截整个窗口。
- `quote_get` 读取图表最后一根 K 线，时间可能受回放或延迟行情影响。批量 OHLCV 也直接读取图表 K 线，最后一根按时间、开、高、低、收、成交量排列。缺失的成交量返回 `null`。
- 请先打开策略报告。切换图表后可能仍显示旧报告，批量读取要求有且仅有一份报告能确认交易所、品种和周期。Desktop 4.0.0 内置 MACD 策略报告缺少这些字段。可用 `data_get_strategy_results` 读取当前报告，若 `series_verified` 为 `false`，请手动核对品种和周期。
- `layout_switch` 优先精确匹配 ID 或名称，其次使用只匹配一个布局的名称片段。有未保存更改时停止切换。`tab_close` 后请重新选择标签页。搜索指标时保持窗口可见。Desktop 4 将 `Moving Average Exponential` 改名为 `Exponential moving average`，实测两种名称都可添加。
- 自选读取优先使用完整列表，屏幕外的行情可能为空。批量删除活动警报须单独使用 JSON 布尔值 `delete_all: true` 或 `tv alert delete --all`。写入结果未确认时，先检查再决定是否重试。
- `pine_analyze` 对可识别的数组下标越界给出行列位置，支持 [Pine v6 负索引](https://www.tradingview.com/pine-script-docs/language/arrays/#negative-indexing)。它会跳过很多无法确定的情形，仍需另行验证编译和图表行为。

### 手动验证回放

选择后面还有多根历史 K 线的日期，用 `{"date":"YYYY-MM-DD"}` 调用 `replay_start`。保持自动播放关闭，每次调用一次 `replay_step`。回放时间必须向前推进，工具才会报告成功。若超时，先核对 `replay_status` 和图表，再决定是否重试。图表通常标记开盘时间，回放时钟可能显示该根 K 线的结束时间。

在 Desktop 4 上，`replay_start` 会直接选择回放日期。请保持图表、品种和周期不变。调用 `replay_stop` 后，工具会等回放工具栏关闭、实时行情加载完成，再恢复首次启动回放前的手动价格轴范围。若加载超时，请在原图表上重试 `replay_stop`。

## 工作方式

```text
Claude Code ←→ MCP 服务（stdio）←→ 本机 CDP（默认端口 9222）←→ TradingView Desktop（Electron）
```

关闭 Desktop 时，MCP 客户端仍可发现工具。读写图表需要具备可用图表的 Desktop 会话。调试端口默认关闭，由用户通过 Chromium 参数 `--remote-debugging-port=9222` 显式开启。回放中的买入、卖出和平仓均为模拟操作。

## 安装与连接

### 1. 安装依赖

需要 TradingView Desktop、Node.js 18 或更高版本，以及 macOS、Windows 或 Linux。实时行情需要符合 TradingView 的付费订阅要求。MCP 接入示例使用支持 MCP 的 Claude Code，CLI 可直接在终端运行。

```bash
git clone https://github.com/CyberChun0329/tradingview-mcp.git
cd tradingview-mcp
npm ci --ignore-scripts
```

### 2. 启动 TradingView Desktop 并检查图表

在仓库目录先检查连接，已连上时可跳过启动步骤。也可在配置好 MCP 后调用 `tv_launch` 和 `tv_health_check`。

```bash
node src/cli/index.js status
node src/cli/index.js launch
node src/cli/index.js status
```

- **macOS** 会复用指定端口上已就绪的图表。如果 Desktop 已开启但未启用该端口，启动命令返回 `CDP_RESTART_REQUIRED`，原窗口会保持打开。准备好后正常退出 Desktop，再重试。只有在明确获准中断当前工作时，才向 `tv_launch` 传入 `kill_existing: true`。此时会请求正常退出，如果应用仍在运行，流程会停止。
- **Windows** 支持检测 MSIX 和 Microsoft Store 安装。如果从 `WindowsApps` 启动失败或 CDP 未就绪，启动工具可改用本机的安装包副本。使用副本时结果含 `msix_local_copy: true`。
- **Linux** 会查找常见安装位置和 PATH。若需手动启动，可执行 `/path/to/TradingView --remote-debugging-port=9222`。

常见位置包括 macOS 的 `/Applications/TradingView.app/Contents/MacOS/TradingView`、Windows 的 `%LOCALAPPDATA%\TradingView\TradingView.exe` 或 `%PROGRAMFILES%\WindowsApps\` 下的 MSIX 安装，以及 Linux 的 `/opt/TradingView/tradingview`、`~/.local/share/TradingView/TradingView` 或 `/snap/tradingview/current/tradingview`。

仓库也提供 macOS 的 `scripts/launch_tv_debug_mac.sh`、Windows 的 `scripts/launch_tv_debug.bat` 和 Linux 的 `scripts/launch_tv_debug_linux.sh`。Windows 和 Linux 的这两个脚本会先终止已有的 Desktop 进程。请先保存工作并确认可以中断会话。

### 3. 接入 Claude Code

在项目根目录的 `.mcp.json` 中加入以下配置。如果已有其他 MCP 服务，将 `tradingview` 合并到现有的 `mcpServers`。把示例中的路径换成实际安装目录的绝对路径。

```json
{
  "mcpServers": {
    "tradingview": {
      "command": "node",
      "args": ["/path/to/tradingview-mcp/src/server.js"]
    }
  }
}
```

### 4. 验证连接

重新启动 Claude Code，请它调用 `tv_health_check`。连接和图表 API 均就绪时，结果中的 `success`、`cdp_connected` 和 `api_available` 应为 `true`。遇到 `CDP_NO_CHART` 或 `CDP_CHART_NOT_READY` 时，先打开图表或等它加载完毕，再检查。CLI 的 `status` 和 MCP 的 `tv_health_check` 均只检查连接与图表状态，无需查询 GitHub 更新。

## 常用工作流

Claude Code 在本项目中工作时会读取 [CLAUDE.md](CLAUDE.md)。下表按常见任务列出了工具调用顺序。

| 你可以这样问 | 常用调用顺序 |
| --- | --- |
| 当前图表有哪些指标？ | `chart_get_state` → `data_get_study_values` → `quote_get` |
| 指标画出了哪些价位？ | `data_get_pine_lines` → `data_get_pine_labels` |
| 读取 Profiler 的表格 | `data_get_pine_tables`，将 `study_filter` 设为 `Profiler` |
| 分析当前图表 | 获取行情、指标值和 Pine 图形，再按需获取 K 线摘要和截图 |
| 切换到 AAPL 日线 | `chart_set_symbol` → `chart_set_timeframe` |
| 把这份 Pine 草稿应用到图表 | `pine_set_source` → `pine_smart_compile` → `pine_get_errors` |
| 从指定日期开始历史回放 | `replay_start` → `replay_step` → `replay_stop` |
| 设置四图布局 | `pane_set_layout` → 对各窗格调用 `pane_set_symbol` |
| 在 24500 画一条水平线 | 调用 `draw_shape`，形状选 `horizontal_line` |
| 截取当前图表 | 调用 `capture_screenshot`，区域选 `chart` |

## MCP 工具（84 项）

| 用途 | 工具 |
| --- | --- |
| 连接、界面状态与更新 | `tv_health_check`、`tv_launch`、`tv_discover`、`tv_ui_state`、`tv_update` |
| 图表状态与导航 | `chart_get_state`、`chart_set_symbol`、`chart_set_timeframe`、`chart_set_type`、`chart_get_visible_range`、`chart_set_visible_range`、`chart_scroll_to_date`、`symbol_info`、`symbol_search` |
| 读取行情、指标与策略结果 | `quote_get`、`depth_get`、`data_get_ohlcv`、`data_get_study_values`、`data_get_indicator`、`data_get_strategy_results`、`data_get_trades`、`data_get_equity` |
| 读取 Pine 图形 | `data_get_pine_lines`、`data_get_pine_labels`、`data_get_pine_tables`、`data_get_pine_boxes` |
| 搜索和管理指标 | `chart_manage_indicator`、`indicator_search`、`indicator_add`、`indicator_set_inputs`、`indicator_toggle_visibility` |
| Pine 编辑与应用 | `pine_get_source`、`pine_set_source`、`pine_compile`、`pine_smart_compile`、`pine_get_errors`、`pine_get_console` |
| Pine 脚本管理与检查 | `pine_new`、`pine_open`、`pine_list_scripts`、`pine_save`、`pine_analyze`、`pine_check` |
| 窗格、标签页和布局 | `pane_list`、`pane_set_layout`、`pane_focus`、`pane_set_symbol`、`tab_list`、`tab_new`、`tab_close`、`tab_switch`、`layout_list`、`layout_new`、`layout_switch` |
| 绘图、截图和批量操作 | `draw_shape`、`draw_list`、`draw_get_properties`、`draw_remove_one`、`draw_clear`、`capture_screenshot`、`batch_run` |
| 价格提醒与自选列表 | `alert_create`、`alert_list`、`alert_delete`、`watchlist_get`、`watchlist_add`、`watchlist_add_bulk`、`watchlist_remove` |
| 历史回放 | `replay_start`、`replay_step`、`replay_autoplay`、`replay_trade`、`replay_status`、`replay_stop` |
| 界面自动化 | `ui_click`、`ui_mouse_click`、`ui_open_panel`、`ui_fullscreen`、`ui_keyboard`、`ui_type_text`、`ui_hover`、`ui_scroll`、`ui_find_element`、`ui_evaluate` |

### 控制返回体积

- 先用 `chart_get_state` 读取品种、周期和指标 ID，后续调用可复用这些 ID。添加或移除指标时用完整名称，例如 `Relative Strength Index`。
- `data_get_ohlcv` 传入 `summary: true` 可返回统计摘要和最后五根 K 线。确实需要逐根数据时再请求明细。
- 读取可见 Pine 指标的线条、标签、表格和区域时，用 `study_filter` 按指标名称筛选。默认返回去重的价位和区域、简化的标签，以及格式化的表格行。需要线条、标签或区域的底层数据时再用 `verbose: true`。
- 复杂脚本的 `pine_get_source` 响应可能超过 200 KB。仅在需要读取源码时调用。

### 应用本地 Pine 草稿

先在临时图表中用 `pine_new` 打开原生模板并核对草稿身份。`pine_open` 会核对已保存脚本的 ID 和版本。两者遇到可见的未保存修改都会停止。`pine_set_source` 检测到未保存的编辑时会拒绝写入。若需打开隐藏的编辑器，只会写入已确认没有改动的草稿。

以本地文件为准，使用专供测试的编辑器和图表。先调用 `pine_set_source` 替换编辑器缓冲区并逐字核对回读。成功后，将返回的 `source_sha256` 作为 `expected_source_sha256` 传给 `pine_compile` 或 `pine_smart_compile`，择一调用一次即可。CLI 的对应命令如下，将 `HASH` 替换为实际摘要。

```bash
node src/cli/index.js pine compile --expected-source-sha256 HASH
```

也可准备 `scripts/current.pine`，再运行 `node scripts/pine_push.js`。脚本只替换未修改的草稿，并将通过回读验证的摘要传给编译工具。

SHA-256 按 UTF-8 计算，CRLF 和 CR 统一为 LF。计数包含末尾换行，`char_count` 使用 JavaScript 字符串长度。应用操作会在同一页面复核完整源码、编辑器模型和当前图表，只点击一次已确认的应用控件。Desktop 4 更新已命名脚本时可能自动保存。检测到这条路径或已修改的命名脚本时，工具会返回 `PINE_SAVE_REQUIRED` 并停止。应用草稿仍可能让 TradingView 持久化草稿并改变图表。只需检查编译时可用 `pine_check`。`pine_save` 需单独授权，只用于已命名脚本，保存后核对 ID、版本变化和未保存状态。新草稿需手动命名。

| 状态 | 含义 |
| --- | --- |
| `verified` | 确认出现新的编译和图表应用消息，且没有错误。找到一个匹配的新指标 ID，或确认原指标的版本已变化。 |
| `failed` | 出现新的编译错误。查看行列信息和诊断。 |
| `not_started` | 尚未点击应用。检查源码摘要、编辑器、图表或应用控件。 |
| `unknown` | 操作可能已经生效。重试前先检查编辑器和图表。 |

只有 `verified` 表示成功。其余状态在 MCP 中设置 `isError`，在 CLI 中返回非零退出码。摘要用来跨调用核对文本，不会锁定标签页或窗格。不传摘要时，应用只校验当前缓冲区。操作期间请保持图表和编辑器不变。

工具最多等待 10 秒，核对新增的控制台消息和图表变化。若开始消息延迟出现，必须先观察到点击引起的忙碌状态。上图成功后，添加按钮仍可能保持禁用。不可见或无法识别的控制台消息、动态生成的标题、同名指标，以及原地更新时缺少版本变化证据，都可能导致 `unknown`。离线测试会模拟这些情形。MCP 握手成功后，仍需在实际 Desktop 版本中验证编辑器界面是否兼容。

## 命令行

在仓库目录可直接运行 `node src/cli/index.js`。如需从其他目录使用 `tv` 命令，可在仓库运行 `npm link`。结果可通过管道交给 `jq`，普通命令输出 JSON，`stream` 按行输出 JSONL。

```bash
node src/cli/index.js --help
node src/cli/index.js quote
node src/cli/index.js symbol AAPL
node src/cli/index.js ohlcv --summary
node src/cli/index.js screenshot -r chart
node src/cli/index.js pane layout 2x2
node src/cli/index.js pane symbol 1 'ES1!'
```

### 本地图表监控

`stream` 通过本机 CDP 定时读取当前 Desktop 会话，去重后将变化写到标准输出。该功能只访问本机 Desktop，无需直连 TradingView 服务器。以程序读取和使用数据仍受 [TradingView 使用条款](https://www.tradingview.com/policies/) 约束。

```bash
node src/cli/index.js stream quote | jq '.close'
node src/cli/index.js stream bars
node src/cli/index.js stream values
node src/cli/index.js stream lines --filter "NY Levels"
node src/cli/index.js stream tables --filter Profiler
node src/cli/index.js stream all
```

MCP 与 CLI 共享核心实现。生产运行依赖为 `@modelcontextprotocol/sdk` 和 `chrome-remote-interface`。

## 测试

```bash
npm test
npm run lint
```

`npm test` 运行离线单元测试，包括模拟 Desktop 启动和连接故障。`npm run test:online` 会将示例脚本发送给 TradingView 编译器。`npm run test:e2e` 使用实际 Desktop 会话，可能改变图表和编辑器，请在获准的临时会话中运行，只打开一张图表并关闭 Pine 文档。Desktop 可能自动保存图表更改。`npm run test:all` 同时包含离线、在线和端到端测试。

## 研究背景

项目研究大语言模型智能体如何与专业交易界面交互，辅助人的判断。关注的问题包括 MCP 如何接入有状态的金融桌面应用、实时图表操作中的延迟和可靠性、如何解释含义不明确的界面状态、自然语言能否有效支持图表导航和 Pine 开发，以及智能体在实时数据环境中的失效方式。详见[研究说明](RESEARCH.zh-CN.md)。

## 商标与项目关系

TradingView 是 TradingView Inc. 的商标。Claude 和 Claude Code 是 Anthropic, PBC 的商标。本项目与上述公司无隶属或合作关系，也未获其认可。它通过标准 MCP 协议接入 Claude Code，不包含或修改 Anthropic 软件。

## 免责声明

本项目仅供个人、教学和研究使用。桥接服务通过用户显式启用的 Chromium 调试接口访问本机 Desktop，沿用账号和客户端已有的权限。使用本项目，即表示你理解并同意以下事项。

1. 你须自行确保使用方式符合 [TradingView 使用条款](https://www.tradingview.com/policies/)及适用法律。TradingView 对自动化数据采集、抓取和非展示性使用设有限制。通过 CDP 以程序操作客户端可能与这些条款冲突。
2. 你自行承担使用风险。项目作者对账户限制、封禁、法律行动或其他后果不承担责任。
3. 请勿转售、重新分发、存储或商业利用通过本工具取得的市场数据。相关数据仍受交易所和数据供应商的许可条款约束。
4. 请勿通过本工具绕过访问控制或订阅限制、侵犯 Pine Script 指标作者的知识产权，或使用提取的数据进行自动交易或算法决策。
5. 图表桥接和监控面向本机 Desktop。请勿将其用于直接访问 TradingView 的服务器或基础设施。在线检查工具按功能向 TradingView 发出请求，例如 `pine_check` 会发送源码，`symbol_search` 会发送搜索词，使用前请先确认可以发送。
6. TradingView 未公开的内部接口可能随时变动或失效。若无法确认预期用途符合 TradingView 的条款，请停止使用。

## 许可证

本项目源码以 MIT 许可证发布，详见 [LICENSE](LICENSE)。许可范围限于本项目源码，不授予对 TradingView 软件、数据、商标或知识产权的权利。
