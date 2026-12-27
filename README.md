<p align="center">
  <img src="assets/readme/hero.png" width="100%" alt="月明宇航员将产品想法整理为契约、代码与验收的概念插画">
</p>

<h1 align="center">月明·产品开发编排</h1>

<p align="center">把产品想法推进为可运行、可验证的代码，只加载当前任务需要的规则。</p>

<p align="center">
  <a href="https://zzyong24.github.io/product-to-code-orchestrator/">交互架构图</a> ·
  <a href="SKILL.md">Skill 使用说明</a> ·
  <a href="docs/product-tools.md">工具手册</a> ·
  <a href="docs/user-guide.zh-CN.md">实操教程</a> ·
  <a href="docs/skill-file-map.zh-CN.md">文件地图</a> ·
  <a href="evals/evals.json">评估用例</a>
</p>

---

这是一个供编码 Agent 使用的渐进式产品开发 Skill。它把产品范围、接口与数据合同、设计、实现和验收串起来，并用项目内的脚本检查可机械判断的状态和证据。技术名称保留为 `product-to-code-orchestrator`，与既有 Skill 调用、安装目录及仓库名称一致。

适合从自然语言需求启动小型产品，或在已有项目中持续实现已确认的范围。单点代码修改通常不需要启动完整流程。顶部插画表达工作方式，不是软件截图或验收证据。

## 按证据选工具

3.34.0 提供 **15 个工具**。Agent 按阶段或任务意图获得 3 到 5 个候选，已有可靠证据时可以跳过调用。例如排查失败时，有日志和代码改动就直接用 `investigate_bug`，只想读懂日志则用 `diagnose_failure`。原有验收要求仍然有效。

| 当前任务 | 可选工具 |
|---|---|
| 澄清需求、核对验收项 | `clarify_requirements`、`review_spec` |
| 检查架构与接口兼容性 | `review_architecture`、`check_contract` |
| 确认影响范围、定位问题、重构 | `inspect_impact`、`investigate_bug`、`refactor_code` |
| 审查代码、界面报告和敏感改动路径 | `review_code`、`review_ui`、`review_security` |
| 执行测试、诊断日志、对照行为 | `run_tests`、`diagnose_failure`、`verify_behavior` |
| 复核交付证据与 PR 快照 | `check_readiness`、`review_pr` |

