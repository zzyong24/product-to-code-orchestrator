---
name: product-to-code-orchestrator
description: 将产品想法、设计稿或已有需求推进为可运行产品。适用于“实现这个想法”“把想法变成代码”“初始化项目”和完整产品开发；单点代码修改无需启动整套流程。
---

# 产品开发编排

围绕用户要得到的实际结果，完成规划、实现和验证。已有授权支持持续工作；规则只补充当前任务需要的边界和证据，不代替用户目标。

## 入口与规模

先确定产品目录和现有代码，不把当前 skill 目录误当成产品。按实际范围自适应分级，严禁小需求走重型仪式或预建空文档：

| 分级 | 适用边界 | 裁剪约束 |
|---|---|---|
| 免启动直改 | 单点修改、局部重构、一次性单文件脚本（无持久契约或多状态 UI） | 直接改代码并做最小验证，不初始化 `orchestrator/` |
| `S`（微型工具/MVP） | 单一核心闭环或验证期产品；存疑默认选 `S` | 仅维护 `PRODUCT_SPEC.md`（内嵌 `compact` 设计）与 `BACKLOG.md`；不建 `docs/features/`、`SYSTEM_ARCHITECTURE.md` 或边界/知识层配置 |
| `M`（多模块产品） | 2+ 独立业务域协同，需模块规格与物理边界 | 按实际模块用 `tools/init-module.sh` 维护 `docs/features/<slug>/`、`docs/INDEX.md` 与 `boundaries.config.json` |
| `L`（跨边界/多仓） | 强模块隔离、高并发演进或 `multi` 拓扑 | 激活 `architecture` 包；`multi` 须配 `--program-id` 并过跨仓完成门 |

规模不由页面数量决定；`--triage` 未传时兼容缺省为 `M`，微型工具/MVP 必传 `S`：

```bash
bash <skill>/tools/init-project.sh <project-dir> --triage <S|M|L> --topology <single|multi> --name <name>
```

`multi` 还需 `--program-id`；已有业务仓或面试 Starter 加 `--local-exclude`，控制面只写 `.git/info/exclude`。已有项目用 `--update`，保护自有配置、记录和 `AGENTS.md`。默认加 `--ci github`；随后向用户说明一次授权，同意后运行 `prctl.mjs bootstrap --authorize` 绑定 GitHub 仓库。

## 事实归属

| 事实 | 主要位置 |
|---|---|
| 产品方向与确认范围 | `PRODUCT_SPEC.md`；模块细节在 `docs/features/` |
| 用户可见用语 | `PRODUCT_VOCABULARY.md` |
| 执行顺序与任务状态 | `BACKLOG.md`（仅经 `taskctl.mjs` 持锁更新） |
| 任务交付与上下文 | 任务 PR（`task/<T-id>`，[PR 交付](rules/pr-delivery-rules.md)） |
| 阶段状态 | `orchestrator/ARTIFACT_MANIFEST.yaml` |
| 重要取舍与授权 | `orchestrator/DECISION_LOG.md` |
| 运行与验证命令 | `PROJECT_CONTEXT.md`（首次 `BUILD` 基线通过后写入） |

同一事实由一处维护，其他文件引用；语义唯一不要求物理文件合并。“继续”时从最上面的依赖就绪任务推进。新增已确认需求写入看板，禁手改状态列绕过收据。

## 按需执行

1. 运行 `node orchestrator/process/context-plan.mjs --root <project-dir> [--task <T-id>] --json`。
2. 按 `read_root` 读取项目固定规则包的 `required_reads`，按产品目录读取 `required_project_reads`，再读当前说明、代码和实际依赖。旧项目使用本机规则会明确提示；未加载某份说明不代表可绕过已启用的程序检查。
3. 按 [阶段路由](prompts/stage-router.md) 进入 `PLAN → CONTRACT → DESIGN → BUILD → SHIP`。首次 `BUILD` 先完成 [项目基线](prompts/project-bootstrap.md)。授权和提问由 [公共流程](workflows/_COMMON.md) 统一处理，实现选型由 [公共规则](rules/global-rules.md) 维护。
4. 单会话交互不建任务包；仅在派发、并行写入或自治执行时编译 `context-compile.mjs <T-id>`，范围、步骤、验证或隔离不明时先补齐交接条件。

