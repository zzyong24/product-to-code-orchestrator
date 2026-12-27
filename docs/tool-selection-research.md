# 为什么把审查开放为工具

2026-12-27 复核。这里记录设计取舍，日常任务无需加载本页。论文多为预印本，开发者发言用于提出假设，能否保留改动看本地验证。

| 证据 | 影响本版的决定 | 适用边界 |
|---|---|---|
| Boris Cherny 12 月 23 日谈[给目标](https://x.com/bcherny/status/2135821793848156191)、[可用工具](https://x.com/bcherny/status/2135821795576156378)和[端到端验证](https://x.com/bcherny/status/2135821789733499201) | Agent 决定取证顺序，验收还要核对真实行为 | 个人使用经验，不能推导项目成功率 |
| Lance Martin 12 月 21 日谈[审计提示词与执行环境](https://x.com/RLanceMartin/status/2135099712646906214) | 精简入口，规则和接口按需发现 | 逐项检查哪些约束已由程序保证，保留权限限制 |
| Anthropic 12 月 8 日的[执行环境实验](https://claude.dev/blog/unhobbling-agent-harnesses/) | 同范围和版本的证据可以复用，变化后再补查 | 重复查询增加约 23% 成本的结果来自客服模拟，不能直接套用到编程 |
| [Specialize by Subtraction](https://arxiv.org/abs/2612.08852)（12 月 5 日）和 [HarnessTax](https://arxiv.org/abs/2612.05657)（12 月 3 日） | 规划器只返回适用名称。命令定义用 describe 查。3.34.0 提供 15 项能力，可按意图只暴露 3 到 5 项 | 前者跨任务迁移的成本区间包含上升可能。后者表明模型和宿主需分开比较。保留完整目录和原生 Git 路径 |
| [Proceeding After Seeing](https://arxiv.org/abs/2612.01056)（12 月 1 日） | 对需求中的事实假设先查代码，加入“据说只改了文档”的反例 | 尊重用户指定的目标，单独核对可证伪的事实 |
| [Information Needs in Code Review](https://arxiv.org/abs/2611.40622)（11 月 30 日）和 [CIVER](https://arxiv.org/abs/2610.36010)（10 月 26 日） | 审查给出行号、触发条件、影响和可复核的证据。修复后只重查受影响的判断 | 行号只帮助定位，仍需调用方核实语义。未复现论文的训练方案 |
| [Skill Roulette](https://arxiv.org/abs/2611.23266) 的注册研究方案 | 将“工具有没有被调用”和“任务有没有做对”分开记录 | 该文为预注册方案，不能用作效果已证实的依据 |

## 参考实现

- [Codex 工具发现实现](https://github.com/openai/codex/blob/main/codex-rs/core/src/tools/handlers/tool_search_spec.rs)与 [Claude 按需上下文](https://claude.dev/blog/the-new-rules-of-context-engineering-for-claude-5-generation-models/)提供了按需获取定义的思路。保留已有命令入口，用同一份目录生成候选集、CLI 和 MCP 定义。
- [MCP 工具规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)和[传输规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)定义发现、调用、错误与 stdio 边界。只提供本地、显式指定项目的 stdio 入口。
- [Superpowers 7.1.0](https://github.com/obra/superpowers/releases/tag/v7.1.0) 仍在维护。参考其小改动短路径、减少重复提问与保护工作树的方向。每次是否建立独立上下文由任务风险和现有授权决定。

## 怎样检验

用同一批合成输入分别运行旧版和新版，区分任务正确性、可核验的工具使用和多余动作。将独立用例留到最后验收。3.33.0 查过期审查，3.34.0 查接口兼容性，另用底层测试覆盖协议、路径、报告和迁移。小样本只能支持这些具体场景。没有计费对照、线上 PR 或全产品回归证据时，不宣称节省成本或提高整体成功率。
