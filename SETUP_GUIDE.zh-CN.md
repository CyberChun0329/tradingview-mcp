# 安装指南

[English](SETUP_GUIDE.md) · **简体中文** · [项目说明](README.zh-CN.md) · [版本记录](CHANGELOG.zh-CN.md)

准备好 Node.js 18 或更新版本、npm、Git 和本机的 TradingView Desktop。桌面应用关闭时也能列出 MCP 工具，读取图表则需要连上桌面应用。

## 1. 从维护仓库安装

```sh
git clone https://github.com/CyberChun0329/tradingview-mcp.git
cd tradingview-mcp
npm ci --ignore-scripts
```

请在自己管理的目录内安装，与正在使用的版本分开。如果要复现某个发布版本，可以在新克隆的仓库里先执行 `git switch --detach v1.2.0` 切到对应标签，再执行 `npm ci --ignore-scripts`。

## 2. 注册本地服务

启动命令为 `node`，唯一参数是 `src/server.js` 的绝对路径。使用 Claude Code 时，可将下面的条目合并到项目的 `.mcp.json` 中，保留已有服务。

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

把示例路径替换为实际路径。Windows 的 JSON 路径可以使用正斜杠，也可以对反斜杠进行转义。在客户端重新加载 MCP 连接。若服务没有出现，先核对 Node 和脚本的路径。

## 3. 连接桌面应用

在仓库根目录先检查连接。若第一条命令成功，跳过启动步骤。

```sh
node src/cli/index.js status
node src/cli/index.js launch
node src/cli/index.js status
```

对应的 MCP 工具为 `tv_health_check` 和 `tv_launch`。调试端口只应在本机 `127.0.0.1` 上开放，默认端口为 `9222`。如需换端口，请在终端和 MCP 客户端中为 `TV_CDP_PORT` 设置相同的值。

- **macOS** 会复用已就绪的连接。如果应用已打开但没有启用调试，请等到可以安全退出时正常退出，再运行启动命令。重启需事先得到明确许可。有未保存工作提示时，请自行处理。
- **Windows** 支持传统安装和 MSIX 安装。如果 MSIX 原程序无法启动，启动器可能将应用复制到 `%LOCALAPPDATA%\tradingview-mcp`。结果中的 `msix_local_copy: true` 表示使用了副本。请保留 WindowsApps 现有权限。
- **Linux** 如果能在命令行找到可执行文件，也可以运行 `tradingview --remote-debugging-port=9222`。

仓库中的 Windows 和 Linux 独立启动脚本可能终止正在运行的进程。要保留已有窗口，请优先使用上面的 CLI 命令。

## 4. 验证连接

打开一张图表。连接成功时，`tv_health_check` 返回的 `success`、`cdp_connected` 和 `api_available` 均为 `true`，同时包含品种和周期。列出工具只能证明服务能响应，无法据此判断图表、Pine 编辑器或回放是否可用。

| 返回结果 | 处理方法 |
|---|---|
| `CDP_REFUSED` 或 `CDP_RESTART_REQUIRED` | 核对端口。Mac 上如果需要重启，请等到可以正常退出时再操作。 |
| `CDP_NO_CHART` 或 `CDP_CHART_NOT_READY` | 打开图表或等待加载完成，再检查一次。 |
| `CDP_TIMEOUT`、`CDP_TARGET_LIST` 或 `CDP_ATTACH` | 检查调试地址和图表标签页，避免终止无关进程。 |
| 找不到 `tv` 命令 | 直接使用 `node src/cli/index.js`，或在仓库内执行 `npm link` 添加全局命令。 |

## 5. 选择测试范围

`npm test` 只跑离线测试，`npm run lint` 检查源文件。`npm run test:online` 会将样例脚本发送到 TradingView。`npm run test:e2e` 会操作真实桌面，可能改变编辑器或图表。`npm run test:all` 包含以上两类联网和实机检查。实机改动前请取得许可，并使用可丢弃的测试会话。

继续阅读[项目说明](README.zh-CN.md)、[安全说明](SECURITY.zh-CN.md)和[贡献指南](CONTRIBUTING.zh-CN.md)。