新项目默认 `buildout`，不运行正式审核，持续实现、验证、集成和验收；稳定后经用户决定，用 `delivery-phase.mjs promote` 单向进入 `maintenance`，再对稳定行为的变化启用适用审核。

## 子命令

skill 名后跟子命令时只执行该步（含其检查），报告产物与下一步后停；不带时按“继续”推进。

- `init`：初始化或 `--update`，跑通基线
- `plan`：先列 5–7 个按影响排序的待澄清问题与默认假设，再写总纲与看板
- `spec-review`：点名时审总纲
- `contract` / `design`：契约；架构图与切片
- `build [T-id]`：开 PR→RED→GREEN→整理→[片内 review](prompts/slice-review.md)→重构→集成验证→合并
- `review` / `refactor [T-id]`：只审不改；按发现做行为不变重构
- `test [T-id|all]` / `ship` / `status`：回归；交付验收；当前阶段与下一任务

## 交付底线与验收门禁

- **可运行度**：真实交互对应真实操作和数据所有者；`PROJECT_CONTEXT.md` 的安装、运行、测试、构建命令须真实执行且退出码 `0`，UI 任务凭真实旅程报告经 `taskctl.mjs complete --evidence` 生成 `PASS:<12hex>`。模拟数据、局部测试、`reconcile --profile quick --read-only` 和模型自报通过不能冒充完整验收。
- **依赖清晰度**：实现前按 [公共规则](rules/global-rules.md) 最小实现阶梯选型（已有→标准库→原生→已装依赖→最小新增）。操作系统集成需核对命令/API、无 shell 参数路径、`platform_execution_matrix` 完成语义和用户文案。
- **PR 交付**：每个任务一个 PR，开工先读相关 PR；描述、片内 review 与 CI 由 `taskctl` 核对后 squash 合并；直推基线、force push、部署逐次确认。并行写入按 [隔离规则](rules/parallel-collab-rules.md) 经 PR 整合。
- **可维护性**：用户文案服从产品词表，保留内部 ID 与数据语义，不向用户泄漏实现术语。模型判断含义和取舍，程序核对机械事实；未知按未知报告，不编造证据或空表。通用规则只保留可复用边界，不携带项目、供应商或历史事故常量。根目录只留全局入口，由 `backlog-health.mjs`（15KB/30KB）与启用的 `docs-health.mjs` 核验。

## 条件材料与故障恢复

- **状态写锁恢复**：`orchestrator/.state-write.lock` 占用时核对其 `owner.json` 的 `pid` 与 `stale-owner`；确认无活跃写进程才移除锁目录，禁自动抢锁或手改 `BACKLOG.md`。
- **中断与更新恢复**：`init-project.sh` 遇半初始化或本地引擎改动以退出码 `3` 停机；先跑 `project-doctor.mjs --root <project-dir>` 只读诊断，审核 `.engine-update-candidates/<ver>/migration-manifest.json` 后用 `--update --adopt-engine` 恢复。
- **重复阻塞熔断**：重复且机制不明的阻塞按 [研究门](gates/04-research-first-gate.md) 仅将受影响任务置为 `⏸️` 收敛问题；独立任务可继续。

界面、架构、知识层、研究、自治和跨项目控制由规划器及结构化配置激活。迁移、不可逆操作和发布按实际影响验证。追溯、范围、威胁、审核等记录只有对应条件成立才创建，缺少休眠材料不是缺陷。

完整验证用项目真实命令和适用的 full 检查；快速审计不代表 lessons 或真实旅程通过，预算与副作用见 [过程层说明](process/README.md)。外部工具或技能参考 [外部能力选用](prompts/external-skill-dispatch.md)，先核对宿主实际能力。

维护本 skill 或脚手架异常时运行 `bash tools/selfcheck.sh`；普通产品任务不跑 skill 源码测试。
