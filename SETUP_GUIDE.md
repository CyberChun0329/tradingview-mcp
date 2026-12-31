# Setup guide

**English** · [简体中文](SETUP_GUIDE.zh-CN.md) · [README](README.md) · [Changelog](CHANGELOG.md)

You need Node.js 18 or later, npm, Git and a local installation of TradingView Desktop. The MCP server can list tools while Desktop is closed. Reading a chart requires a working local connection.

## 1. Install from the maintained repository

```sh
git clone https://github.com/CyberChun0329/tradingview-mcp.git
cd tradingview-mcp
npm ci --ignore-scripts
```

Use a directory you control. For a reproducible release, check out its tag before running `npm ci`. For example, use `git switch --detach v1.2.0` in a new clone. Keep any working installation separate.

## 2. Register the local server

Set the command to `node` and pass the absolute path to `src/server.js` as its only argument. For a Claude Code project, merge the following entry into `.mcp.json`. Keep any other servers already configured.

```json
{
  "mcpServers": {
    "tradingview": {
      "command": "node",
      "args": ["/absolute/path/to/tradingview-mcp/src/server.js"]
    }
  }
}
```

Replace the example path. On Windows, use forward slashes or escape each backslash in JSON. Reload the MCP connection in your client. If the server is missing, verify the paths to Node and the script first.

## 3. Connect to Desktop

Run the following from the repository root. If the first check succeeds, skip the launch step.

```sh
node src/cli/index.js status
node src/cli/index.js launch
node src/cli/index.js status
```

The equivalent MCP calls are `tv_health_check` and `tv_launch`. Keep the debugging endpoint on `127.0.0.1`. The default port is `9222`. For a different local port, set `TV_CDP_PORT` consistently in the shell and MCP client.

- **macOS** reuses a ready session. If Desktop is open without debugging, wait until it is safe to quit normally, then run the launcher. A restart requires explicit permission. If Desktop prompts about unsaved work, resolve the prompt yourself.
- **Windows** supports traditional and MSIX installs. For MSIX, the launcher may copy the app to `%LOCALAPPDATA%\tradingview-mcp` when the original cannot launch. Look for `msix_local_copy: true`. Leave WindowsApps permissions alone.
- **Linux** can also start an installed executable with `tradingview --remote-debugging-port=9222` if available on the path.

The standalone Windows and Linux launch scripts can terminate an existing process. Use the CLI above for a session you want to keep.

## 4. Verify the connection

Open a chart. A successful `tv_health_check` returns `success`, `cdp_connected` and `api_available` as `true` with a chart symbol and resolution. Tool discovery alone only checks the server. It cannot verify the live chart, Pine editor or Replay.

| Result | Next step |
|---|---|
| `CDP_REFUSED` or `CDP_RESTART_REQUIRED` | Check the port. On Mac, quit normally when ready if a restart is required. |
| `CDP_NO_CHART` or `CDP_CHART_NOT_READY` | Open a chart or wait for it to load, then run the check again. |
| `CDP_TIMEOUT`, `CDP_TARGET_LIST` or `CDP_ATTACH` | Check the endpoint and the chart tab. Avoid terminating unrelated processes. |
| `tv` command missing | Use `node src/cli/index.js` or run `npm link` in the repository to add the optional global command. |

## 5. Choose the test scope

`npm test` runs offline. `npm run lint` checks source files. `npm run test:online` sends sample scripts to TradingView. `npm run test:e2e` operates on a live Desktop and can change the editor or chart. `npm run test:all` includes both online and desktop checks. Use a disposable session and obtain permission before any live changes.

See the [tool reference](README.md#tool-reference), [security policy](SECURITY.md) and [contribution guide](CONTRIBUTING.md).
