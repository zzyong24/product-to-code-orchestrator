// No I/O. The planner and both tool transports use these exact definitions.
const changeInputs = {
  base: { type: "string", pattern: "^(HEAD|[0-9a-f]{7,64})$", description: "Slice start commit. HEAD defaults to pending edits only." },
  paths: { type: "array", minItems: 1, maxItems: 64, uniqueItems: true, items: { type: "string" },
    description: "Optional exact changed paths relative to the project. A subset cannot establish full coverage." },
  snapshot: { type: "string", pattern: "^[0-9a-f]{64}$", description: "Require this earlier fingerprint for the same scope." },
};
function tool(name, description, properties, required = []) {
  return { name, description, inputSchema: { type: "object", additionalProperties: false, properties, required },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } };
}
export const catalog = [
  tool("inspect_impact", "Find changed files, mixed staging and a scope fingerprint when scope is unclear. No source text.", {
    ...changeInputs, offset: { type: "integer", minimum: 0, description: "Use next_offset for the next page. Omit paths." },
  }),
  tool("review_code", "Review a diff directly. Returns before/after [start,count] anchors and new conflict markers. Check semantics and tests yourself. Never approves.", {
    ...changeInputs,
    anchors: { type: "array", minItems: 1, maxItems: 32, description: "Optional cited changed lines. Requires a matching snapshot. Location check only.",
      items: { type: "object", additionalProperties: false, required: ["path", "side", "line"],
        properties: { path: { type: "string" }, side: { enum: ["before", "after"] }, line: { type: "integer", minimum: 1 } } } },
  }),
  tool("review_ui", "Cross-check an existing UI journey report against its contract. Does not run a browser or issue a receipt.", {
    task: { type: "string", pattern: "^T-[a-zA-Z0-9_-]{1,80}$" },
    report: { type: "string", description: "Existing Markdown journey report relative to project root." },
  }, ["task", "report"]),
];

export function selection({ stage, ui }) {
  const delivery = stage === "build" || stage === "ship";
  const checks = stage === "build" ? ["slice_review", "focused_and_required_verification", "task_pr_and_ci"]
    : stage === "ship" ? ["integration", "full_acceptance"] : ["stage_gate"];
  if (delivery && ui) checks.push("real_ui_journey");
  return {
    available_tools: catalog.filter(t => t.name === "inspect_impact" || (delivery && (ui || t.name !== "review_ui"))).map(t => t.name),
    required_checks: checks,
    constraints: ["read_only_tools", "no_delegation_or_external_actions_implied", "existing_gates_apply"],
    evidence: delivery ? ["current_diff", "acceptance_and_command_results", ...(ui ? ["journey_receipt"] : [])] : ["stage_artifacts"],
  };
}
