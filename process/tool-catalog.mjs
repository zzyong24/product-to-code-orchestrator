// No I/O. The planner and both tool transports use these exact definitions.
const changeInputs = {
  base: { type: "string", pattern: "^(HEAD|[0-9a-f]{7,64})$", description: "Slice start commit. HEAD defaults to pending edits only." },
  paths: { type: "array", minItems: 1, maxItems: 64, uniqueItems: true, items: { type: "string" },
    description: "Optional exact changed paths relative to the project. A subset cannot establish full coverage." },
  snapshot: { type: "string", pattern: "^[0-9a-f]{64}$", description: "Require this earlier fingerprint for the same scope." },
};
const file = { type: "string", minLength: 1, maxLength: 1024, description: "Regular file relative to the project root.", "x-local-path": true };
const sha = { type: "string", pattern: "^[a-f0-9]{64}$" };
const task = { type: "string", pattern: "^T-[a-zA-Z0-9_-]{1,80}$" };
const snippet = { type: "string", minLength: 1, maxLength: 16384 };
const paths = { ...changeInputs.paths, items: file };
const operations = new Set(["refactor_code", "run_tests"]);
function tool(name, description, properties, required = []) {
  const readOnly = !operations.has(name);
  return { name, description, inputSchema: { type: "object", additionalProperties: false, properties, required },
    annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly, idempotentHint: readOnly, openWorldHint: name === "run_tests" } };
}
export const catalog = [
  tool("inspect_impact", "Find changed files, mixed staging and a scope fingerprint when scope is unclear. No source text.", {
    ...changeInputs, paths, offset: { type: "integer", minimum: 0, description: "Use next_offset for the next page. Omit paths." },
  }),
  tool("review_code", "Review a diff directly. Returns before/after [start,count] anchors and new conflict markers. Check semantics and tests yourself. Never approves.", {
    ...changeInputs, paths,
    anchors: { type: "array", minItems: 1, maxItems: 32, description: "Optional cited changed lines. Requires a matching snapshot. Location check only.",
      items: { type: "object", additionalProperties: false, required: ["path", "side", "line"],
        properties: { path: file, side: { type: "string", enum: ["before", "after"] }, line: { type: "integer", minimum: 1 } } } },
  }),
  tool("review_ui", "Cross-check an existing UI journey report against its contract. Does not run a browser or issue a receipt.", {
    task,
    report: { ...file, description: "Existing Markdown journey report relative to project root." },
  }, ["task", "report"]),
  tool("review_spec", "Check Markdown FR/NFR to AC links, missing definitions and duplicates. Defaults to PRODUCT_SPEC.md.", { spec: file }),
  tool("clarify_requirements", "Derive focused questions from unresolved decisions or missing acceptance. Pass a spec file or a short brief, never both.", {
    spec: file, brief: snippet,
  }),
  tool("review_architecture", "Build a scoped JS/TS import graph, find cycles and check existing path/import rules. Supply related files together.", {
    paths, config: file,
  }, ["paths"]),
  tool("check_contract", "Compare service operations or OpenAPI JSON with an optional previous file. Flag missing error contracts and compatibility changes.", {
    contract: file, previous: file,
  }, ["contract"]),
  tool("investigate_bug", "Correlate stack frames in a test log with changed lines. Candidates are leads, not proven causes.", {
    log: file, base: changeInputs.base, paths, snapshot: sha,
  }, ["log"]),
  tool("refactor_code", "Preview one exact, unique text replacement in an existing source file. Apply only with the preview ID and a host-authorized path. Retest afterward.", {
    file, before: snippet, after: snippet, apply: { type: "boolean" }, preview_id: sha,
  }, ["file","before","after"]),
  tool("review_security", "Check changed paths for sensitive files, dependency lock drift and authorization or configuration review needs. No source output.", {
    base: changeInputs.base, paths, snapshot: sha,
  }),
  tool("run_tests", "Omit suite to list authorized suites. A named suite runs the fixed host command in this trusted project, with a timeout. No arbitrary command input.", {
    suite: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$" },
  }),
  tool("diagnose_failure", "Classify a local test log and locate project frames, without running code or returning log content.", { log: file }, ["log"]),
  tool("verify_behavior", "Bind success and failure expectations to watched files. Compare a supplied JSON observation report, or omit it to get the current subject.", {
    contract: file, report: file,
  }, ["contract"]),
  tool("check_readiness", "Collect delivery gaps from the current Git state, local PR snapshot, behavior evidence and optional UI report. Never issues receipts.", {
    pr: file, contract: file, report: file, ui: { type: "boolean" }, ui_report: file, task,
  }),
  tool("review_pr", "Inspect an offline gh PR JSON snapshot against HEAD, required body sections, review and checks. No remote access or publication.", { pr: file }, ["pr"]),
];

const stages = {
  plan: ["clarify_requirements", "review_spec", "inspect_impact"],
  contract: ["check_contract", "review_spec", "clarify_requirements", "review_architecture"],
  design: ["review_architecture", "check_contract", "inspect_impact", "review_security"],
  build: ["inspect_impact", "review_code", "run_tests", "verify_behavior", "refactor_code"],
  ship: ["check_readiness", "review_pr", "verify_behavior", "run_tests", "review_code"],
};
const intents = {
  bug: ["investigate_bug", "diagnose_failure", "run_tests", "review_code"],
  test: ["run_tests", "diagnose_failure", "verify_behavior"],
  refactor: ["refactor_code", "review_code", "run_tests", "review_architecture"],
  security: ["review_security", "review_code", "review_architecture", "run_tests"],
  ui: ["review_ui", "verify_behavior", "run_tests"],
  pr: ["review_pr", "check_readiness", "review_code"],
};
export const intentNames = Object.keys(intents);
export function selection({ stage, ui = false, security = false, intent }) {
  stage = String(stage).toLowerCase().replace(/^[1-5]-/, "");
  if (!Object.hasOwn(stages, stage)) throw Error("Unknown stage: plan, contract, design, build, ship");
  if (intent != null && !Object.hasOwn(intents, intent)) throw Error("Unknown intent: " + intentNames.join(", "));
  ui = ui || intent === "ui";
  const delivery = stage === "build" || stage === "ship";
  const checks = stage === "build" ? ["slice_review", "focused_and_required_verification", "task_pr_and_ci"]
    : stage === "ship" ? ["integration", "full_acceptance"] : ["stage_gate"];
  if (delivery && ui) checks.push("real_ui_journey");
  const priority = [
    ...(intent ? intents[intent].slice(0, 2) : []),
    ...(delivery && ui ? ["review_ui"] : []),
    ...(security ? ["review_security"] : []),
    ...(stage === "ship" ? ["check_readiness"] : []),
    ...(intent ? intents[intent] : []),
    ...stages[stage],
  ];
  return {
    available_tools: [...new Set(priority)].slice(0, 5),
    required_checks: checks,
    constraints: ["host_policy_for_test_or_write", "no_delegation_or_external_actions_implied", "existing_gates_apply"],
    evidence: delivery ? ["current_diff", "acceptance_and_command_results", ...(ui ? ["journey_receipt"] : [])] : ["stage_artifacts"],
  };
}
