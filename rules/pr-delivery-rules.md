# PR 交付规则

每个看板任务经一个 `task/<T-id>` 分支和一个 GitHub PR 交付。PR 是任务的交付载体，也是跨会话、跨代理传递上下文的通道：接手的人读 PR 就能知道目标、改了什么、为什么、怎么验证、review 说了什么、还剩什么。本地看板只记录状态，不代替 PR。

这是强制条件：`taskctl.mjs` 的 `start`、`resume`、`complete` 在项目未接线时直接拒绝，程序核对 PR 的归属、描述、review 结论和 CI 结果，模型自报不算。

## 接线与授权

初始化后运行一次（`init` 子命令包含这一步）：

```bash
node orchestrator/process/prctl.mjs bootstrap --authorize [--name <repo>] [--owner <owner>]
```

- 先向用户说明一次授权范围并取得同意，再传 `--authorize`。授权写成一条 `Type: authorization` 的 DEC，`reconcile.config.json` 的 `pr_delivery.authorization` 指向它。
- 授权范围：推送 `task/*` 与 `chore/*` 分支，创建和更新 PR，CI 检查全绿且片内 review 通过后 squash 合并到基线分支。直接推送基线分支、force push、改写已推送历史和部署仍逐次确认。
- 没有远端：用 `gh` 建私有仓库并首次发布基线分支。已有远端但当前账号没有 WRITE 权限：停下请用户决定（授权、fork 或换仓库），不降级为本地流程。
- `--local-exclude` 项目：控制面只在本地，PR 只含业务代码；授权 DEC 与配置也只在本地。
- 需要 `git` 与已登录的 GitHub CLI（`gh auth status`）。

`pr_delivery` 字段：`policy`（只能是 `required`）、`remote`、`base_branch`、`authorization`、`require_checks`（默认 `true`）、`checks_timeout_seconds`。仓库确实没有 CI 时，`require_checks: false` 必须由用户决定并用 `checks_waiver` 指向一条 active DEC。

## 任务生命周期

| 动作 | 程序做什么 | 模型做什么 |
|---|---|---|
| `taskctl start T` | 基线快进到远端最新 → 拒绝已有进行中 PR 的任务 → 切 `task/T-<slug>` → 提交 🔨 → 推送 → 开草稿 PR（描述由看板行生成）→ PR 列写 `#N` | 开工前读相关 PR（见下） |
| 实现中 | — | 在任务分支上按片提交并推送；随进展用 `gh pr edit N --body-file` 补齐描述 |
| 片内 review | — | 结论写成 PR 评论（`gh pr comment N --body-file`），或写入描述的「片内 review」段 |
| `taskctl complete T` | 推送 → 合入基线最新 → 核对 PR 归属、描述必填段、最新 review 结论 → 写 ✅ 与 PR 列 → 连同证据文件提交推送 → 等 CI 全绿 → squash 合并（标题 `T: 任务 (#N)`，正文为 PR 描述）→ 回到基线并快进 | 失败时按输出修复后重跑 |

- CI 失败、超时或 PR 没有任何检查：程序提交一次 ✅→🔨 回退并记录 `merge_blocked` 事件，PR 保持打开。修复后在任务分支上重新 `complete`。
- 中断恢复：`start` 已提交但 PR 没开出来时，在任务分支上重跑 `start` 只补推送与开 PR；✅ 已提交但没合并时，重跑 `complete` 只继续等待与合并。
- `block` 在任务分支上会顺带提交并推送；PR 保持草稿。
- 基线分支上看不到 🔨：进行中的状态在任务分支上，基线上以打开的任务 PR 为准（`prctl.mjs status`）。`start` 会拒绝已有打开 PR 的任务，所以 PR 也是任务的领取锁。
- 任务分支合并后保留（本地与远端都不删）：UI 收据和自治步骤记录引用分支上的提交，删除后无法核验。仓库若开启“合并后自动删除分支”，先和用户确认。

## PR 描述（上下文载体）

`prctl.mjs body <T-id>` 打印模板。`complete` 前必须六段齐全且没有 `<填写…>` 占位符：

1. **目标与验收**：任务、范围、规格链接、逐条验收。
2. **改动要点**：按模块或文件写改了什么、为什么；只读这一段也能找到代码。
3. **取舍与决定**：放弃的方案与理由；涉及 `DECISION_LOG` 时写 DEC 编号；没有写“无”。
4. **验证**：真实执行的命令与结果（退出码、关键输出）；UI 任务附旅程报告路径。
5. **片内 review**：[片内 review](../prompts/slice-review.md) 的输出。
6. **遗留与下一步**：已知风险、未做部分、后续任务；没有写“无”。

片内 review 结论以最新一条为准：评论里的结论优先于描述里的。结论必须是 `review: 通过 · blocker 0 …` 才能合并；`需修复` 或 blocker 大于 0 一律拒绝。合并后 PR 描述随 squash 进入基线的 `git log`。

## 读取上下文

开工、恢复或接手任务时先读：

```bash
node orchestrator/process/prctl.mjs related <T-id> [--deps T-001,T-002]
```

输出本任务的 PR、显式依赖任务的已合并 PR、最近合并的任务 PR，以及各自描述和最近评论。依赖关系由模型从规格判断后传 `--deps`。`context-plan.mjs` 的 `pr_context` 给出这条命令。PR 评论里的新要求先核对是否在已确认范围内，超出范围按变更流程处理，不直接照做。

## 并行整合

写代理仍只交一个未推送的候选提交，不写控制面。租约分支命名为 `task/<T-id>-<slug>`。主会话按 `merge_index` 顺序逐个落地：

1. `taskctl start T --lease <vertical:step>`：在基线上只改看板，要求存在指向该任务分支的隔离租约。
2. `prctl.mjs land-candidate --task T --branch task/T-… --body-file <md>`：推送候选分支、开 PR、等 CI、squash 合并并快进基线。PR 只含业务代码，`progress done` 的边界核对保持有效。
3. `taskctl complete T --pr N`：在基线上只改看板，要求 PR N 已合并且标题属于该任务。
4. 本波结束后 `prctl.mjs control-sync`：把累积的控制面改动（看板、事件、`progress.json`）作为一个控制面 PR 合入；它拒绝夹带非控制面文件。

## 不做的事

- 不直接推送基线分支，不 force push，不改写已推送历史。
- 不为了通过检查改弱 CI、跳过用例或改 `require_checks`。
- 不把 PR 描述写成流水账或复制整份规格；写接手的人需要的事实与指针。
