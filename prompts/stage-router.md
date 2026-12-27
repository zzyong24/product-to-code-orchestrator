# 阶段路由

用于开始或恢复阶段、切换 BUILD 任务。流程为 `1-plan → 2-contract → 3-design → 4-build → 5-ship`；BUILD 以看板任务为交付单位。

先识别用户范围。单独 `review` 可直接审指定 diff，无需进阶段、初始化项目、开 PR 或发布。完整开发才按下列条件定位。

1. 定位 `orchestrator/ARTIFACT_MANIFEST.yaml`。不存在时按 SKILL 的初始化入口处理，不凭空建立第二份阶段记录。
2. 运行 `node orchestrator/process/context-plan.mjs --root <project-root> [--task <T-id>] [--intent <name>] --json`。入口缺失、半初始化或版本漂移时先用 `project-doctor.mjs` 只读诊断，再使用支持的更新器恢复。读取 required_reads、required_project_reads 及当前任务实际依赖。
   `available_tools` 是 3 到 5 个候选。明确排障、测试、重构、安全、界面或 PR 意图时，可分别传 `--intent bug|test|refactor|security|ui|pr`。对照 `required_checks` 和 `constraints` 找缺失的 `evidence`，只选能填补缺口的调用。也可直接使用已有的同版本证据。工具或参数不明用 `node orchestrator/process/product-tools.mjs describe <name>`，完整目录用 `list`。工具不可用时直接核对等价的 Git 差异和验证输出，缺证据就明确标为待核。
3. 核对当前阶段与程序检查，选择最早未通过的阶段：排除 `passed` / `accepted-risk` / `compact`。其中 compact 仅是 S 类 DESIGN 的受校验紧凑表达，不等于接受风险。
4. BUILD 选择最上面的依赖就绪任务，经 `taskctl.mjs` 持锁更新状态（遇 `.state-write.lock` 占用先核对 `owner.json` 进程存活与 `stale-owner`，禁抢锁或手改看板），并核对 `research-gate.mjs audit`；开放研究门只阻塞受影响任务。首次实现先完成 [项目基线](project-bootstrap.md)。
5. CONTRACT 应满足范围必要性和契约完整性；DESIGN 的探索稿不得冒充已绑定操作的页面合同。派发、并行或自治才生成 context-compile 任务包。
6. 持续推进已授权工作。只有新事实改变重要选择时按 [公共流程](../workflows/_COMMON.md) 处理；向用户报告结果、证据或具体阻塞，无需逐项复述路由字段。
7. 用户给出 SKILL 子命令时，只执行对应步骤，报告产物与下一步后停；不带子命令时按本路由持续推进。
