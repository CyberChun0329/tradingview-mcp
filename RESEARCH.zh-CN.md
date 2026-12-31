# 研究说明

[English](RESEARCH.md) · **简体中文** · [项目说明](README.zh-CN.md)

以下观察来自原项目的使用经验。项目尚未进行受控基准测试，这些数字无法保证某个版本的实际表现。

## 研究动机

本项目探讨大语言模型如何借助 MCP 操作持续变化的金融桌面界面，辅助使用者判断。TradingView 图表同时包含实时数据、指标、绘图和编辑器状态。要在这些状态之间保持一致，需要理解上下文容量、响应延迟和人工确认各自带来的约束。

## 七个开放问题

1. **上下文容量。** 一份 Pine 脚本可能超过 200 KB，500 根 K 线的 OHLCV 数据约为 40 KB。应先读哪些内容？项目尝试用 `summary: true`、`study_filter` 和图形去重控制返回量，按需读取细节。
2. **时间一致性。** 报价与指标不断变化。工具返回时仍有效的数值，在模型完成回答时可能已经过期。任务可接受多大的延迟？
3. **工具粒度。** 84 个独立工具可分别读取报价、K 线、指标、线条、标签、表格和区域。更少的工具是否值得用更大的响应来交换？工具说明和 `CLAUDE.md` 能在多大程度上降低选错工具的概率？
4. **错误与不确定性。** 模型可能误读标签、使用过期数据或误解指标。如何让使用者知道原始观测是什么、哪些解释尚未证实？
5. **人工确认。** 更换品种、添加指标和绘图都会实际改变界面。回放交易只做模拟。哪些动作应交由使用者确认，哪些可以在任务授权内直接执行？
6. **多品种分析。** 用 `pane_set_layout` 和 `tv stream all` 同时观察多个窗格时，如何判断跨品种的背离、相关性或相对强弱？
7. **Pine Script 开发。** 序列类型、历史引用和重绘会增加调试难度。模型能否根据 `pine_set_source`、`pine_smart_compile`、`pine_get_errors` 返回的证据完成迭代？

## 原项目的观察

- **上下文开销。** 原项目记录的一次完整图表分析可能超过 80 KB。启用紧凑输出和指标筛选后，同类任务约需 5–10 KB。
- **工具选择。** 在工具命名明确并提供选择指引的示例中，Claude 能从 84 个工具里选出需要的工具。尚无不同模型的系统对照。
- **Pine 调试。** 原项目认为，读取编译错误并据此修改脚本是最有帮助的用法之一。
- **流式监控。** 如果数据更新快于模型响应，推理可能基于过期状态。可以把变化直接显示给人查看，减少逐条交给模型处理的需要。

## 局限

内部接口没有公开稳定性保证，Desktop 更新可能使工具失效。模型、上下文长度和并行更新都会影响结果。项目没有正式评估框架，不适合生产环境的自动交易。

## 相关工作

- Anthropic（2024），*Model Context Protocol*，模型与工具通信协议。
- Yao 等（2022），*ReAct: Synergizing Reasoning and Acting in Language Models*，推理与操作的结合。
- Zhang 等（2024），*FinAgent: A Multimodal Foundation Agent for Financial Trading*，金融场景中的多模态智能体。
- Schick 等（2023），*Toolformer: Language Models Can Teach Themselves to Use Tools*，语言模型学习使用工具。
- Yang 等（2023），*FinGPT: Open-Source Financial Large Language Models*，金融领域的开源语言模型。
- Pelster 与 Val（2024），*Can Large Language Models Provide Useful Advice on How to Invest?*，语言模型的金融推理能力。
