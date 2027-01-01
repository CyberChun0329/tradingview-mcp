# TradingView MCP Bridge

**English** · [简体中文](README.zh-CN.md)

[Setup guide](SETUP_GUIDE.md) · [Changelog](CHANGELOG.md) · [Tool reference](#tool-reference) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

Connect an MCP client such as Claude Code to TradingView Desktop on your machine. Read charts, work on Pine Script and control the desktop interface through the Chrome DevTools Protocol (CDP). The CLI shares the same core implementation.

This fork continues the work of `tradesdontlie/tradingview-mcp`. The original commit history is preserved. See the [changelog](CHANGELOG.md) for the baseline, release checks and comparisons.

| Release | Highlights |
|---|---|
| [v1.3.0](https://github.com/CyberChun0329/tradingview-mcp/releases/tag/v1.3.0) | Improve Replay, Pine editor and chart compatibility with TradingView Desktop 4. |
| [v1.2.0](https://github.com/CyberChun0329/tradingview-mcp/releases/tag/v1.2.0) | Verify Pine source and confirm the resulting study on the chart. |
| [v1.1.0](https://github.com/CyberChun0329/tradingview-mcp/releases/tag/v1.1.0) | Reuse macOS chart sessions and run offline tests by default. |

> [!WARNING]
> **This tool is not affiliated with, endorsed by, or associated with TradingView Inc.** It interacts with your locally running TradingView Desktop application via Chrome DevTools Protocol. Review the [Disclaimer](#disclaimer) before use.

> [!IMPORTANT]
> **Requires a valid TradingView subscription.** This tool does not bypass or circumvent any TradingView paywall or access control. It reads from and controls the TradingView Desktop app already running on your machine.

> [!NOTE]
> The bridge runs locally. Requested chart data or source can enter your MCP client. Online tools such as `pine_check` send source to TradingView. Use `pine_analyze` for offline static analysis.

> [!CAUTION]
> This tool accesses undocumented internal TradingView APIs via the Electron debug interface. These can change or break without notice in any TradingView update. Pin your TradingView Desktop version if stability matters to you.

## v1.3.0 maintenance notes

The existing 84 tools keep their names. No new dependencies are required.

- Run `tv status --detailed` or call `tv_health_check` with `{"detailed":true}` for one read-only report. Success means the chart API responded. Check the individual observations for pane focus, studies, the editor element and the Replay API. Screenshot capture and compilation stay untested. The report never opens an editor or reads its source.
- A Replay status of `not_loaded` in diagnostics means Desktop has a loader but has yet to initialize the controller. Explicit Replay calls, including `replay_status`, can load it. Only `replay_start` starts a session. See [Replay Mode](#replay-mode) for a manual check.
- To select a chart, pass either a zero-based `index` or a `tab_id` from `tab_list` to `tab_switch`. The ID lasts for that tab's lifetime. In a running MCP server, a lost selection requires an explicit new selection. The CLI equivalent is `tv tab switch --tab-id ID`.
- `quote_get` with a symbol and `batch_run` verify the selected series, then check the original symbol, interval and pane on exit. `pane_set_symbol` keeps the requested symbol and restores focus only. Inspect `restore.status` and `restore.after` on failure. A result may contain valid data even if restoration failed. Avoid concurrent manual changes. The bridge stops on unexpected state and cannot undo linked-pane effects, scripts, studies or Replay actions.
- `chart_set_symbol` and `chart_set_timeframe` return an error if the requested series cannot be verified. Batch failures are counted per item. A requested render wait checks canvas size and loading indicators before capture. Stable dimensions alone cannot prove which frame is visible. CDP capture fails if the requested chart or strategy region is missing, avoiding an unintended full-window image.
- `quote_get` reports the latest chart bar. Its time may reflect Replay or a delayed feed. Batch OHLCV uses the same chart bars and keeps the last bar in time, open, high, low, close, volume order. Missing volume is `null`.
- Open the strategy report first. A report can remain visible after a chart switch. Batch reads require exactly one report that identifies the exchange, symbol and interval. Desktop 4.0.0 omitted those fields in the built-in MACD strategy. Use `data_get_strategy_results` for the displayed metrics and check the series manually when `series_verified` is false.
- `layout_switch` prefers an exact ID or name, then a unique name fragment. Unsaved changes block switching. After `tab_close`, select a tab again. Keep TradingView visible for indicator search. Desktop 4 renamed `Moving Average Exponential` to `Exponential moving average`. Both names work on the tested build.
- Watchlist reads use the full list when available. Offscreen rows can have null quotes. To delete active alerts in bulk, use the JSON boolean `delete_all: true` or `tv alert delete --all` alone. Inspect any unconfirmed write before retrying.
- `pine_analyze` reports line and column for likely mistakes with literal array bounds, including [Pine v6 negative indices](https://www.tradingview.com/pine-script-docs/language/arrays/#negative-indexing). It skips many uncertain cases. It cannot establish that a script compiles or works on a chart.

## How It Works

The MCP server controls your local TradingView Desktop instance through Chrome DevTools Protocol (CDP). Tool discovery works with Desktop closed. Tools that control the chart need a live session.

The debug port is disabled by default and must be explicitly enabled by you using a standard Chromium flag (`--remote-debugging-port=9222`). Nothing happens without that deliberate step.

## What This Tool Does Not Do

- Work without a valid TradingView subscription and installed Desktop app
- Bypass any TradingView paywall or access restriction
- Execute real trades (chart interaction only)
- Work if TradingView changes their internal Electron structure

## Research Context

This project explores an open research question: **how can LLM-based agents interact with professional trading interfaces to support human decision-making?**

Specifically it investigates:

- How structured tool APIs (MCP) can bridge LLMs and stateful desktop financial applications
- What latency, context, and reliability constraints emerge when an agent operates on live chart data
- How agents handle ambiguous financial UI state (e.g. interpreting Pine Script output, reading indicator tables)
- Whether natural language is an effective interface for chart navigation and Pine Script development
- The failure modes of LLM agents operating in real-time data environments

This is not a trading bot. It is an interface layer that makes a trading application legible to an LLM agent, allowing researchers and developers to study human-AI collaboration in financial workflows.

See [RESEARCH.md](RESEARCH.md) for open questions, findings, and related work.

## Prerequisites

- **TradingView Desktop app** (paid subscription required for real-time data)
- **Node.js 18+**
- An MCP client such as **Claude Code**, or a terminal for the CLI
- **macOS, Windows, or Linux**

## What It Does

Gives your AI assistant eyes and hands on your own chart:

- **Pine Script development** — write, inject, compile, debug, and iterate on scripts with AI assistance
- **Chart navigation** — change symbols, timeframes, zoom to dates, add/remove indicators
- **Visual analysis** — read your chart's indicator values, price levels, and annotations
- **Draw on charts** — trend lines, horizontal lines, rectangles, text annotations
- **Manage alerts** — create, list, and delete price alerts
- **Replay practice** — step through historical bars, practice entries/exits
- **Screenshots** — capture chart state for AI visual analysis
- **Multi-pane layouts** — set up 2x2, 3x1, etc. grids with different symbols per pane
- **Monitor your chart** — stream JSONL from your locally running chart for local monitoring scripts
- **CLI access** — run common tasks with `tv` and pipe JSON output to other tools
- **Launch TradingView** — auto-detect and launch with debug mode from any platform

## Quick Start

### 1. Install

```bash
git clone https://github.com/CyberChun0329/tradingview-mcp.git
cd tradingview-mcp
npm ci --ignore-scripts
```

### 2. Launch TradingView with CDP

From the repository root, check for a working local chart first. Launch Desktop only if needed.

```sh
node src/cli/index.js status
node src/cli/index.js launch
node src/cli/index.js status
```

The MCP equivalents are `tv_health_check` and `tv_launch`. On macOS the launcher reuses a working chart. If Desktop is already open without the debugging port, `CDP_RESTART_REQUIRED` leaves the window open. Quit normally when ready. Request a restart only with permission to interrupt the session.

See the [setup guide](SETUP_GUIDE.md) for platform details. The standalone Windows and Linux launch scripts can terminate an existing Desktop process.

### 3. Add to Claude Code

Merge this entry into your project's `.mcp.json`, keeping any existing servers.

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

Replace `/path/to/tradingview-mcp` with your actual path.

### 4. Verify

Reload the MCP connection and call `tv_health_check`. Look for `success`, `cdp_connected` and `api_available` set to `true`.

## CLI

Use `tv --help` to list CLI commands. Regular commands return JSON. Streaming commands emit JSONL.

```bash
# Install globally (optional)
npm link

# Or run directly
node src/cli/index.js --help
```

### Quick Examples

```bash
tv status                          # check connection
tv quote                           # current price
tv symbol AAPL                     # change symbol
tv ohlcv --summary                 # price summary
tv screenshot -r chart             # capture chart
tv pine compile                    # compile Pine Script
tv pane layout 2x2                 # 4-chart grid
tv pane symbol 1 'ES1!'            # set pane symbol
tv stream quote | jq '.close'      # monitor price changes
```

### Command groups

```
tv status / launch / state / symbol / timeframe / type / info / search
tv quote / ohlcv / values
tv data lines/labels/tables/boxes/strategy/trades/equity/depth/indicator
tv pine get/set/compile/raw-compile/analyze/check/save/new/open/list/errors/console
tv draw shape/list/get/remove/clear
tv alert list/create/delete
tv watchlist get/add/add-bulk/remove
tv indicator add/remove/toggle/set/get
tv layout list/switch
tv pane list/layout/focus/symbol
tv tab list/new/close/switch
tv replay start/step/stop/status/autoplay/trade
tv stream quote/bars/values/lines/labels/tables/all
tv ui click/keyboard/hover/scroll/find/eval/type/panel/fullscreen/mouse
tv screenshot / discover / ui-state / range / scroll
```

## Streaming

The `tv stream` commands poll Desktop over local CDP and write changes to stdout. Check where you send that output. Other commands, including `pine_check` and `symbol_search`, make online requests.

> [!WARNING]
> Programmatic consumption of TradingView data may conflict with their Terms of Use regardless of the data source. You are solely responsible for ensuring your usage complies.

```bash
tv stream quote                          # price tick monitoring
tv stream bars                           # bar-by-bar updates
tv stream values                         # indicator value monitoring
tv stream lines --filter "NY Levels"     # price level monitoring
tv stream tables --filter Profiler       # table data monitoring
tv stream all                            # all panes at once (multi-symbol)
```

## How Claude Knows Which Tool to Use

Claude reads [`CLAUDE.md`](CLAUDE.md) automatically when working in this project. It includes examples of how to choose tools for common tasks.

| You say... | Claude uses... |
|------------|---------------|
| "What's on my chart?" | `chart_get_state` → `data_get_study_values` → `quote_get` |
| "What levels are showing?" | `data_get_pine_lines` → `data_get_pine_labels` |
| "Read the session table" | `data_get_pine_tables` with `study_filter` |
| "Give me a full analysis" | `quote_get` → `data_get_study_values` → `data_get_pine_lines` → `data_get_pine_labels` → `data_get_pine_tables` → `data_get_ohlcv` (summary) → `capture_screenshot` |
| "Switch to AAPL daily" | `chart_set_symbol` → `chart_set_timeframe` |
| "Write a Pine Script for..." | `pine_set_source` → `pine_smart_compile` → `pine_get_errors` |
| "Start replay at March 1st" | `replay_start` → `replay_step` → `replay_stop` |
| "Set up a 4-chart grid" | `pane_set_layout` → `pane_set_symbol` for each pane |
| "Draw a level at 24500" | `draw_shape` (horizontal_line) |
| "Take a screenshot" | `capture_screenshot` |

## Tool reference

The server registers 84 tools. Use the MCP client’s tool list for each input schema.

### Chart Reading

| Tool | When to use | Output size |
|------|------------|-------------|
| `chart_get_state` | First call — get symbol, timeframe, all indicator names + IDs | ~500B |
| `data_get_study_values` | Read current RSI, MACD, BB, EMA values from all indicators | ~500B |
| `quote_get` | Read the latest chart bar, including its timestamp | ~200B |
| `data_get_ohlcv` | Get price bars. Use `summary: true` for compact stats | 500B (summary) / 8KB (100 bars) |
| `depth_get` | Read the open depth panel | Varies |
| `data_get_indicator` | Read one study by entity ID | Varies |
| `data_get_strategy_results` / `data_get_trades` / `data_get_equity` | Read strategy results, simulated trades and equity | Varies |

### Custom Indicator Data (Pine Drawings)

Read `line.new()`, `label.new()`, `table.new()`, `box.new()` output from any visible Pine indicator.

| Tool | When to use | Output size |
|------|------------|-------------|
| `data_get_pine_lines` | Read horizontal price levels (support/resistance, session levels) | ~1-3KB |
| `data_get_pine_labels` | Read text annotations + prices ("PDH 24550", "Bias Long") | ~2-5KB |
| `data_get_pine_tables` | Read data tables (session stats, analytics dashboards) | ~1-4KB |
| `data_get_pine_boxes` | Read price zones / ranges as {high, low} pairs | ~1-2KB |

For a specific indicator, pass a name filter such as `study_filter: "Profiler"`.

### Chart Control

| Tool | What it does |
|------|-------------|
| `chart_set_symbol` | Change ticker (BTCUSD, AAPL, ES1!, NYMEX:CL1!) |
| `chart_set_timeframe` | Change resolution (1, 5, 15, 60, D, W, M) |
| `chart_set_type` | Change style (Candles, HeikinAshi, Line, Area, Renko) |
| `chart_manage_indicator` | Add/remove indicators. **Use full names**: "Relative Strength Index" not "RSI" |
| `chart_scroll_to_date` | Jump to a date (ISO: "2025-01-15") |
| `chart_get_visible_range` / `chart_set_visible_range` | Inspect or set the visible range with Unix timestamps |
| `indicator_search` / `indicator_add` | Find an indicator in the dialog or add a search result |
| `symbol_info` / `symbol_search` | Symbol metadata and search |
| `indicator_set_inputs` / `indicator_toggle_visibility` | Change indicator settings, show/hide |

### Multi-Pane Layouts

| Tool | What it does |
|------|-------------|
| `pane_list` | List all panes with symbols and active state |
| `pane_set_layout` | Change grid: `s`, `2h`, `2v`, `2x2`, `4`, `6`, `8` |
| `pane_focus` | Focus a specific pane by index |
| `pane_set_symbol` | Set a pane symbol and restore the previous focus |

### Tab Management

| Tool | What it does |
|------|-------------|
| `tab_list` | List open chart tabs |
| `tab_new` / `tab_close` | Open/close tabs |
| `tab_switch` | Select a tab by index or target ID |

### Pine Script Development

| Tool | Step |
|------|------|
| `pine_set_source` | Replace the editor buffer and compare the full text with the input |
| `pine_compile` / `pine_smart_compile` | Apply once, check compiler diagnostics and identify the resulting study |
| `pine_get_errors` | Read errors and warnings separately |
| `pine_get_console` | Read console output |
| `pine_save` | Explicit cloud save, only when separately authorized |
| `pine_get_source` | Read current script (**warning: can be 200KB+ for complex scripts**) |
| `pine_new` | Create blank indicator/strategy/library |
| `pine_open` / `pine_list_scripts` | Open or list saved scripts |
| `pine_analyze` | Offline static analysis (no chart needed) |
| `pine_check` | Server-side compile check (no chart needed) |

#### Applying a local draft

Start with `pine_new` on a disposable chart. It requests a native template and verifies the draft. `pine_open` verifies the saved document ID and version. Both refuse to replace visible edits. `pine_set_source` refuses known unsaved edits. When it opens a hidden editor, it requires a clean draft before writing. Keep the local file authoritative. After `pine_set_source` succeeds, pass
its `source_sha256` to **one** compile tool as `expected_source_sha256`. The CLI equivalent is
`tv pine compile --expected-source-sha256 HASH`. Without a digest, Apply checks the current buffer only.
`node scripts/pine_push.js` performs both steps with `scripts/current.pine`. It requires a clean draft.

Digests use UTF-8 with CRLF and CR normalized to LF. The counts include trailing newlines and use
JavaScript string length for `char_count`. Apply rechecks the full text, model and chart in the same page.
Desktop 4 can save a named script when you click Update. Apply stops with `PINE_SAVE_REQUIRED` when it detects that path or an edited named script. Applying a draft can still persist a draft through TradingView and change the chart. Use `pine_check` to compile a sample without applying it. `pine_save` requires a named document and separate authorization. It verifies the document ID, version change and clean editor. Name new drafts manually.

| Status | Meaning |
|---|---|
| `verified` | Fresh compilation and chart messages, no errors, and a single matching new study ID or changed revision |
| `failed` | New compiler errors. Inspect line and column information |
| `not_started` | Nothing clicked. Check the source hash, editor, chart or control availability |
| `unknown` | The action may have taken effect. Inspect the editor and chart before any retry |

Only `verified` reports success. The other results set MCP `isError` and a nonzero CLI exit code.
The current chart and editor are bound during each compile. The digest verifies text across calls.
It does not lock a tab or pane between separate calls. Never switch charts mid-workflow.
Apply waits up to 10 seconds for new console rows and a matching chart change. A delayed start requires a busy transition tied to the click. Desktop may leave Add disabled after success.
Unrecognized or hidden messages, computed titles,
duplicate study names, or a missing revision for an in-place update can leave the result unknown.
Offline tests simulate these cases. A successful tool handshake alone cannot verify a Desktop build's editor UI.

### Replay Mode

Pick a date with several historical bars ahead. Call `replay_start` with `{"date":"YYYY-MM-DD"}`, then call `replay_step` once per bar with autoplay off. Each successful step requires a later Replay timestamp. If a step times out, check `replay_status` and the chart before retrying. The Replay clock can show the end of a bar while the chart labels its opening time.

On Desktop 4, `replay_start` selects the date directly. Keep the same chart, symbol and interval. When you call `replay_stop`, the bridge waits for the toolbar to close and the live series to load, then restores the manual price ranges recorded at the first start. If loading times out, retry `replay_stop` on the original chart.

| Tool | Step |
|------|------|
| `replay_start` | Enter replay at a date |
| `replay_step` | Advance one bar |
| `replay_autoplay` | Auto-advance (set speed in ms) |
| `replay_trade` | Simulate buying, selling or closing a position in Replay |
| `replay_status` | Check position, P&L, date |
| `replay_stop` | Return to realtime |

### Drawing, Alerts, UI Automation

| Tool | What it does |
|------|-------------|
| `draw_shape` | Draw horizontal_line, trend_line, rectangle, text |
| `draw_list` / `draw_get_properties` / `draw_remove_one` / `draw_clear` | Manage drawings |
| `alert_create` / `alert_list` / `alert_delete` | Manage price alerts |
| `capture_screenshot` | Screenshot (regions: full, chart, strategy_tester) |
| `batch_run` | Run actions, report item failures and restore the original chart |
| `watchlist_get` / `watchlist_add` / `watchlist_add_bulk` / `watchlist_remove` | Read/modify watchlist |
| `layout_list` / `layout_new` / `layout_switch` | Manage saved layouts |
| `ui_open_panel` / `ui_fullscreen` / `ui_find_element` | Manage panels and find controls |
| `ui_click` / `ui_mouse_click` / `ui_hover` / `ui_scroll` | Interact with the desktop interface |
| `ui_keyboard` / `ui_type_text` / `ui_evaluate` | Send input or run JavaScript in the page |
| `tv_launch` / `tv_health_check` / `tv_discover` / `tv_ui_state` | Check the connection, available APIs and desktop UI |
| `tv_update` | Explicitly update an eligible installation from its Git remote |

## Context Management

Tools return compact output by default to minimize context usage. For a typical "analyze my chart" workflow, total context is ~5-10KB instead of ~80KB.

| Feature | How it saves context |
|---------|---------------------|
| Pine lines | Returns deduplicated price levels only, not every line object |
| Pine labels | Capped at 50 per study, text+price only |
| Pine tables | Pre-formatted row strings, no cell metadata |
| Pine boxes | Deduplicated {high, low} zones only |
| OHLCV summary mode | Stats + last 5 bars instead of all bars |
| Indicator inputs | Encrypted/encoded blobs auto-filtered |
| `verbose: true` | Request raw details for Pine lines, labels or boxes |
| `study_filter` | Target one indicator instead of scanning all |

## Finding TradingView on Your System

If `tv_launch` cannot find TradingView, check these common locations.

| Platform | Common Locations |
|----------|-----------------|
| **Mac** | `/Applications/TradingView.app/Contents/MacOS/TradingView` |
| **Windows** | `%LOCALAPPDATA%\TradingView\TradingView.exe`, `%PROGRAMFILES%\WindowsApps\TradingView*\TradingView.exe` |
| **Linux** | `/opt/TradingView/tradingview`, `~/.local/share/TradingView/TradingView`, `/snap/tradingview/current/tradingview` |

The default debugging flag is `--remote-debugging-port=9222`.

## Testing

```bash
# Offline, including simulated desktop launches and connection failures
npm test
npm run lint
```

Run `npm run test:online` only to send sample scripts to TradingView's compiler.
`npm run test:e2e` uses a live Desktop and can change the chart and editor. Use an authorized disposable session with one chart and no open Pine documents. Desktop may autosave chart changes.
`npm run test:all` includes both. Ordinary unit tests run neither.

## Architecture

```
Claude Code  ←→  MCP Server (stdio)  ←→  CDP (port 9222)  ←→  TradingView Desktop (Electron)
```

- The server exposes 84 tools over stdio and shares core functions with the `tv` CLI.
- The bridge uses Chrome DevTools Protocol on `localhost:9222`.
- The streaming loop removes duplicate observations and writes JSONL to stdout.
- The direct runtime dependencies are `@modelcontextprotocol/sdk` and `chrome-remote-interface`.

## Attributions

This fork retains the commit history and [MIT license](LICENSE) from `tradesdontlie/tradingview-mcp`. The [changelog](CHANGELOG.md) separates that history from subsequent releases.

This project is not affiliated with, endorsed by, or associated with:
- **TradingView Inc.** — TradingView is a trademark of TradingView Inc.
- **Anthropic** — Claude and Claude Code are trademarks of Anthropic, PBC.

This tool is an independent MCP server that connects to Claude Code via the standard MCP protocol. It does not contain or modify any Anthropic software.

## Disclaimer

This project is provided **for personal, educational, and research purposes only**.

**How this tool works:** This tool uses Chrome DevTools Protocol (CDP), the standard debugging interface built into Chromium-based applications. The chart connection uses local CDP. Online features such as `pine_check` and `symbol_search` send requests to TradingView. Review the input before using them. The debug port must be explicitly enabled by the user via a standard Chromium command-line flag (`--remote-debugging-port=9222`).

By using this software, you acknowledge and agree that:

1. **You are solely responsible** for ensuring your use of this tool complies with [TradingView's Terms of Use](https://www.tradingview.com/policies/) and all applicable laws.
2. TradingView's Terms of Use **restrict automated data collection, scraping, and non-display usage** of their platform and data. This tool uses Chrome DevTools Protocol to programmatically interact with the TradingView Desktop app, which may conflict with those terms.
3. **You assume all risk** associated with using this tool. The authors are not responsible for any account bans, suspensions, legal actions, or other consequences resulting from its use.
4. This tool **must not be used** for, including but not limited to:
   - Redistributing, reselling, or commercially exploiting TradingView's market data
   - Circumventing TradingView's access controls or subscription restrictions
   - Performing automated trading or algorithmic decision-making using extracted data
   - Violating the intellectual property rights of Pine Script indicator authors
   - Using the chart bridge to collect data directly from TradingView servers or infrastructure
5. The streaming functionality monitors your locally running TradingView Desktop instance only. It does not connect to TradingView's servers or extract data from TradingView's infrastructure.
6. Market data accessed through this tool remains subject to exchange and data provider licensing terms. **Do not redistribute, store, or commercially exploit any data obtained through this tool.**
7. This tool accesses internal, undocumented TradingView application interfaces that may change or break at any time without notice.

**Use at your own risk.** If you are unsure whether your intended use complies with TradingView's terms, do not use this tool.

## License

MIT — see [LICENSE](LICENSE) for details.

The MIT license applies to the source code of this project only. It does not grant any rights to TradingView's software, data, trademarks, or intellectual property.
