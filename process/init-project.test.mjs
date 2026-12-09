import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.resolve(HERE, "..");
const INIT = path.join(SKILL, "tools", "init-project.sh");
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Init Project Test",
  GIT_AUTHOR_EMAIL: "init-project@example.test",
  GIT_COMMITTER_NAME: "Init Project Test",
  GIT_COMMITTER_EMAIL: "init-project@example.test",
};

function run(args) {
  return spawnSync("bash", [INIT, ...args], {
    cwd: SKILL,
    encoding: "utf8",
    env: GIT_ENV,
  });
}

function assertParallelBoundaryTemplate(projectRoot, scale) {
  const file = path.join(
    projectRoot,
    "orchestrator",
    "process",
    "modules.config.example.json",
  );
  const template = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.match(template._meta?.parallel_sets ?? "", /write_set\/read_set.*exclusive_resources/i);
  assert.match(template._meta?.parallel_sets ?? "", /runtime.*branch.*worktree/i);

  const modules = Object.entries(template.modules ?? {});
  assert.ok(modules.length > 0, `${scale} fresh template must include an example module`);
  for (const [moduleId, module] of modules) {
    assert.ok(Object.hasOwn(module, "read_set"), `${scale} ${moduleId} missing read_set`);
    assert.ok(
      Object.hasOwn(module, "exclusive_resources"),
      `${scale} ${moduleId} missing exclusive_resources`,
    );
    assert.ok(Object.hasOwn(module, "step_depends_on"), `${scale} ${moduleId} missing step_depends_on`);
    assert.ok(Array.isArray(module.read_set), `${scale} ${moduleId}.read_set must be an array`);
    assert.ok(
      Array.isArray(module.exclusive_resources),
      `${scale} ${moduleId}.exclusive_resources must be an array`,
    );
    assert.equal(
      typeof module.step_depends_on,
      "object",
      `${scale} ${moduleId}.step_depends_on must be an object`,
    );

    for (const field of ["step_write_set", "step_read_set", "step_exclusive_resources"]) {
      assert.ok(Object.hasOwn(module, field), `${scale} ${moduleId} missing ${field}`);
      assert.equal(
        typeof module[field],
        "object",
        `${scale} ${moduleId}.${field} must remain an object when present`,
      );
    }
  }
}

test("新项目未明确 single 或 multi 拓扑时拒绝生成默认可跳门配置", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "init-project-topology-"));
  const target = path.join(parent, "product");
  const result = run([target, "--triage", "M", "--name", "Product"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr + result.stdout, /topology|single|multi|拓扑/i);
  assert.equal(
    fs.existsSync(path.join(target, "orchestrator", "process", "reconcile.config.json")),
    false,
  );
});

