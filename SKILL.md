---
name: product-to-code-orchestrator
description: 将产品想法、设计稿或已有需求推进为可运行产品。适用于“实现这个想法”“把想法变成代码”“初始化项目”、完整产品开发和点名的单步代码审查。单点修改可直接做。
---

# 产品开发编排

以用户确认的结果和验收条件为准。延续已有授权，先核对实际代码，只问影响结果的关键歧义。

## 入口与规模

先定位产品目录，避免把 Skill 当成项目。按实际范围选择最小入口。

| 入口 | 用途 | 必要材料 |
|---|---|---|
| 直改 | 单点修改、局部重构、无持久契约或多状态 UI 的一次性脚本 | 直接改并做最小验证，免初始化 |
| `S` | 单闭环、微型工具或 MVP，存疑用 S | `PRODUCT_SPEC.md` 内嵌 compact 设计和 `BACKLOG.md`，不建模块、架构和知识层空表 |
| `M` | 多个独立业务域协同 | 按实际模块用 `tools/init-module.sh` 维护 `docs/features/`、`docs/INDEX.md` 和 `boundaries.config.json` |
| `L` | 强隔离、高并发或多仓 | 激活 architecture，multi 要求 `--program-id` 与跨仓完成门 |

新项目显式选择分级（省略默认为 M）。

```bash
bash <skill>/tools/init-project.sh <project-dir> --triage <S|M|L> --topology <single|multi> --name <name> --ci github
```

已有业务仓或 Starter 加 `--local-exclude`，控制面只写本地排除项。更新用 `--update`，保留自有配置、记录和 AGENTS.md。经授权用 `prctl.mjs bootstrap --authorize` 绑定 GitHub。

## 事实归属

方向和范围归产品总纲，模块细节归 `docs/features/`，用户用语归 `PRODUCT_VOCABULARY.md`。进度归 `BACKLOG.md`，只用 `taskctl.mjs` 持锁更新。交付依据归[任务 PR](rules/pr-delivery-rules.md)。阶段与重要决定分别归 `orchestrator/ARTIFACT_MANIFEST.yaml` 和 `orchestrator/DECISION_LOG.md`。首次 BUILD 基线通过后把运行与验证命令写入 `PROJECT_CONTEXT.md`。其余位置只引用，保持语义唯一。

## 按需执行

- 单步任务只取所需证据，免初始化。单独审代码读[片内 review](prompts/slice-review.md)，不改代码、不发评论、不合并。普通项目可用 `node <skill>/process/product-tools.mjs call review_code '{}' --root <project-dir>`。审已提交改动传 `base` 为片起点 SHA。
- 产品任务运行 `node orchestrator/process/context-plan.mjs --root <project-dir> [--task <T-id>] [--intent bug|test|refactor|ui|security|pr] --json`。按 `read_root` 加载 `required_reads`，按产品根加载 `required_project_reads` 和实际依赖。未加载的说明不豁免程序检查。
- [阶段路由](prompts/stage-router.md)确定当前目标。“继续”取最上面的依赖就绪任务。首次 BUILD 先过[项目基线](prompts/project-bootstrap.md)。授权和提问遵循[公共流程](workflows/_COMMON.md)。
- 按 `evidence` 从 `available_tools` 任选或跳过。15 个[工具](docs/product-tools.md)共用 CLI 和可选 MCP。在项目根用 `node orchestrator/process/product-tools.mjs list [--stage build --intent bug]`，`describe NAME` 看参数，`call NAME 'JSON'` 调用。无项目引擎用上面的 Skill 路径。
- 需求缺口 `review_spec`，关键歧义 `clarify_requirements`，依赖 `review_architecture`，接口变化 `check_contract`。范围 `inspect_impact`，故障与差异交叉 `investigate_bug`，仅日志 `diagnose_failure`。审代码 `review_code`，审权限与依赖 `review_security`，有旅程报告才用 `review_ui`。行为对照 `verify_behavior`，PR 快照 `review_pr`，交付缺口 `check_readiness`。
- `refactor_code` 默认预览，`run_tests` 无参只列可用套件。仅经授权和宿主预设策略可应用修改或执行测试，禁止自行扩大策略。`required_checks` 和 `constraints` 仍生效。
- 同范围、同版本的有效证据可复用。代码变更、失败或新风险才重查受影响项。默认当前会话自查，独立且获准的工作才并行。交互式单会话不建包，仅派发、并行或自治时用 `context-compile.mjs <T-id>` 并核对隔离。
- 新项目 `buildout` 不运行正式审核，持续实现、验证、集成与验收。稳定后由用户决定用 `delivery-phase.mjs promote` 单向进入 `maintenance`。

## 子命令

点名单步时只执行该步及必要检查，报告产物与未决项后停。其余按“继续”推进。

- `init` 初始化或更新并跑基线。`plan` 明确关键假设、总纲和看板。`spec-review` 按要求审总纲。
- `contract` 定契约。`design` 定架构与切片。`build [T-id]` 完成任务 PR、实现、片内审查与验证。
- `review [T-id]` 只审不改。`refactor [T-id]` 只做行为不变重构。`test [T-id|all]` 跑回归。
- `ship` 交付验收。`status` 报告阶段与下一任务。

## 交付底线

- 真实交互要有实际操作和数据所有者。安装、运行、测试、构建须实际成功。UI 以真实旅程报告经 `taskctl.mjs complete --evidence` 生成 `PASS:<12hex>`。模拟、局部测试、`reconcile --profile quick --read-only`、工具返回或自报均不足以完成验收。
- 按[公共规则](rules/global-rules.md)优先复用已有能力和标准库。操作系统集成需核对命令/API、无 shell 参数路径、`platform_execution_matrix` 完成语义和用户文案。
- 每个看板任务一个 PR，开工读相关 PR，每片核对最终改动与真实行为。`taskctl` 核对描述、review 与 CI 后再合并。直推基线、force push、部署逐次确认。[并行隔离](rules/parallel-collab-rules.md)始终有效。
- 模型判断取舍，程序核对机械事实。用户文案服从产品词表，保留数据语义。通用规则只保留可复用边界，不携带项目、供应商或历史事故常量。根目录只留全局入口，由 `backlog-health.mjs` 和启用的 `docs-health.mjs` 核验。

## 条件材料与恢复

- 写锁冲突核对 `orchestrator/.state-write.lock/owner.json` 的 pid 与 stale-owner，确认无活跃写进程才移除，禁抢锁或手改看板。
- 初始化退出码 3 先用 `project-doctor.mjs --root <project-dir>` 诊断，审核 `.engine-update-candidates/<ver>/migration-manifest.json` 后用 `--update --adopt-engine` 恢复。
- 同一阻塞无新证据最多复查 2 次，仍不明按[研究门](gates/04-research-first-gate.md)只暂停受影响任务。按需激活界面、架构、追溯与审核材料。完整交付用真实命令和适用的 full 检查，见[过程层](process/README.md)与[外部能力](prompts/external-skill-dispatch.md)。
- 仅维护本 Skill 时运行 `bash tools/selfcheck.sh`，按 `evals/cases.json` 用 `scripts/check-choice.mjs` 核对选择行为。
