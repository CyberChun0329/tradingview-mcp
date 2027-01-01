# Changelog

**English** · [简体中文](CHANGELOG.zh-CN.md) · [README](README.md)

This log covers releases maintained by [CyberChun0329](https://github.com/CyberChun0329/tradingview-mcp). The original `tradesdontlie/tradingview-mcp` history is preserved through [`c05b8f5`](https://github.com/CyberChun0329/tradingview-mcp/commit/c05b8f5755ed8e64ea242de88ddbf46aa24d56a4). Dates use UTC. Test counts refer to the checks recorded for each release.

## [v1.3.0](https://github.com/CyberChun0329/tradingview-mcp/releases/tag/v1.3.0) · TradingView Desktop 4 compatibility

**English** · [简体中文](CHANGELOG.zh-CN.md#v130)

2027-01-01 · [Commit `4541ede`](https://github.com/CyberChun0329/tradingview-mcp/commit/4541ede4c62835f2350ddff037203aad6d92a24e) · [Compare with v1.2.0](https://github.com/CyberChun0329/tradingview-mcp/compare/v1.2.0...v1.3.0)

**After the v1.3.0 tag.** The Replay fix on [main](https://github.com/CyberChun0329/tradingview-mcp/compare/v1.3.0...main) prevents a leftover date picker and toolbar and restores manual price ranges when live data returns. The original tag and its downloads are unchanged.

- Load Replay on demand in Desktop 4.0. Passive diagnostics distinguish `not_loaded` from `unavailable`. Wait for date selection, reject stalled steps and check that Replay stops.
- Add optional detailed health checks and stable chart tab IDs. Verify symbol and interval changes, report restoration failures and avoid unintended full-window captures.
- Report likely Pine array bounds errors with line and column numbers during offline analysis. The 84 tool names and dependency set are unchanged.
- Use the native Pine editor and verify document changes. Read Desktop 4 console rows, match each Apply to compiler diagnostics and a study change, and protect unsaved edits. The desktop test uses a temporary template and removes only its own drawing.
- Verify the Replay clock again after date changes. Accept targets inside the latest bar and queue ordinary OHLCV reads until batch restoration finishes. Keep indicator search and creation on the selected chart. Accept the previous EMA name on Desktop 4.
- Verify shell tab closure, unique layout matches and minimized strategy panels. Read virtualized watchlists from list metadata when available. Reject ambiguous bulk alert deletion and return nonzero CLI status for failed operations.

**Release checks.** Lint, 338 offline tests and five online compiler fixtures passed. STDIO reported version 1.3.0 with the same 84 tool names. Compared with 1.2.0, `tab_switch` accepts a stable ID as an alternative to the index and `tv_health_check` accepts `detailed`.

**Desktop 4.0.0 on macOS.** A native Pine sample passed the digest guard and a separate live Apply check. Three Replay steps across two start dates each matched the next four-hour bar. Targeted checks also covered ranges, capture, tabs, a temporary drawing, study inputs and visibility, the report panel, concurrent one-hour and four-hour reads, layout matching and watchlist reads. The original chart view was restored. The checks did not edit saved scripts, change alerts or watchlists, place trades or run the full desktop suite. Desktop autosave was enabled.

**Strategy limitation.** The built-in MACD strategy returned 19 metrics without symbol or interval metadata. Batch mode rejected that report before changing the chart. Standalone metrics remain available with `series_verified: false`.

## [v1.2.0](https://github.com/CyberChun0329/tradingview-mcp/releases/tag/v1.2.0) · Pine source and chart verification

**English** · [简体中文](CHANGELOG.zh-CN.md#v120)

2026-12-31 · [Commit `c64e8e7`](https://github.com/CyberChun0329/tradingview-mcp/commit/c64e8e74d8ca9cc73834119cda8e4106b485fb5a) · [Compare with v1.1.0](https://github.com/CyberChun0329/tradingview-mcp/compare/v1.1.0...v1.2.0)

The compile tools now report success only when the editor text, fresh compiler diagnostics and the resulting study on the active chart agree.

### Applying a draft

1. `pine_set_source` reads back the entire editor buffer and returns `source_sha256`. Pass it as the optional `expected_source_sha256` to stop before Apply if the text has changed.
2. Call either `pine_compile` or `pine_smart_compile` once. Both use the same checks as the CLI and `scripts/pine_push.js`. Apply never falls back to Save, Publish or a keyboard shortcut.
3. Only `verified` means success. `failed` means new compiler errors appeared. `not_started` means no click occurred. `unknown` means the evidence was inconclusive. Inspect the editor and chart before retrying an unknown result.

The digest covers text only. Keep the same chart active throughout the operation.

### Verification

All 210 offline tests passed. The MCP handshake reported `1.2.0` and 84 tools. Read-only checks on TradingView Desktop 4.0.0 covered connection and chart reads. Pine tests used offline fixtures. The live editor was never asked to apply a script.

## [v1.1.0](https://github.com/CyberChun0329/tradingview-mcp/releases/tag/v1.1.0) · macOS session reuse and offline tests

**English** · [简体中文](CHANGELOG.zh-CN.md#v110)

2026-12-31 · [Commit `6437cef`](https://github.com/CyberChun0329/tradingview-mcp/commit/6437cef1803f0f7e63fd134a520658c48ee07525) · [Compare with the upstream baseline](https://github.com/CyberChun0329/tradingview-mcp/compare/c05b8f5755ed8e64ea242de88ddbf46aa24d56a4...v1.1.0)

On macOS, `tv_launch` and `tv launch` reuse a connected TradingView chart. If Desktop is already open without a debugging port, the default behavior leaves the window open and returns `CDP_RESTART_REQUIRED`.

### Connection and diagnostics

- `kill_existing` defaults to `false`. When a restart is explicitly requested on macOS, the launcher asks Desktop to quit normally and stops if the app stays open.
- `tv_health_check` and `tv status` distinguish endpoint, chart and chart API readiness. Neither queries GitHub for updates.
- The MCP handshake reads the running version from `package.json`.

### Verification

`npm test` runs offline tests only. `npm run test:online` sends samples to the compiler. `npm run test:e2e` uses a live Desktop session and may change the chart and editor.

All 173 offline tests passed. The MCP handshake reported `1.1.0` and 84 tools.