test("single 明确落 false；multi 同步落 true 并建立 program 控制面", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "init-project-scopes-"));
  const single = path.join(parent, "single");
  let result = run([
    single,
    "--triage",
    "S",
    "--name",
    "Single",
    "--topology",
    "single",
  ]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.doesNotMatch(
    result.stdout,
    /reviewctl: review receipts/i,
    "fresh buildout must not run the formal-review receipt audit",
  );
  assert.match(result.stdout, /reconcile clean/i);
  let config = JSON.parse(
    fs.readFileSync(
      path.join(single, "orchestrator", "process", "reconcile.config.json"),
      "utf8",
    ),
  );
  assert.equal(config.program_completion_required, false);
  assert.equal(config.delivery_phase, "buildout");
  assert.deepEqual(config.context_policy, { mode: "adaptive", project_packs: [] });
  assert.deepEqual(config.research_verify_commands, {});
  const settings = JSON.parse(fs.readFileSync(path.join(single, ".claude", "settings.json"), "utf8"));
  assert.deepEqual(Object.keys(settings.hooks).sort(), ["PreToolUse", "SessionStart"]);
  assert.equal(fs.existsSync(path.join(single, ".claude", "hooks", "post-tool-observe.sh")), false);
  assert.equal(fs.existsSync(path.join(single, ".claude", "hooks", "stop-reconcile.sh")), false);
  const codexHooks = JSON.parse(fs.readFileSync(path.join(single, ".codex", "hooks.json"), "utf8"));
  assert.deepEqual(Object.keys(codexHooks.hooks).sort(), ["PreToolUse", "SessionStart"]);
  assert.equal(fs.existsSync(path.join(single, ".codex", "hooks", "stop-reconcile.sh")), false);
  assert.equal(fs.existsSync(path.join(single, "orchestrator", "program")), false);
  assert.equal(
    fs.existsSync(path.join(single, "orchestrator", "process", ".vendor-manifest.json")),
    true,
    "fresh init must record the exact vendored engine baseline",
  );
  assert.equal(fs.existsSync(path.join(single, "orchestrator", "process", "context-plan.mjs")), true);
  assert.equal(fs.existsSync(path.join(single, "orchestrator", "process", "rule-bundle", "manifest.json")), true);
  assert.equal(fs.existsSync(path.join(single, "orchestrator", "process", "delivery-phase.mjs")), true);
  for (const optional of [
    "ID_REGISTRY.md", "TRACEABILITY_MATRIX.md", "SCOPE_LEDGER.md", "LESSON_LEDGER.md",
    "SCOPE_AUTHORIZATIONS.json", "COMPLEXITY_LEDGER.json", "THREAT_MODEL.json", "DELIVERY_GUARD.json",
  ]) assert.equal(fs.existsSync(path.join(single, "orchestrator", optional)), false, `${optional} must be risk-triggered`);
  assert.equal(fs.existsSync(path.join(single, "docs", "research")), false);
  assert.equal(fs.existsSync(path.join(single, ".github", "workflows", "verify.yml")), false);
  assert.equal(fs.existsSync(path.join(single, "orchestrator", "process", "init-project.test.mjs")), false);
  assert.equal(fs.existsSync(path.join(single, "orchestrator", "process", "README.md")), false);
  assertParallelBoundaryTemplate(single, "S");
  assert.equal(
    fs.existsSync(
      path.join(single, "orchestrator", "templates", "TECHNICAL_RESEARCH_CARD_TEMPLATE.md"),
    ),
    false,
  );
  const projectModules = `${JSON.stringify({ modules: { local: { tasks: ["implementation", "acceptance"], depends_on: [], step_depends_on: { implementation: [] }, write_set: ["local/**"] } } }, null, 2)}\n`;
  fs.writeFileSync(path.join(single, "orchestrator", "process", "modules.config.json"), projectModules);
  delete config.program_completion_required;
  fs.writeFileSync(
    path.join(single, "orchestrator", "process", "reconcile.config.json"),
    `${JSON.stringify(config, null, 2)}\n`,
  );
  result = spawnSync(
    process.execPath,
    [path.join(single, "orchestrator", "process", "reconcile.mjs")],
    { cwd: single, encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.match(
    result.stderr + result.stdout,
    /program_completion_required.*(?:single|multi|拓扑|boolean)/i,
  );
  // 模拟 3.13 及更早项目：有 Claude hooks，但尚未生成 Codex registry。
  fs.unlinkSync(path.join(single, ".codex", "hooks.json"));
  const optionalSentinel = path.join(single, "orchestrator", "SCOPE_LEDGER.md");
  fs.writeFileSync(optionalSentinel, "# project-owned historical scope\n");
  result = run([single, "--update", "--topology", "single"]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(
    fs.readFileSync(path.join(single, "orchestrator", "process", "modules.config.json"), "utf8"),
    projectModules,
    "updater must not overwrite project-owned multi-step queue config",
  );
  config = JSON.parse(
    fs.readFileSync(
      path.join(single, "orchestrator", "process", "reconcile.config.json"),
      "utf8",
    ),
  );
  assert.equal(config.program_completion_required, false);
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(path.join(single, ".claude", "settings.json"), "utf8")).hooks, "PostToolUse"), false);
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(path.join(single, ".codex", "hooks.json"), "utf8")).hooks, "Stop"), false);
  assert.equal(fs.existsSync(path.join(single, "docs", "research")), false);
  assert.equal(
    fs.existsSync(
      path.join(single, "orchestrator", "templates", "TECHNICAL_RESEARCH_CARD_TEMPLATE.md"),
    ),
    false,
  );
  assert.equal(fs.readFileSync(optionalSentinel, "utf8"), "# project-owned historical scope\n");
  assert.equal(fs.existsSync(path.join(single, "orchestrator", "COMPLEXITY_LEDGER.json")), false,
    "updater must not backfill dormant governance");

  // Older project configs must not be silently narrowed during update. The new
  // planner handles a missing policy as explicit compat-full until a reviewed migration.
  delete config.context_policy;
  fs.writeFileSync(
    path.join(single, "orchestrator", "process", "reconcile.config.json"),
    `${JSON.stringify(config, null, 2)}\n`,
  );
  result = run([single, "--update", "--topology", "single"]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const updatedLegacyConfig = JSON.parse(
    fs.readFileSync(path.join(single, "orchestrator", "process", "reconcile.config.json"), "utf8"),
  );
  assert.equal(Object.hasOwn(updatedLegacyConfig, "context_policy"), false);
  const legacyPlan = spawnSync(
    process.execPath,
    [path.join(single, "orchestrator", "process", "context-plan.mjs"), "--root", single, "--json"],
    { cwd: single, encoding: "utf8" },
  );
  assert.equal(legacyPlan.status, 0, legacyPlan.stderr || legacyPlan.stdout);
  assert.equal(JSON.parse(legacyPlan.stdout).compatibility_mode, true);

  const multi = path.join(parent, "multi");
  result = run([
    multi,
    "--triage",
    "M",
    "--name",
    "Multi",
    "--topology",
    "multi",
    "--program-id",
    "multi-product",
  ]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  config = JSON.parse(
    fs.readFileSync(
      path.join(multi, "orchestrator", "process", "reconcile.config.json"),
      "utf8",
    ),
  );
  assert.equal(config.program_completion_required, true);
  assert.equal(
    fs.existsSync(path.join(multi, "orchestrator", "program", "program.config.json")),
    true,
  );
  assertParallelBoundaryTemplate(multi, "M");
  assert.equal(fs.existsSync(path.join(single, "docs", "INDEX.md")), false);
  assert.equal(fs.existsSync(path.join(single, "orchestrator", "process", "knowledge.config.json")), false);
  for (const relative of [
    "docs/INDEX.md",
    "docs/features",
    "docs/journeys",
    "docs/data-flows",
    "docs/platform",
    "docs/evidence",
    "docs/archive",
    "orchestrator/process/knowledge.config.json",
  ]) {
    assert.equal(fs.existsSync(path.join(multi, relative)), true, `missing ${relative}`);
  }
  const knowledge = JSON.parse(
    fs.readFileSync(path.join(multi, "orchestrator", "process", "knowledge.config.json"), "utf8"),
  );
  assert.equal(knowledge.project_root, "../..");
  assert.equal(knowledge.docs_dir, "../../docs");
  assert.deepEqual(knowledge.feature_map, {});
  assert.match(
    fs.readFileSync(path.join(multi, "orchestrator", "ARTIFACT_MANIFEST.yaml"), "utf8"),
    /docs\/INDEX\.md[\s\S]*module-spec-index/,
  );
});

