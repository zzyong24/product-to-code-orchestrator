# 决策记录

> 只记录有影响的产品确认、架构取舍、关键假设与风险；普通实现细节不记。以下字段由脚本读取，保留原名，内容写中文（完整状态与授权协议见 `rules/orchestrator-state-machine.md`）。

```text
ID: DEC-001
Date: <日期或运行编号>
Stage: <阶段编号与名称>
Type: user-confirmation | default-assumption | tradeoff | accepted-risk | stage-skip | scope-change | technical-decision-candidate | technical-decision
Decision: <具体决定>
Rationale: <依据>
Pattern-Ref: <复用模式编号，或 none>
Asset-Ref: <复用资产编号，或 none>
Source: <来源说明或产物路径>
Affected Artifacts: <受影响文件路径>
Invalidates: <受影响阶段或 none>
Owner: <user | agent | team>
Revisit Trigger: <重新评估条件>
Status: needs-user-confirmation | active | superseded | deprecated
```
