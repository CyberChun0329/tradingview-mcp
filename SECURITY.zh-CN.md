# 安全说明

[English](SECURITY.md) · **简体中文** · [项目说明](README.zh-CN.md)

## 如何报告问题

请私下联系本项目维护者，提交前移除凭据、私有脚本和账户信息。请勿通过公开 Issue 报告安全漏洞。

## 涉及本项目的问题

本项目通过本机 `localhost:9222` 的 Chrome DevTools Protocol 连接 TradingView Desktop。以下问题属于本项目的处理范围。

- 工具输入可能引起非预期的代码执行。
- 工具输出意外暴露数据。
- 凭据或会话令牌泄露。
- 本地 MCP 服务或 CLI 中的安全问题。

## 其他组件

TradingView 自身的问题请联系 TradingView。Chrome DevTools Protocol 的问题请联系 Google 或 Chromium 项目。Claude Code 或 MCP SDK 的问题请向对应维护方报告。

## 使用建议

- 只在本机回环地址使用 `--remote-debugging-port=9222`，不要对局域网或互联网开放调试端口。
- 将 `tv stream` 的输出转发给外部服务前，先检查输出内容。
- 及时更新 TradingView Desktop 和 Node.js。
