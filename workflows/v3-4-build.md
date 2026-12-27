# v3 · Stage 4 — BUILD

## 目标

按用户可感知的垂直切片交付真实能力。每片是 `BACKLOG.md` 一个任务，在同一片内闭合读、写、可见反馈和验收；不允许“写真读假”或用文档增长冒充进度。

## 上下文入口

开工运行 `taskctl.mjs start <T-ID>`：程序从最新基线切出 `task/<T-ID>` 分支并开草稿 PR（[PR 交付](../rules/pr-delivery-rules.md)）。再运行 `context-plan.mjs --task <T-ID>`，按 `read_root` 读取 `required_reads`，按项目根读取 `required_project_reads`，用 `pr_context` 的命令读相关 PR（本任务、依赖任务、最近合并），最后读任务 SPEC 和相关代码。仅派发、并行或自治执行使用 `context-compile.mjs <T-ID>` 生成 Task Packet；交互式单人任务不生成包。发现具体依赖时扩展读取，不全局扫读未激活规则。

用已有任务事实确定五问落位：谁拥有；前端/后端/数据/宿主边界；Create / Modify / Test 文件；不应触碰的目录；最小验证。答案只服务当前任务，不新增 Spec、台账或审批。命名服从项目技术栈和已加载的语言规则包；同一概念在 Spec/API/UI 尽量同名。

注释同时写给接手的人和代理：包或模块写一句职责与边界；公开类型和方法写文档注释（做什么、参数约束、返回含义、错误、线程安全或副作用）；复杂分支、重试/幂等/并发处理和特判注释说明为什么、保护什么不变量或兼容陷阱，不复述代码。每片同步项目 README 的「代码地图」：目录或文件 → 一句话职责 → 对应 FR/验收，让人能从需求找到代码、从代码找回需求。项目 README 缺少「怎么跑」「接口示例」「代码地图」「验证」时，首片按 [项目 README 模板](../templates/PROJECT_README_TEMPLATE.md) 补齐；接口示例可直接复制执行，并包含一条错误路径。

动笔前应用已加载的 `rules/global-rules.md` 最小实现阶梯；选定可满足验收的方案后继续实现，不把逐级评估变成额外研究阶段。

## 每片 DoD

以下是完成条件。遵守依赖、授权和验收门，其余由当前 Agent 按缺口决定顺序。知道要审什么就直接调用 `review_code`，无需先跑 `inspect_impact`。可在设计风险出现时早审，也可同一会话直接核对小改动。提交前必须覆盖最终差异和真实验证结果。复用有效结论，改动后只补查失效部分，禁止为走流程另开 Agent。

1. 对齐已确认 FR/FLOW、数据路径与操作签名；方向、范围、公共契约或数据归属改变先走变更。
2. 缺陷、核心业务、parser、数据/安全边界先做预期失败的 RED，再写最小实现到 GREEN。探索性 UI、纯样式、文档或无可执行行为的配置不制造失败测试，改用视觉、类型、语法或 smoke；交互行为仍需测试。
3. GREEN 后仅在已触及代码有明确收益时做行为不变整理：去重、改名、缩小职责、收紧类型、删除临时兼容/死代码；有实际修改才重跑聚焦验证；未修改不重复运行。加功能、改交互/公共接口/schema/数据归属或扩大 write_set 不是重构，另开任务。
4. 片内 review：按 [片内 review](../prompts/slice-review.md) 审本片 diff 和真实路径行为，默认自查。它不是 maintenance 正式审核，不建报告或审批。blocker 当场修复；可读性与规范发现做 review 后重构，只改结构不改行为，重跑聚焦验证；结论一行写入 commit 或 evidence。
5. 走真实集成路径。已有报告时可用 `review_ui` 核对旅程契约，交付仍需真实执行与收据。UI pack 激活时验证 intent → outcome、写后读、空态/错误、返回/刷新及最小视口。薄 fixture 不得冒充真实 witness。
6. 运行项目或 Packet 的 focused + required verification，回写受影响真相源和代码地图。补齐 PR 描述六段（`prctl.mjs body <T-ID>` 给出模板），再运行 `taskctl.mjs complete <T-ID> --evidence …`：程序核对 PR 描述与 review 结论，等 CI 全绿后 squash 合并。

提交在任务分支上按片组织，让 PR 的提交列表能看出每片走过的步骤：实现、测试和第 3 步的整理合成一个 `feat(<T-id>): <用户可见结果>`（缺陷用 `fix`）；第 4 步 review 后重构有实际修改时，单独提交 `refactor(<T-id>): <整理内容>`，便于确认它不改行为，没有修改就不建空提交。正文写覆盖的验收、验证命令及结果，最后一行是片内 review 结论。每个 commit 都保持构建和测试通过，不提交单独的失败测试；每次提交后推送任务分支，让 PR 实时反映进度。合并时 squash 成基线上的一个提交，标题 `<T-id>: <任务> (#N)`，正文为 PR 描述，所以基线 `git log` 一任务一提交且带完整上下文。

首片前必须有可运行的绿基线。不确定性断路器只在 Research Gate 触发时暂停当前片，其他可就绪任务继续。

## 门与证据

> **检查：** 必过 `gates/13-tdd-gate.md`；UI pack 激活时加 `09` / `10`，mock 存在时加 `08`，Research Gate 打开时加 `04`；跨片用 `consistency-gates.md`。

PASS 需当前 commit、命令输出、适用时的红→绿证据、片内 review 结论、真实路径 witness 和已合并的任务 PR。骨架见 [`_COMMON.md`](_COMMON.md)。全部切片关闭后进入 SHIP。