test("legacy engine 先 fail-closed，再用审核 manifest 原子 adopt，后续 update 保留已上游能力", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "init-project-engine-extension-"));
  const target = path.join(parent, "product");
  let result = run([
    target,
    "--triage",
    "S",
    "--name",
    "Engine Extension",
    "--topology",
    "single",
  ]);
  assert.equal(result.status, 0, result.stderr || result.stdout);

  const processDir = path.join(target, "orchestrator", "process");
  const programGate = path.join(processDir, "program-gate.mjs");
  const taskctl = path.join(processDir, "taskctl.mjs");
  const stamp = path.join(processDir, ".skill-version");
  const versionBefore = fs.readFileSync(stamp, "utf8");
  const bundleManifest = fs.readFileSync(path.join(processDir, "rule-bundle", "manifest.json"), "utf8");
  fs.appendFileSync(programGate, "\n// legacy local release identity extension\n");
  fs.appendFileSync(taskctl, "\n// legacy local resume extension\n");
  for (const file of [programGate, taskctl]) {
    const syntax = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
    assert.equal(syntax.status, 0, syntax.stderr || syntax.stdout);
  }
  const programBefore = fs.readFileSync(programGate, "utf8");
  const taskBefore = fs.readFileSync(taskctl, "utf8");

  // A recorded project with local core edits must fail before any overwrite.
  result = run([target, "--update", "--topology", "single"]);
  assert.notEqual(result.status, 0, "unknown active engine extensions must fail closed");
  assert.match(result.stderr + result.stdout, /engine.*(?:extension|modified|local)|本地.*(?:扩展|修改)|迁移/i);
  assert.match(result.stderr + result.stdout, /program-gate\.mjs/);
  assert.match(result.stderr + result.stdout, /taskctl\.mjs/);
  assert.equal(fs.readFileSync(programGate, "utf8"), programBefore, "program gate extension must remain active");
  assert.equal(fs.readFileSync(taskctl, "utf8"), taskBefore, "task resume extension must remain active");
  assert.equal(fs.readFileSync(stamp, "utf8"), versionBefore, "failed update must not stamp the new version");
  assert.equal(
    fs.readdirSync(processDir).some((name) => name.includes("pre-update")),
    false,
    "fail-closed means no active overwrite plus backup side effect",
  );

  // Legacy projects have no trustworthy vendor baseline either. Deleting the
  // baseline cannot turn the same active extensions into an update bypass.
  fs.unlinkSync(path.join(processDir, ".vendor-manifest.json"));
  result = run([target, "--update", "--topology", "single"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /legacy engine.*vendor baseline|无法区分.*本地扩展/i);
  assert.equal(fs.readFileSync(programGate, "utf8"), programBefore);
  assert.equal(fs.readFileSync(taskctl, "utf8"), taskBefore);
  assert.equal(fs.readFileSync(stamp, "utf8"), versionBefore);

  const candidatesRoot = path.join(target, "orchestrator", ".engine-update-candidates");
  assert.equal(fs.existsSync(candidatesRoot), true, "migration must provide a separate incoming engine candidate");
  const candidates = fs.readdirSync(candidatesRoot);
  assert.equal(candidates.length, 1);
  assert.equal(
    fs.existsSync(path.join(candidatesRoot, candidates[0], "process", "program-gate.mjs")),
    true,
  );
  assert.equal(
    fs.existsSync(path.join(candidatesRoot, candidates[0], "process", "taskctl.mjs")),
    true,
  );

  const candidateRoot = path.join(candidatesRoot, candidates[0]);
  const migrationFile = path.join(candidateRoot, "migration-manifest.json");
  const migration = JSON.parse(fs.readFileSync(migrationFile, "utf8"));
  assert.equal(migration.reviewed, false);
  assert.match(migration.candidate_tree_sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(migration.required_literals["program-gate.mjs"], [
    "release_identity",
    "--no-replace-objects",
    "PROGRAM_GATE_RELEASE_ROOT",
  ]);
  migration.reviewed = true;
  migration.reviewed_by = "init-project regression reviewer";
  fs.writeFileSync(migrationFile, `${JSON.stringify(migration, null, 2)}\n`);

  result = run([
    target,
    "--update",
    "--topology",
    "single",
    "--adopt-engine",
    migrationFile,
  ]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const adoptedProgram = fs.readFileSync(programGate, "utf8");
  const adoptedTask = fs.readFileSync(taskctl, "utf8");
  for (const literal of ["release_identity", "--no-replace-objects", "PROGRAM_GATE_RELEASE_ROOT"]) {
    assert.match(adoptedProgram, new RegExp(literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  for (const literal of ["resume", "invalidated_acceptance", "auditResearchGates"]) {
    assert.match(adoptedTask, new RegExp(literal));
  }
  const snapshots = path.join(target, "orchestrator", ".engine-snapshots");
  const snapshot = fs.readdirSync(snapshots)[0];
  assert.equal(
    fs.readFileSync(path.join(snapshots, snapshot, "process", "program-gate.mjs"), "utf8"),
    programBefore,
    "whole active engine snapshot must retain the legacy extension",
  );
  assert.equal(
    fs.readFileSync(path.join(snapshots, snapshot, "process", "taskctl.mjs"), "utf8"),
    taskBefore,
  );
  assert.equal(fs.existsSync(path.join(processDir, ".vendor-manifest.json")), true);
  assert.equal(fs.readFileSync(path.join(processDir, "rule-bundle", "manifest.json"), "utf8"), bundleManifest,
    "engine adoption must preserve the separately managed rule package");

  result = run([target, "--update", "--topology", "single"]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(fs.readFileSync(programGate, "utf8"), /release_identity/);
  assert.match(fs.readFileSync(taskctl, "utf8"), /auditResearchGates/);
});

test("rule bundle edits block update before engine/stamp/hooks change and produce a separate candidate", (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "init project rule edits "));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const target = path.join(parent, "product");
  let result = run([target, "--triage", "S", "--topology", "single"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  result = run([target, "--triage", "S", "--topology", "single"]);
  assert.equal(result.status, 0, "healthy plain init remains idempotent: " + result.stderr + result.stdout);
  const processDir = path.join(target, "orchestrator/process");
  const rule = path.join(processDir, "rule-bundle/rules/global-rules.md");
  fs.appendFileSync(rule, "\nproject-owned rule clarification\n");
  const preserved = [
    "orchestrator/process/context-plan.mjs",
    "orchestrator/process/.skill-version",
    "orchestrator/process/.vendor-manifest.json",
    "orchestrator/process/rule-bundle/rules/global-rules.md",
    ".claude/hooks/session-start.sh",
  ].map((relative) => [relative, fs.readFileSync(path.join(target, relative), "utf8")]);
  result = run([target, "--update"]);
  assert.equal(result.status, 3, result.stderr + result.stdout);
  assert.match(result.stderr + result.stdout, /rule bundle.*候选|rule bundle candidate/);
  for (const [relative, before] of preserved) assert.equal(fs.readFileSync(path.join(target, relative), "utf8"), before);
  const candidates = path.join(target, "orchestrator/.rule-bundle-update-candidates");
  assert.equal(fs.readdirSync(candidates).length, 1);
  assert.equal(fs.existsSync(path.join(candidates, fs.readdirSync(candidates)[0], "manifest.json")), true);
});

test("explicit GitHub CI preserves customized workflows and update never executes configured lesson shell", (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "init-project-ci-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const target = path.join(parent, "product");
  let result = run([target, "--triage", "S", "--topology", "single", "--ci", "github"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const workflow = path.join(target, ".github/workflows/verify.yml");
  assert.equal(fs.readFileSync(workflow, "utf8"), fs.readFileSync(path.join(SKILL, "templates/CI_VERIFY_TEMPLATE.yml"), "utf8"));
  const custom = "name: custom verification\non: pull_request\n# preserve project checks\n";
  fs.writeFileSync(workflow, custom);
  const configFile = path.join(target, "orchestrator/process/reconcile.config.json");
  const config = JSON.parse(fs.readFileSync(configFile, "utf8"));
  config.lessons = [{
    led: "LED-UNTRUSTED",
    check: "node -e 'require(\"node:fs\").writeFileSync(\"lesson-executed\", \"bad\")'",
    what: "must require explicit full-run authorization",
  }];
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
  result = run([target, "--update", "--ci", "github"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(fs.existsSync(path.join(target, "lesson-executed")), false, "migration must not execute any project lesson shell");
  assert.equal(fs.readFileSync(workflow, "utf8"), custom);
  assert.match(result.stdout, /候选待合并、未启用/);
  const candidates = path.join(target, "orchestrator/ci-candidates");
  const candidate = path.join(candidates, fs.readdirSync(candidates)[0]);
  assert.equal(fs.readFileSync(candidate, "utf8"), fs.readFileSync(path.join(SKILL, "templates/CI_VERIFY_TEMPLATE.yml"), "utf8"));
  assert.deepEqual(fs.readdirSync(path.dirname(workflow)), ["verify.yml"],
    "unreviewed candidates must never be installed as active GitHub workflows");
});

test("Codex hook registrations are portable across checkouts and migrate old absolute commands", (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "init-project-hook-portable-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const target = path.join(parent, "origin checkout");
  let result = run([target, "--triage", "S", "--topology", "single"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const registry = path.join(target, ".codex/hooks.json");
  const commands = () => {
    const hooks = JSON.parse(fs.readFileSync(registry, "utf8")).hooks;
    return [hooks.SessionStart[0].hooks[0].command, hooks.PreToolUse[0].hooks[0].command];
  };
  for (const command of commands()) assert.equal(command.includes(parent), false, `machine path leaked: ${command}`);

  // Move the project as a clone onto another machine would, then run hooks from a nested directory.
  const moved = path.join(parent, "moved checkout");
  fs.renameSync(target, moved);
  const [sessionStart] = JSON.parse(fs.readFileSync(path.join(moved, ".codex/hooks.json"), "utf8")).hooks.SessionStart[0].hooks.map((h) => h.command);

  // An old absolute registration is rewritten to the portable form on --update.
  const old = JSON.parse(fs.readFileSync(path.join(moved, ".codex/hooks.json"), "utf8"));
  old.hooks.SessionStart[0].hooks[0].command = `bash '${path.join(target, ".codex/hooks/session-start.sh")}'`;
  fs.writeFileSync(path.join(moved, ".codex/hooks.json"), JSON.stringify(old));
  result = run([moved, "--update"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const migrated = JSON.parse(fs.readFileSync(path.join(moved, ".codex/hooks.json"), "utf8")).hooks.SessionStart[0].hooks[0].command;
  assert.equal(migrated, sessionStart);

  const doctor = spawnSync(process.execPath, [path.join(moved, "orchestrator/process/project-doctor.mjs"), "--root", moved, "--json"], { encoding: "utf8" });
  const codexFindings = JSON.parse(doctor.stdout).findings.filter((item) => item.path === ".codex/hooks.json");
  assert.deepEqual(codexFindings, [], JSON.stringify(codexFindings));

  fs.mkdirSync(path.join(moved, "src", "deep"), { recursive: true });
  fs.writeFileSync(path.join(moved, "BACKLOG.md"), "| ID | 任务 | 状态 |\n|---|---|---|\n| T-001 | portable-hook-probe | 📋 |\n");
  const invocation = spawnSync("bash", ["-c", sessionStart], { cwd: path.join(moved, "src", "deep"), encoding: "utf8" });
  assert.equal(invocation.status, 0, invocation.stderr + invocation.stdout);
  assert.match(invocation.stdout, /portable-hook-probe/);
  const outside = spawnSync("bash", ["-c", sessionStart], { cwd: os.tmpdir(), encoding: "utf8" });
  assert.equal(outside.status, 0, "outside any project the hook exits quietly");
});

test("Codex hook commands quote shell metacharacters in project paths, including during update", (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "init-project-hook-quote-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const target = path.join(parent, "project $(touch HOOK_ESCAPE) `touch HOOK_BACKTICK` 'quoted'");
  let result = run([target, "--triage", "S", "--topology", "single"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const registry = path.join(target, ".codex/hooks.json");
  const executeHook = () => {
    const hooks = JSON.parse(fs.readFileSync(registry, "utf8"));
    const command = hooks.hooks.SessionStart[0].hooks[0].command;
    const invocation = spawnSync("bash", ["-c", command], { cwd: target, encoding: "utf8" });
    assert.equal(invocation.status, 0, invocation.stderr + invocation.stdout);
    for (const marker of ["HOOK_ESCAPE", "HOOK_BACKTICK"]) {
      assert.equal(fs.existsSync(path.join(target, marker)), false, `${marker} must remain literal in the path`);
    }
  };
  executeHook();
  // Upgrade an old generated command, whose JSON double quotes were shell-unsafe.
  const old = JSON.parse(fs.readFileSync(registry, "utf8"));
  old.hooks.SessionStart[0].hooks[0].command = `bash ${JSON.stringify(path.join(target, ".codex/hooks/session-start.sh"))}`;
  const customWrapper = `printf 'project check' && bash ${JSON.stringify(path.join(target, ".codex/hooks/session-start.sh"))}`;
  old.hooks.SessionStart.push({ hooks: [{ type: "command", command: customWrapper }] });
  fs.writeFileSync(registry, JSON.stringify(old));
  result = run([target, "--update"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(JSON.parse(fs.readFileSync(registry, "utf8")).hooks.SessionStart[1].hooks[0].command, customWrapper,
    "custom hook wrapper commands must not be replaced as generated commands");
  executeHook();
});

test("interrupted initialization fails explicitly, preserves edits, runs doctor and prints a usable quoted migration command", (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "init-project-interrupted-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const target = path.join(parent, "half project $(touch RECOVERY_ESCAPE) 'quoted'");
  let result = run([target, "--triage", "S", "--topology", "single"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const processDir = path.join(target, "orchestrator/process");
  // A failed first install could leave its copied runtime and preliminary stamp,
  // with no package or recorded vendor baseline.
  fs.rmSync(path.join(processDir, "rule-bundle"), { recursive: true });
  fs.unlinkSync(path.join(processDir, ".vendor-manifest.json"));
  const stamp = path.join(processDir, ".skill-version");
  fs.writeFileSync(stamp, fs.readFileSync(stamp, "utf8").replace(/^rule_bundle_.*\n/gm, ""));
  const changed = path.join(processDir, "context-plan.mjs");
  fs.appendFileSync(changed, "\n// project customization after an interrupted init\n");
  const before = fs.readFileSync(changed, "utf8");
  const stampBefore = fs.readFileSync(stamp, "utf8");

  result = run([target, "--triage", "S", "--topology", "single"]);
  assert.equal(result.status, 3, result.stderr + result.stdout);
  assert.doesNotMatch(result.stdout, /init complete|reconcile clean/);
  assert.match(result.stdout, /project-doctor:/, "partial installs still receive the current read-only inspector");
  assert.equal(fs.readFileSync(changed, "utf8"), before);
  assert.equal(fs.readFileSync(stamp, "utf8"), stampBefore);
  assert.equal(fs.existsSync(path.join(processDir, "rule-bundle")), false);

  result = run([target, "--update", "--topology", "single"]);
  assert.equal(result.status, 3);
  const command = result.stdout.split("\n").find((line) => line.startsWith("  'bash'") && line.includes("--adopt-engine"));
  assert.ok(command, result.stdout);
  const copiedCommand = spawnSync("bash", ["-c", command.trim()], { cwd: parent, env: GIT_ENV, encoding: "utf8" });
  assert.equal(copiedCommand.status, 3, copiedCommand.stderr + copiedCommand.stdout);
  assert.match(copiedCommand.stderr + copiedCommand.stdout, /reviewed=true|reviewed_by/,
    "copy/paste must reach the intended unreviewed manifest instead of splitting the project path");
  assert.equal(fs.existsSync(path.join(parent, "RECOVERY_ESCAPE")), false);
  assert.equal(fs.readFileSync(changed, "utf8"), before);
});

test("updating core hooks retains every historical backup and the latest custom source for both hosts", (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "init-project-hook-history-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const target = path.join(parent, "product");
  let result = run([target, "--triage", "S", "--topology", "single"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  for (const host of [".claude", ".codex"]) {
    const hook = path.join(target, host, "hooks/session-start.sh");
    fs.writeFileSync(`${hook}.pre-update`, `historical ${host}\n`);
    fs.writeFileSync(`${hook}.pre-update.1`, `older ${host}\n`);
    fs.appendFileSync(hook, `\n# current customization ${host}\n`);
  }
  const before = new Map([".claude", ".codex"].map((host) =>
    [host, fs.readFileSync(path.join(target, host, "hooks/session-start.sh"), "utf8")]));
  result = run([target, "--update"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /review and merge needed custom behavior/);
  for (const host of [".claude", ".codex"]) {
    const hook = path.join(target, host, "hooks/session-start.sh");
    assert.equal(fs.readFileSync(`${hook}.pre-update`, "utf8"), `historical ${host}\n`);
    assert.equal(fs.readFileSync(`${hook}.pre-update.1`, "utf8"), `older ${host}\n`);
    assert.equal(fs.readFileSync(`${hook}.pre-update.2`, "utf8"), before.get(host));
    assert.equal(fs.readFileSync(hook, "utf8"), fs.readFileSync(path.join(SKILL, "templates/hooks/session-start.sh"), "utf8"));
  }
});

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

test("non-git target is initialized on main, committed clean, and leaves no template placeholders", (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "init-project-nongit-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const target = path.join(parent, "java-app");
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, "pom.xml"), "<project/>\n");
  const result = run([target, "--triage", "S", "--topology", "single", "--name", "JavaApp"]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /git init \(branch main\)/);
  assert.match(result.stdout, /reconcile clean/);
  assert.doesNotMatch(result.stdout + result.stderr, /work_branch .* not found/);
  assert.equal(git(target, "symbolic-ref", "--short", "HEAD").trim(), "main");
  assert.equal(git(target, "status", "--porcelain"), "", "scaffold commit leaves a clean tree");
  const config = JSON.parse(fs.readFileSync(path.join(target, "orchestrator/process/reconcile.config.json"), "utf8"));
  assert.equal(config.work_branch, "main");

  const agents = fs.readFileSync(path.join(target, "AGENTS.md"), "utf8");
  assert.doesNotMatch(agents, /<path-to-[^>]+>/);
  assert.match(agents, /产品方向：`PRODUCT_SPEC\.md`；用户用语：`PRODUCT_VOCABULARY\.md`/);
  const manifest = fs.readFileSync(path.join(target, "orchestrator/ARTIFACT_MANIFEST.yaml"), "utf8");
  assert.match(manifest, /artifact_root: "\."/);
  assert.doesNotMatch(manifest, /<path>|<project-name>|<date-or-run-id>/);
});

test("existing repo records its real branch instead of assuming main", (t) => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "init-project-branch-"));
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  git(target, "init", "-q");
  git(target, "symbolic-ref", "HEAD", "refs/heads/feature/x");
  fs.writeFileSync(path.join(target, "README.md"), "# app\n");
  git(target, "add", "README.md");
  git(target, "commit", "-q", "-m", "init");
  const result = run([target, "--triage", "S", "--topology", "single", "--name", "Branch"]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const config = JSON.parse(fs.readFileSync(path.join(target, "orchestrator/process/reconcile.config.json"), "utf8"));
  assert.equal(config.work_branch, "feature/x");
  assert.doesNotMatch(result.stdout + result.stderr, /work_branch .* not found/);
});

test("--local-exclude keeps a dirty master starter repo business-only and is idempotent", (t) => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "init-project-exclude-"));
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  git(target, "init", "-q");
  git(target, "symbolic-ref", "HEAD", "refs/heads/master");
  fs.mkdirSync(path.join(target, "src"));
  fs.writeFileSync(path.join(target, "src", "App.java"), "class App {}\n");
  fs.writeFileSync(path.join(target, ".gitignore"), "target/\n");
  git(target, "add", "-A");
  git(target, "commit", "-q", "-m", "starter");
  const head = git(target, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(target, "src", "App.java"), "class App { int answer = 42; }\n");

  const args = [target, "--triage", "S", "--topology", "single", "--local-exclude", "--name", "Starter"];
  let result = run(args);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.doesNotMatch(result.stdout + result.stderr, /work_branch .* not found/);
  assert.equal(git(target, "status", "--porcelain"), " M src/App.java\n");
  assert.equal(git(target, "rev-parse", "HEAD"), head, "no scaffold commit");
  assert.equal(git(target, "diff", "--cached", "--name-only"), "", "nothing staged");
  assert.equal(fs.readFileSync(path.join(target, ".gitignore"), "utf8"), "target/\n");
  assert.equal(fs.readFileSync(path.join(target, "src", "App.java"), "utf8"), "class App { int answer = 42; }\n");
  const config = JSON.parse(fs.readFileSync(path.join(target, "orchestrator/process/reconcile.config.json"), "utf8"));
  assert.equal(config.work_branch, "master");

  const excludeFile = path.join(target, ".git", "info", "exclude");
  const exclude = fs.readFileSync(excludeFile, "utf8");
  for (const entry of ["/orchestrator/", "/AGENTS.md", "/BACKLOG.md", "/PRODUCT_VOCABULARY.md", "/.claude/settings.json", "/.codex/hooks.json"]) {
    assert.ok(exclude.split("\n").includes(entry), `exclude missing ${entry}`);
  }

  result = run(args);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(fs.readFileSync(excludeFile, "utf8"), exclude, "re-run rewrites the managed block identically");
  assert.equal(exclude.match(/>>> product-to-code-orchestrator/g).length, 1);
  assert.equal(git(target, "status", "--porcelain"), " M src/App.java\n");

  result = run([target, "--update", "--local-exclude"]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(git(target, "status", "--porcelain"), " M src/App.java\n");
});
