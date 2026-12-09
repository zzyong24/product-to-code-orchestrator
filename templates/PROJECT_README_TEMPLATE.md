# <项目名>

> 一句话定位：`<谁、在什么场景、拿到什么结果>`

## 怎么跑

前置：`<运行时与版本，例如 JDK 21 + Maven 3.9>`

```bash
<构建并跑全部测试的命令>
<启动服务的命令>
```

## 接口示例

启动后可直接复制执行。每条对应一条验收，至少包含一条错误路径。

```bash
# <FR-001 正常路径：做什么>
curl -s -X POST http://127.0.0.1:<port>/<path> -H 'Content-Type: application/json' -d '<body>'

# <FR-001 错误路径：预期状态码与错误码>
curl -s -i <...>
```

## 代码地图

从需求找到代码，从代码找回需求。每片完成时同步更新。

| 目录或文件 | 职责 | 对应需求 |
| --- | --- | --- |
| `<path>` | `<一句话职责>` | `<FR-xxx / T-xxx>` |

## 仓库地图（人读总索引）

| 板块 | 位置 | 作用 / 给谁看 |
| --- | --- | --- |
| **产品规格与接口契约** | `PRODUCT_SPEC.md` | 需求范围、接口契约、错误码、状态机与验收标准的唯一真源 |
| **任务进度看板** | `BACKLOG.md` | 垂直切片拆解、执行顺序与完成状态 |
| **关键决策台账** | `orchestrator/DECISION_LOG.md` | 架构取舍、重要假设与变更触发条件 |
| **用户文案用语表** | `PRODUCT_VOCABULARY.md` | 面向用户的中文称呼、错误提示与禁用技术词 |
| **设计与过程文档** | `docs/` | 需求澄清记录、架构设计说明、架构图与测试证据 |
| **AI 编排控制面** | `orchestrator/`、`.claude/`、`.codex/`、`AGENTS.md` | 按需上下文规划、检查脚本与 Hooks（阅读业务代码时可跳过） |

## 验证

| 范围 | 命令 |
| --- | --- |
| 聚焦 | `<单片或单模块测试命令>` |
| 全量回归 | `<全量测试命令>` |

## 控制面常用命令

- 查看按需上下文与检测到的语言规范：
  ```bash
  node orchestrator/process/context-plan.mjs --root . --json
  ```
- 快速控制面健康检查：
  ```bash
  node orchestrator/process/reconcile.mjs --profile quick --read-only --concise
  ```
- 更新任务状态（不直接手改看板状态列）：
  ```bash
  node orchestrator/process/taskctl.mjs start T-001
  node orchestrator/process/taskctl.mjs complete T-001 --evidence "<真实测试命令与结果>"
  ```
