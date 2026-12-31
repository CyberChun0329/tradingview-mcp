# Contributing

**English** · [简体中文](CONTRIBUTING.zh-CN.md) · [README](README.md)

This guide covers changes to the locally running MCP bridge, its CLI and documentation.

## Scope

This tool is a **local bridge** between Claude Code and the TradingView Desktop app running on your machine. All contributions must stay within this scope.

### What's in scope

- Improving reliability of existing tools (better selectors, error handling, timeouts)
- Adding CLI commands that mirror existing MCP tool capabilities
- Bug fixes and test coverage
- Documentation improvements
- Pine Script development workflow enhancements
- UI automation for the locally running Desktop app

### What's out of scope

Contributions **must not** add features that:

- **Connect directly to TradingView's servers** — all data access must go through the locally running Desktop app via CDP
- **Bypass authentication or subscription restrictions** — this tool requires a valid TradingView account and subscription
- **Scrape, cache, or redistribute market data** — no data storage, no databases, no export-to-CSV of price data
- **Enable automated trading or order execution** — this is a chart reading/development tool, not a trading bot framework
- **Reverse-engineer or redistribute TradingView's proprietary code** — no bundled TradingView source, no charting library code
- **Access other users' data** — private scripts, watchlists, or account information of others

Also out of scope — please keep these in your own fork or repo:

- **Personal trading configurations** — `rules.json` is gitignored for this reason; watchlist/scanner configs, layouts, and personal `.mcp.json` files belong on your machine, not in the repo
- **Pine Script strategies/indicators** — unless a minimal fixture needed by a test
- **Trading bots, signal dashboards, or strategy layers built on top of the bridge** — the bridge stays unopinionated about how you trade; open a Discussion if you want yours linked from the README

If you're unsure whether a feature fits, open an issue to discuss before submitting a PR.

## Development

```sh
npm ci --ignore-scripts
npm run lint
npm test
```

`npm test` runs offline. See the [setup guide](SETUP_GUIDE.md) for separate online and live Desktop checks. Only run live tests with permission in a disposable session.

### Documentation and release notes

Keep the default documentation and release titles in English. Link each user-facing Markdown file to its Simplified Chinese counterpart (`*.zh-CN.md`) and back. Update both changelogs together. For GitHub Releases, put English first, followed by a complete Simplified Chinese section. Keep version numbers, commands, verification limits and comparison links consistent.

Some core functions accept an optional `_deps` parameter for testing. See `src/core/replay.js` and `src/core/health.js` for examples.

## Pull Requests

- Keep changes focused — one feature or fix per PR; bundled PRs (fix + config + docs) usually get closed in favor of the smallest equivalent
- **Search open PRs before writing code** — popular bugs here have attracted 20+ duplicate fixes; if an open PR already covers it, comment there instead
- Add tests for new functionality where possible
- Ensure `npm run lint` and `npm run test:unit` pass
- For changes involving Desktop, describe the actual checks you ran and any behavior left untested. Keep documentation-only checks separate from live testing.

## Bug Reports

Include the OS, Desktop version, installation type, steps to reproduce, relevant tool output and `tv_health_check` results. Remove credentials, private scripts and account details before sharing.