**多个 Bot 可共用一份安装。** 能访问 Skill 和项目、可运行 Node.js 的 Bot 可以直接调用 CLI，无需全局注册 MCP，也无需其他 Bot 转发。希望工具出现在原生列表时，可单独为相应宿主配置 [stdio MCP](docs/product-tools.md#可选的原生工具接口)。

其中 13 个工具只读。`run_tests` 默认只列出获准的套件，`refactor_code` 默认只预览。执行测试和写入文件都要有明确授权及宿主策略。详见[调用示例与权限范围](docs/product-tools.md)和[设计依据](docs/tool-selection-research.md)。

## 能做什么

- **按需读取**：根据阶段、任务和配置返回需要阅读的资料路径，避免每次注入整套规则。
- **语言规范按需**：按项目里的 `pom.xml`/`build.gradle`/`*.java`、`go.mod`、`package.json`/`tsconfig.json`、`pyproject.toml`/`requirements.txt`/`*.py`、`Cargo.toml` 自动注入 `rules/lang/` 下对应规范，未检测到的语言不加载。
- **单步子命令**：`plan`、`build T-001`、`review T-001` 等只执行一步并停下，便于逐步检查；不带子命令时按“继续”推进。
- **PR 强制交付**：每个看板任务经一个 `task/<T-id>` 分支和一个 GitHub PR 交付。PR 描述固定六段（目标与验收、改动要点、取舍、验证、片内 review、遗留），是跨会话、跨代理传递上下文的载体；开工先读相关 PR。`taskctl complete` 由程序核对描述、review 结论和 CI 全绿后 squash 合并，未接线的项目不能开工或完成任务。
- **每片可审**：按需要提前审查，提交前覆盖最终改动与真实行为，默认自查，按发现做行为不变重构，PR 的提交列表分开显示 `feat` 与 `refactor`；注释写给人和代理，README 维护代码地图。
- **轻量起步**：新项目以 `buildout` 推进实现和验收；稳定后由用户决定进入 `maintenance`，再启用适用的正式审核。
- **规则随项目固定**：运行时和带内容哈希的规则包一起进入产品目录，搬迁后仍能定位材料。
- **检查与执行分开**：快速只读审计检查状态、收据和漂移；完整检查执行项目配置的验证命令，并报告预算、耗时与失败。
- **保护既有项目**：更新保留配置和记录，修改过的受管文件需要核对迁移候选。

```text
产品目标 → 最小合同 → 结构草图 → 实现 → 聚焦测试 → 真实集成 → 验收
```

## 架构全景：一个想法如何走到交付

[![产品开发编排闭环全景图](docs/assets/orchestrator-loop.png)](https://zzyong24.github.io/product-to-code-orchestrator/)

[打开交互版，点击节点查看说明](https://zzyong24.github.io/product-to-code-orchestrator/) · [按步骤读懂这张图](docs/architecture.md) · [HTML 源文件](docs/assets/orchestrator-loop.html)

从上到下读三层：**顶层五阶段**把目标变成可验收的产品合同；**中层 Agent 循环**按“取任务 → 读上下文 → 实现 → 验证 → 落账”持续推进；**底层经验回流**只把已确认、可复现的问题固化为测试或守卫。右侧是需要用户作出高影响选择的边界。

绿色路径是默认交付循环。`buildout` 直接走实现与验收，琥珀色评审分支仅在 `maintenance` 的适用条件下进入；并行 Worker 和双评审运行器也按项目与宿主能力启用。快速审计不代替完整项目验证。

## 安装

准备 Git、Bash 和 Node.js。普通初始化和工具 CLI 无需安装 npm 依赖。独立审查本地改动无需登录 GitHub。进入任务 PR 交付时，需要已登录的 [GitHub CLI](https://cli.github.com/)（`gh auth status`）。独立的 `process/harness/` 串行运行器另需 Claude CLI。

Codex 示例：

```bash
git clone https://github.com/zzyong24/product-to-code-orchestrator.git \
  ~/.codex/skills/product-to-code-orchestrator
```

Claude Code 示例：

```bash
git clone https://github.com/zzyong24/product-to-code-orchestrator.git \
  ~/.claude/skills/product-to-code-orchestrator
```

已有同名目录时先核对来源和本地改动。其他宿主可把仓库放到其支持的 Skill 目录，或读取仓库根部的 [SKILL.md](SKILL.md)。这不代表所有宿主的生命周期钩子都已验证兼容。

## 使用

### 在现有 Git 项目中直接调用

从项目根目录运行以下命令即可查看排障候选并审查当前改动，无需初始化项目。示例沿用上面的 Codex 安装目录，其他宿主将 `tool` 改成实际入口即可。

```bash
tool="$HOME/.codex/skills/product-to-code-orchestrator/process/product-tools.mjs"
node "$tool" list --stage 'build' --intent 'bug'
node "$tool" describe review_code
node "$tool" call review_code '{}' --root '.'
```

`review_code` 默认对照 HEAD，返回变更位置和需要复核的文件。Agent 还要阅读相应实现与测试，判断行为是否正确。项目内置的 `orchestrator/process/product-tools.mjs` 跟随项目固定版本，升级共享 Skill 后，旧项目可继续使用原版或按[更新说明](#检查与更新)迁移。

### 从产品目标开始

可以这样向支持 Skill 的 Agent 描述目标。

> 使用 $product-to-code-orchestrator，在指定产品目录实现一个本地日期待办工具。先确认现有代码与产品范围，再完成实现和验证。

> 使用这个 Skill 恢复已有项目，从依赖就绪的任务继续，复用已有配置。

### 子命令速查

在 skill 名后跟子命令，只执行这一步，报告产物和下一步后停下。Claude Code 写作 `/product-to-code-orchestrator build T-001`，Codex 写作 `$product-to-code-orchestrator build T-001`。

| 子命令 | 做什么 | 产物 |
|---|---|---|
| `init` | 初始化或更新脚手架，说明一次授权后接线 GitHub 仓库与 PR 交付，跑通现有构建和测试作为基线 | 基线命令与结果、授权 DEC |
| `plan` | 按需澄清影响验收的问题，写产品总纲与看板 | 问题清单、`PRODUCT_SPEC.md`、`BACKLOG.md` |
| `spec-review` | 点名时审产品总纲；建设模式默认不跑 | 发现清单 |
| `contract` | 接口、数据与错误码契约 | 契约文档 |
| `design` | 架构/流程图与切片 | 图与切片后的看板 |
| `build T-001` | 在任务 PR 中实现并验证一片，按需调用工具，覆盖最终差异和真实行为，通过 CI 后合并 | 已合并的任务 PR（内含 `feat` 及有修改时的 `refactor` 提交） |
| `review T-001` | 只审指定改动，结果留在当前会话，不改代码或发 PR 评论 | 发现清单与结论行 |
| `refactor T-001` | 按 review 发现做行为不变重构并重跑聚焦验证 | `refactor` 提交 |
| `test [T-001\|all]` | 聚焦或全量回归 | 测试输出 |
| `ship` | 真实主线验收与交付结论 | 交付记录 |
| `status` | 当前阶段、下一个就绪任务、进行中的任务 PR、未决问题 | 状态摘要 |

片内 review 清单见 [prompts/slice-review.md](prompts/slice-review.md)；项目 README 骨架见 [templates/PROJECT_README_TEMPLATE.md](templates/PROJECT_README_TEMPLATE.md)。

Agent 先定位产品目录、当前阶段与授权，再读取需要的材料。Skill 本身不提供模型账号或 API 服务；模型与外部工具由宿主提供。项目配置的完整验证命令可能使用网络或第三方服务。

也可从 Skill 仓库根目录手动初始化：

```bash
bash tools/init-project.sh /path/to/my-product \
  --triage S --topology single --name MyProduct
```

已有业务仓库或临时实战不想把编排文件混入 `git status` 时，可附加 `--local-exclude`（幂等写入 `.git/info/exclude`，不修改仓库 `.gitignore` 也不自动提交）。新项目会自动初始化 Git、按项目语言特征（Java/Go/TypeScript/Python/Rust）按需加载 `rules/lang/` 编码规范，并在缺失时生成面向人类阅读的根目录总索引 `README.md`。

初始化后接线 PR 交付（会记录一条授权 DEC：允许推送 `task/*`、`chore/*` 分支，创建、更新并在 CI 全绿且片内 review 通过后合并 PR；直接推送基线分支、force push 和部署仍逐次确认）：

```bash
cd /path/to/my-product
node orchestrator/process/prctl.mjs bootstrap --authorize   # 没有远端时用 gh 建私有仓库
```

已有远端但当前账号没有推送权限时，bootstrap 停下并说明原因，不降级为本地流程。仓库确实没有 CI 时，跳过检查要求必须由用户记录一条 DEC（`pr_delivery.checks_waiver`）。规则全文见 [PR 交付规则](rules/pr-delivery-rules.md)。

`S|M|L` 根据实际复杂度选择；`single|multi` 根据交付关系选择。`multi` 同时提供 `--program-id`。产品目录与 Skill 仓库目录分开；完整步骤见[日期待办实操教程](docs/user-guide.zh-CN.md)。

初始化生成看板、Agent 入口、阶段清单、决策记录、项目运行时与固定规则包。产品总纲在 PLAN 阶段形成。M/L 类项目另有模块知识与结构材料；休眠的研究、审核、授权等条件材料不会预先生成空表。

## 检查与更新

在产品项目根目录运行：

```bash
node orchestrator/process/context-plan.mjs --root . --json
node orchestrator/process/project-doctor.mjs --root . --json
node orchestrator/process/reconcile.mjs --profile quick --read-only --concise
```

第一条输出读取计划（含读取相关 PR 的 `pr_context` 命令），第二条诊断迁移缺口，第三条执行控制面审计。任务上下文与进行中的任务：

```bash
node orchestrator/process/prctl.mjs related T-003 --deps T-001
node orchestrator/process/prctl.mjs status
```
快速通过不代表项目 lessons、真实业务旅程或跨项目实时验证已经通过。

完整检查执行项目真实命令，需要声明执行预算，并准备合适的数据、用户目录与网络隔离：

```bash
node orchestrator/process/reconcile.mjs --profile full
```

更新既有项目时，从 Skill 仓库根目录运行：

```bash
bash tools/init-project.sh /path/to/my-product --update
```

旧项目更新后运行 `prctl.mjs bootstrap --authorize` 接线，并用 `prctl.mjs add-pr-column` 给看板加 PR 列。初始化中断、受管文件修改、旧钩子和配置缺失会给出具体诊断。核对候选与保留的备份后再迁移，详见[过程层说明](process/README.md)。GitHub CI 可用 `--ci github` 显式接入；模板仍需按项目工具链调整，远端 required checks 需要另外核实。

## 项目事实放在哪里

| 文件 | 职责 |
| --- | --- |
| `PRODUCT_SPEC.md` | 产品方向与确认范围 |
| `PRODUCT_VOCABULARY.md` | 用户可见术语和状态文案 |
| `BACKLOG.md` | 任务顺序与当前状态，PR 列指向交付该任务的 PR |
| 任务 PR（`task/<T-id>`） | 该任务的目标、改动、取舍、验证、片内 review 与遗留；合并后随 squash 进入 `git log` |
| `orchestrator/ARTIFACT_MANIFEST.yaml` | 阶段状态 |
| `orchestrator/DECISION_LOG.md` | 重要取舍和用户决策 |
| `FRONTEND_VALIDATION_REPORT.md` | UI 风险触发时的真实旅程验证 |

源码中，`rules/`、`workflows/` 和 `gates/` 维护执行边界；`process/` 提供机械检查；`templates/` 提供按需材料；`decisions/` 保存设计依据和复用参考。详细归属见[文件地图](docs/skill-file-map.zh-CN.md)。

## 验证与限制

维护者在 Skill 仓库根目录执行：

```bash
bash tools/selfcheck.sh
```

3.34.0 在 macOS（Node.js 26）和 Linux（Node.js 24）各通过 414 项自测。在合成项目中通过 CLI 和 Python MCP 客户端分别调用了全部 15 个工具，也验证了从 3.33.0 升级、重复更新和保留项目本地修改。PR 测试使用本地仓库和模拟的 `gh`，没有操作真实 PR。

[本轮对照](evals/成绩.md)用两个模型分别运行两个版本，每个组合做 4 道合成题，共 16 次。强模型两版均答对 4/4，弱模型从 3/4 到 4/4。新版中，弱模型四次都选用了对应工具，强模型四次都直接查阅材料作答。样本量有限，无法据此推算真实项目的质量、成本或耗时变化。

- 收据绑定证据内容；模拟数据和模型自报不能代替真实业务验收。
- hook 覆盖依赖宿主，直接 shell/IDE 写入可能绕过即时检查。
- 完整 lesson 执行器目前依赖 POSIX 进程组，进程终止机制不构成安全沙箱。
- 产品范围、不可逆数据动作、部署和发布，按当前用户授权与实际影响处理。
- PR 交付目前只支持 GitHub（经 `gh`）。任务分支合并后保留，UI 收据与自治步骤记录引用分支上的提交；仓库开启“合并后自动删除分支”会让这些记录无法核验。

设计与验证依据见 [Astra 审计记录](decisions/astra-scaffold-audit.md)、[运行整改记录](docs/scaffold-audit.zh-CN.md)。执行预算规则见[超时预算与恢复](rules/timeout-budget-rules.md)。Agent 产品内核选型见[初始化架构设计](prompts/agent-architecture-initialization.md)。

## 维护与许可

本仓库是独立分发副本，修改先回维护源验证，再同步发布；不携带用户项目、凭据、缓存或 `output/` 运行产物。问题与建议可通过本仓库 Issues 提交。版本见 [VERSION](VERSION)，历史变更见 [CHANGELOG.md](CHANGELOG.md)。

源码公开可读；当前未授予通用开源许可。版权与使用边界见 [LICENSE](LICENSE)，资产卡另有声明时遵循其原始声明。公开仓库不自动授予第三方再分发或商业使用许可。
