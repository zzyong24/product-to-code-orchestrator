# <项目名>

> 一句话定位：`<填写本项目解决什么核心问题与核心能力>`

## 1. 仓库地图（人读总索引）

| 板块 | 位置 | 作用 / 给谁看 |
| --- | --- | --- |
| **产品规格与接口契约** | `PRODUCT_SPEC.md` | 需求范围、接口契约、错误码、状态机与验收标准的唯一真源 |
| **任务进度看板** | `BACKLOG.md` | 垂直切片拆解、执行顺序与完成状态 |
| **关键决策台账** | `orchestrator/DECISION_LOG.md` | 架构取舍、重要假设与变更触发条件 |
| **用户文案用语表** | `PRODUCT_VOCABULARY.md` | 面向用户的中文称呼、错误提示与禁用技术词 |
| **设计与过程文档** | `docs/` | 需求澄清记录、架构设计说明、交互式架构图（如 `docs/02-architecture-diagrams.html`）与测试证据 |
| **AI 编排控制面** | `orchestrator/`、`.claude/`、`.codex/`、`AGENTS.md` | 按需上下文规划、门禁脚本与 Hooks（阅读业务代码时可跳过） |

## 2. 常用命令

- **查看按需上下文与检测到的语言规范**：
  ```bash
  node orchestrator/process/context-plan.mjs --root . --json
  ```
- **快速控制面健康检查**：
  ```bash
  node orchestrator/process/reconcile.mjs --profile quick --read-only --concise
  ```
- **更新任务状态（禁止直接手改看板状态列）**：
  ```bash
  node orchestrator/process/taskctl.mjs start T-001
  node orchestrator/process/taskctl.mjs complete T-001 --evidence "<真实测试命令与结果>"
  ```
