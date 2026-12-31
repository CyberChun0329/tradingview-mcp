# Changelog

**English** · [简体中文](CHANGELOG.zh-CN.md) · [README](README.md)

This log covers releases maintained by [CyberChun0329](https://github.com/CyberChun0329/tradingview-mcp). The original `tradesdontlie/tradingview-mcp` history is preserved through [`c05b8f5`](https://github.com/CyberChun0329/tradingview-mcp/commit/c05b8f5755ed8e64ea242de88ddbf46aa24d56a4). Dates use UTC. Test counts refer to the checks recorded for each release.

## [v1.2.0](https://github.com/CyberChun0329/tradingview-mcp/releases/tag/v1.2.0) · Pine source and chart verification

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

2026-12-31 · [Commit `6437cef`](https://github.com/CyberChun0329/tradingview-mcp/commit/6437cef1803f0f7e63fd134a520658c48ee07525) · [Compare with the upstream baseline](https://github.com/CyberChun0329/tradingview-mcp/compare/c05b8f5755ed8e64ea242de88ddbf46aa24d56a4...v1.1.0)

On macOS, `tv_launch` and `tv launch` reuse a connected TradingView chart. If Desktop is already open without a debugging port, the default behavior leaves the window open and returns `CDP_RESTART_REQUIRED`.

### Connection and diagnostics

- `kill_existing` defaults to `false`. When a restart is explicitly requested on macOS, the launcher asks Desktop to quit normally and stops if the app stays open.
- `tv_health_check` and `tv status` distinguish endpoint, chart and chart API readiness. Neither queries GitHub for updates.
- The MCP handshake reads the running version from `package.json`.

### Verification

`npm test` runs offline tests only. `npm run test:online` sends samples to the compiler. `npm run test:e2e` uses a live Desktop session and may change the chart and editor.

All 173 offline tests passed. The MCP handshake reported `1.1.0` and 84 tools.
