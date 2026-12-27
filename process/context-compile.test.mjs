import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.resolve(HERE, "..");

function fixture(t, {
  modules,
  progress,
  executionMode = "autonomous",
  taskIds = ["T-A", "T-B"],
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "context-compile-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const processDir = path.join(root, "orchestrator", "process");
  fs.mkdirSync(processDir, { recursive: true });
  fs.copyFileSync(path.join(HERE, "context-compile.mjs"), path.join(processDir, "context-compile.mjs"));
  fs.copyFileSync(path.join(HERE, "context-plan.mjs"), path.join(processDir, "context-plan.mjs"));
  fs.copyFileSync(path.join(HERE, "rule-bundle.mjs"), path.join(processDir, "rule-bundle.mjs"));
  fs.copyFileSync(path.join(HERE, "tool-catalog.mjs"), path.join(processDir, "tool-catalog.mjs"));
  fs.writeFileSync(
    path.join(root, "orchestrator", "ARTIFACT_MANIFEST.yaml"),
    'project:\n  current_stage: "4-build"\nscale_class: "S"\n',
  );
  fs.writeFileSync(
    path.join(processDir, "reconcile.config.json"),
    `${JSON.stringify({
      execution_mode: executionMode,
      autonomy_level: executionMode === "autonomous" ? "L2" : "interactive",
      context_policy: { mode: "adaptive", project_packs: [] },
    }, null, 2)}\n`,
  );
  fs.writeFileSync(path.join(processDir, ".skill-version"), `version=test\nskill_dir=${SKILL}\n`);
  fs.writeFileSync(path.join(processDir, "modules.config.json"), `${JSON.stringify(modules, null, 2)}\n`);
  if (progress !== undefined) {
    fs.writeFileSync(
      path.join(root, "orchestrator", "progress.json"),
      `${JSON.stringify(progress, null, 2)}\n`,
    );
  }

  const rows = taskIds.map((id) => {
    fs.writeFileSync(path.join(root, `${id}.md`), `# ${id}\n`);
    return `| ${id} | ${id} task | 🔨 | [Spec](${id}.md) | deliver ${id} |`;
  });
  fs.writeFileSync(
    path.join(root, "BACKLOG.md"),
    `| ID | 任务 | 状态 | 文档 | 一句话 |\n| --- | --- | --- | --- | --- |\n${rows.join("\n")}\n`,
  );
  return root;
}

function run(root, taskId, ...args) {
  return spawnSync(
    process.execPath,
    [path.join(root, "orchestrator", "process", "context-compile.mjs"), taskId, ...args],
    { cwd: root, encoding: "utf8" },
  );
}

function packetAt(root, taskId) {
  return fs.readFileSync(path.join(root, "orchestrator", "context", `${taskId}.md`), "utf8");
}

function strictModules() {
  return {
    verify_commands: {
      review: "node verify-global-review.mjs",
      implementation: "node verify-global-implementation.mjs",
    },
    modules: {
      alpha: {
        task_id: "T-A",
        tasks: ["review", "implementation"],
        write_set: ["src/a/**"],
        read_set: ["contracts/a.json"],
        verify_commands: { implementation: "node verify-a-implementation.mjs" },
      },
      beta: {
        task_id: "T-B",
        tasks: ["implementation"],
        write_set: ["src/b/**"],
        read_set: ["contracts/b.json"],
        verify_commands: { implementation: "node verify-b-implementation.mjs" },
      },
    },
  };
}

function strictProgress() {
  return {
    summary: {},
    leases: {},
    verticals: [
      {
        id: "alpha",
        task_id: "T-A",
        tasks: [
          { step: "review", status: "done" },
          { step: "implementation", status: "pending" },
        ],
        write_set: ["src/a/**"],
      },
      {
        id: "beta",
        task_id: "T-B",
        tasks: [{ step: "implementation", status: "pending" }],
        write_set: ["src/b/**"],
      },
    ],
  };
}

function parallelLease(overrides = {}) {
  return {
    agent: "agent-alpha",
    since: "2026-08-24T00:00:00.000Z",
    isolation_kind: "worktree",
    workspace_root: "/tmp/ptco-worktrees/wave-17/alpha-implementation",
    branch: "auto/wave-17/alpha-implementation",
    base_sha: "a".repeat(40),
    wave_id: "wave-17",
    merge_index: 2,
    ...overrides,
  };
}

function progressWithCurrentLease(lease) {
  const progress = strictProgress();
  progress.leases["alpha:implementation"] = lease;
  return progress;
}

function assertPacketField(packet, field, value) {
  const escaped = String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert.match(packet, new RegExp(`${field}[^\\n]*${escaped}`, "i"));
}

test("Task Packet is scoped to the selected task and its current progress step", (t) => {
  const root = fixture(t, { modules: strictModules(), progress: strictProgress() });
  const result = run(root, "T-A");
  assert.equal(result.status, 0, result.stderr || result.stdout);

  const packet = packetAt(root, "T-A");
  assert.match(packet, /current step|current-step|当前步骤/i);
  assert.match(packet, /implementation/);
  assert.match(packet, /src\/a\/\*\*/);
  assert.match(packet, /contracts\/a\.json/);
  assert.match(packet, /node verify-a-implementation\.mjs/);
  assert.doesNotMatch(packet, /src\/b\/\*\*/);
  assert.doesNotMatch(packet, /contracts\/b\.json/);
  assert.doesNotMatch(packet, /node verify-b-implementation\.mjs/);
  assert.doesNotMatch(packet, /node verify-global-review\.mjs/);
});

test("Task Packet compiles a stateless five-question placement check from existing task controls", (t) => {
  const root = fixture(t, { modules: strictModules(), progress: strictProgress() });
  const result = run(root, "T-A");
  assert.equal(result.status, 0, result.stderr || result.stdout);

  const packet = packetAt(root, "T-A");
  assert.match(packet, /五问落位|placement check/i);
  assert.match(packet, /谁拥有|owner/i);
  assert.match(packet, /alpha/);
  assert.match(packet, /前端.*后端.*数据.*宿主|frontend.*backend.*data.*host/is);
  assert.match(packet, /Create\s*\/\s*Modify\s*\/\s*Test/i);
  assert.match(packet, /src\/a\/\*\*/);
  assert.match(packet, /不应触碰|must not touch/i);
  assert.match(packet, /node verify-a-implementation\.mjs/);
  assert.match(packet, /不新增.*(?:状态|工件)|no new.*(?:state|artifact)/is);
});

test("read-only Task Packet allows no writes but binds its exact read_set", (t) => {
  const modules = {
    modules: {
      audit: {
        task_id: "T-AUDIT",
        tasks: ["inspect"],
        write_set: [],
        read_set: ["docs/reference/**"],
        verify_commands: { inspect: "node verify-audit.mjs" },
      },
    },
  };
  const progress = {
    leases: {},
    verticals: [{
      id: "audit",
      task_id: "T-AUDIT",
      tasks: [{ step: "inspect", status: "pending" }],
      write_set: [],
      read_set: ["docs/reference/**"],
    }],
  };
  const root = fixture(t, { modules, progress, taskIds: ["T-AUDIT"] });
  const result = run(root, "T-AUDIT");
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const packet = packetAt(root, "T-AUDIT");
  assert.match(packet, /docs\/reference\/\*\*/);
  assert.match(packet, /read.only|read-only|只读|no writes/i);
});

test("parallel Task Packet is bound to the main control-plane worktree lease", (t) => {
  const lease = parallelLease();
  const root = fixture(t, {
    modules: strictModules(),
    progress: progressWithCurrentLease(lease),
  });

  const result = run(root, "T-A");
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const packet = packetAt(root, "T-A");

  for (const field of [
    "isolation_kind",
    "workspace_root",
    "branch",
    "base_sha",
    "wave_id",
    "merge_index",
  ]) {
    assertPacketField(packet, field, lease[field]);
  }
  assert.match(packet, /candidate commit|候选提交/i);
  assert.match(packet, /(?:do not|must not|禁止).*(?:push|推送)|(?:push|推送).*(?:do not|must not|禁止)/i);
  assert.match(packet, /(?:control plane|控制面).*(?:do not|must not|禁止)|(?:do not|must not|禁止).*(?:control plane|控制面)/i);
});

test("Task Packet resolves read/write/resource boundaries from the current step", (t) => {
  const modules = strictModules();
  modules.modules.alpha.exclusive_resources = ["database:future"];
  modules.modules.alpha.step_write_set = {
    review: [],
    implementation: ["src/a/current/**"],
  };
  modules.modules.alpha.step_read_set = {
    review: ["docs/review.md"],
    implementation: ["contracts/current.json"],
  };
  modules.modules.alpha.step_exclusive_resources = {
    review: [],
    implementation: ["database:current"],
  };
  const root = fixture(t, { modules, progress: strictProgress() });
  const result = run(root, "T-A");
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const packet = packetAt(root, "T-A");
  assert.match(packet, /src\/a\/current\/\*\*/);
  assert.match(packet, /contracts\/current\.json/);
  assert.match(packet, /database:current/);
  assert.doesNotMatch(packet, /src\/a\/\*\*/);
  assert.doesNotMatch(packet, /contracts\/a\.json/);
  assert.doesNotMatch(packet, /database:future/);
});

test("parallel Task Packet requires every current binding to share the same lease", (t) => {
  const modules = {
    verify_commands: { implementation: "node verify-all.mjs" },
    modules: {
      alpha: {
        task_id: "T-A",
        tasks: ["implementation"],
        write_set: ["src/a/**"],
      },
      alpha_docs: {
        task_id: "T-A",
        tasks: ["implementation"],
        write_set: ["docs/a/**"],
      },
    },
  };
  const progress = {
    leases: { "alpha:implementation": parallelLease() },
    verticals: [
      { id: "alpha", task_id: "T-A", tasks: [{ step: "implementation", status: "pending" }] },
      { id: "alpha_docs", task_id: "T-A", tasks: [{ step: "implementation", status: "pending" }] },
    ],
  };
  const root = fixture(t, { modules, progress, taskIds: ["T-A"] });
  const result = run(root, "T-A");
  assert.equal(result.status, 2, result.stderr || result.stdout);
  assert.match(result.stderr + result.stdout, /all.*lease|lease.*all|全部.*lease|绑定.*lease/i);
});

test("parallel Task Packet fails closed when its worktree lease metadata is incomplete", async (t) => {
  for (const field of [
    "isolation_kind",
    "workspace_root",
    "branch",
    "base_sha",
    "wave_id",
    "merge_index",
  ]) {
    await t.test(`missing ${field}`, (tt) => {
      const lease = parallelLease();
      delete lease[field];
      const root = fixture(tt, {
        modules: strictModules(),
        progress: progressWithCurrentLease(lease),
      });

      const result = run(root, "T-A");
      assert.notEqual(result.status, 0, result.stderr || result.stdout);
      assert.match(
        result.stderr + result.stdout,
        new RegExp(
          `${field}.*(?:missing|required|invalid|缺失|无效)|(?:parallel|worktree|并行).*${field}`,
          "i",
        ),
      );
    });
  }
});

test("Task Packet carries only current-step project authorities from the planner", (t) => {
  const modules = {
    modules: {
      profile: {
        task_id: "T-A",
        tasks: ["repo", "frontend"],
        write_set: ["src/profile/**"],
        verify_commands: {
          repo: "node verify-repo.mjs",
          frontend: "node verify-frontend.mjs",
        },
      },
    },
  };
  const progress = {
    leases: {},
    verticals: [{
      id: "profile",
      task_id: "T-A",
      tasks: [
        { step: "repo", status: "done" },
        { step: "frontend", status: "pending" },
      ],
    }],
  };
  const root = fixture(t, { modules, progress, taskIds: ["T-A"] });
  for (const relative of ["PRODUCT_VOCABULARY.md", "UI_RULES.md", "PAGE_SPEC.md"]) {
    fs.writeFileSync(path.join(root, relative), `# ${relative}\n`);
  }

  const result = run(root, "T-A");
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const packet = packetAt(root, "T-A");
  assert.match(packet, /项目权威/);
  assert.match(packet, /PRODUCT_VOCABULARY\.md/);
  assert.match(packet, /UI_RULES\.md/);
  assert.match(packet, /PAGE_SPEC\.md/);
  assert.match(packet, /node verify-frontend\.mjs/);
  assert.doesNotMatch(packet, /node verify-repo\.mjs/);
});

test("Task Packet points to project policy instead of injecting framework-owned project policy", (t) => {
  const root = fixture(t, { modules: strictModules(), progress: strictProgress() });
  const result = run(root, "T-A");
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const packet = packetAt(root, "T-A");

  assert.match(packet, /AGENTS\.md/);
  assert.match(packet, /框架不注入项目专属/);
  assert.doesNotMatch(packet, /模型可配|P0\/P1|一次从\s*0\s*到\s*1/);
});

test("strict queue Packet fails closed on missing task binding, write_set, or current-step verify", async (t) => {
  await t.test("missing task binding", (tt) => {
    const modules = strictModules();
    delete modules.modules.alpha.task_id;
    const root = fixture(tt, { modules, progress: strictProgress() });
    const result = run(root, "T-A");
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, /task binding|task_id|任务绑定/i);
  });

  await t.test("missing read/write boundary", (tt) => {
    const modules = strictModules();
    modules.modules.alpha.write_set = [];
    modules.modules.alpha.read_set = [];
    const root = fixture(tt, { modules, progress: strictProgress() });
    const result = run(root, "T-A");
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, /write_set|read_set|boundary|边界/i);
  });

  await t.test("missing current-step verify", (tt) => {
    const modules = strictModules();
    delete modules.modules.alpha.verify_commands.implementation;
    delete modules.verify_commands.implementation;
    const root = fixture(tt, { modules, progress: strictProgress() });
    const result = run(root, "T-A");
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, /verify_commands\.implementation|current-step verify|当前步骤.*验证/i);
  });
});

test("legacy interactive one-step module remains task-scoped without progress.json", (t) => {
  const root = fixture(t, {
    executionMode: "interactive",
    taskIds: ["T-LEGACY"],
    modules: {
      modules: {
        "T-LEGACY": {
          tasks: ["work"],
          write_set: ["legacy/**"],
          verify: "npm run verify:legacy",
        },
      },
    },
  });
  const result = run(root, "T-LEGACY");
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const packet = fs.readFileSync(path.join(root, "orchestrator", "context", "T-LEGACY.md"), "utf8");
  assert.match(packet, /legacy\/\*\*/);
  assert.match(packet, /npm run verify:legacy/);
});

test("legacy interactive compatibility never turns a missing verify into a Packet placeholder", (t) => {
  const root = fixture(t, {
    executionMode: "interactive",
    taskIds: ["T-LEGACY"],
    modules: {
      modules: {
        "T-LEGACY": {
          tasks: ["work"],
          write_set: ["legacy/**"],
        },
      },
    },
  });
  const result = run(root, "T-LEGACY");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /verify|\u9a8c\u8bc1/i);
});

test("Task Packet and JSON stats are byte-for-byte deterministic and report exact UTF-8 size", (t) => {
  const modules = strictModules();
  modules.modules.alpha.context_packs = ["ui"];
  const root = fixture(t, { modules, progress: strictProgress() });
  fs.writeFileSync(path.join(root, "PAGE_SPEC.md"), "# 界面契约\n");
  const first = run(root, "T-A", "--stats-json");
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stderr, "");
  const packet = packetAt(root, "T-A");
  const stats = JSON.parse(first.stdout);
  const [core] = packet.split("\n### 上下文预算\n");
  const [rules, project] = core.split("## 4. 上下文读取计划\n")[1]
    .split("\n## 5.")[0].split("项目权威（项目根相对路径）：");
  const packetBytes = Buffer.byteLength(packet, "utf8");
  const coreBytes = Buffer.byteLength(core, "utf8");
  assert.ok(packetBytes > packet.length);
  assert.deepEqual(stats, {
    schema: "product-to-code-orchestrator/task-packet-stats@1",
    task_id: "T-A",
    step: "implementation",
    packet_bytes: packetBytes,
    line_count: packet.split("\n").length - 1,
    estimated_tokens: Math.ceil(packetBytes / 4),
    packet_mode: "modules",
    context_mode: "adaptive",
    required_reads_count: rules.match(/^- /gm).length,
    required_project_reads_count: project.match(/^- /gm).length,
    write_set_count: 1,
    read_set_count: 1,
    max_bytes: 24576,
    budget_exceeded: false,
  });
  assert.equal(stats.required_project_reads_count, 1);
  assert.ok(packet.includes(`UTF-8 ${coreBytes} 字节 · ${core.split("\n").length - 1} 行 · 估算 ${Math.ceil(coreBytes / 4)} tokens`));

  const second = run(root, "T-A", "--stats-json");
  assert.equal(second.status, 0, second.stderr);
  assert.equal(second.stdout, first.stdout);
  assert.equal(packetAt(root, "T-A"), packet);

  const saved = run(root, "T-A", "--out", "packets/custom.md", "--stats-json", "metrics/task.json");
  assert.equal(saved.status, 0, saved.stderr);
  assert.match(saved.stdout, /Task Packet 已生成/);
  assert.equal(fs.readFileSync(path.join(root, "metrics/task.json"), "utf8"), first.stdout);
  assert.equal(fs.readFileSync(path.join(root, "packets/custom.md"), "utf8"), packet);
});

test("budget warning keeps every distinct exact path and the default remains soft", (t) => {
  const modules = strictModules();
  const writes = Array.from({ length: 350 }, (_, i) => `src/精确路径/write-${i}.mjs`);
  const reads = Array.from({ length: 350 }, (_, i) => `contracts/精确路径/read-${i}.json`);
  modules.modules.alpha.write_set = [...writes, writes[0]];
  modules.modules.alpha.read_set = [...reads, reads[0]];
  const root = fixture(t, { modules, progress: strictProgress() });

  const result = run(root, "T-A", "--stats-json");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /超过 --max-bytes 24576.*拆分任务.*归档/);
  const stats = JSON.parse(result.stdout);
  assert.equal(stats.budget_exceeded, true);
  assert.equal(stats.write_set_count, writes.length);
  assert.equal(stats.read_set_count, reads.length);
  const packet = packetAt(root, "T-A");
  const pathsInPacket = packet.split("\n").filter((line) => /^- `(?:src|contracts)\//.test(line));
  assert.deepEqual(pathsInPacket, [...reads, ...writes].map((entry) => `- \`${entry}\``));

  const customLimit = run(root, "T-A", "--max-bytes", "1024");
  assert.equal(customLimit.status, 0, customLimit.stderr);
  assert.match(customLimit.stderr, /超过 --max-bytes 1024/);
  assert.equal(packetAt(root, "T-A"), packet);
});

test("strict budget rejects one byte over the limit without creating or overwriting files", (t) => {
  const root = fixture(t, { modules: strictModules(), progress: strictProgress() });
  const original = run(root, "T-A", "--stats-json");
  assert.equal(original.status, 0, original.stderr);
  const bytes = JSON.parse(original.stdout).packet_bytes;
  const packet = packetAt(root, "T-A");
  const priorPacket = "# Previously generated packet\n";
  fs.writeFileSync(path.join(root, "orchestrator", "context", "T-A.md"), priorPacket);
  const over = String(bytes - 1);

  const rejected = run(root, "T-A", "--strict-budget", "--max-bytes", over, "--stats-json");
  assert.equal(rejected.status, 2, rejected.stderr);
  assert.match(rejected.stderr, /--strict-budget.*阻止写入/);
  const stats = JSON.parse(rejected.stdout);
  assert.equal(stats.packet_bytes, bytes);
  assert.equal(stats.budget_exceeded, true);
  assert.equal(packetAt(root, "T-A"), priorPacket);

  const missing = run(root, "T-A", "--strict-budget", "--max-bytes", over,
    "--out", "blocked/task.md", "--stats-json", "blocked/task.json");
  assert.equal(missing.status, 2, missing.stderr);
  assert.equal(fs.existsSync(path.join(root, "blocked")), false);

  const exact = run(root, "T-A", "--strict-budget", "--max-bytes", String(bytes), "--stats-json");
  assert.equal(exact.status, 0, exact.stderr);
  assert.equal(exact.stderr, "");
  assert.equal(JSON.parse(exact.stdout).budget_exceeded, false);
  assert.equal(packetAt(root, "T-A"), packet);
});

test("invalid byte budgets fail before writing a Task Packet", (t) => {
  const root = fixture(t, { modules: strictModules(), progress: strictProgress() });
  for (const args of [[], ["0"], ["-1"], ["2.5"], ["1e4"], ["9007199254740992"]]) {
    const result = run(root, "T-A", "--max-bytes", ...args);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /--max-bytes.*(?:缺少参数|正整数)/);
  }
  assert.equal(fs.existsSync(path.join(root, "orchestrator", "context")), false);
});

test("legacy context policy emits an actionable compat-full warning on stderr", (t) => {
  const root = fixture(t, { modules: strictModules(), progress: strictProgress() });
  const configPath = path.join(root, "orchestrator", "process", "reconcile.config.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  delete config.context_policy;
  const legacyConfig = JSON.stringify(config);
  fs.writeFileSync(configPath, legacyConfig);

  const result = run(root, "T-A", "--stats-json");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /reconcile\.config\.json.*compat-full.*全部 19 个 Pack/);
  assert.match(result.stderr, /"context_policy": \{ "mode": "adaptive", "project_packs": \[\] \}/);
  assert.equal(JSON.parse(result.stdout).context_mode, "compat-full");
  assert.match(packetAt(root, "T-A"), /读取模式：compat-full/);
  assert.equal(fs.readFileSync(configPath, "utf8"), legacyConfig);
});

test("modules.config.json size warning uses a 512 KiB boundary without changing configuration", (t) => {
  const root = fixture(t, { modules: strictModules(), progress: strictProgress() });
  const configPath = path.join(root, "orchestrator", "process", "modules.config.json");
  const limit = 512 * 1024;
  fs.appendFileSync(configPath, " ".repeat(limit - fs.statSync(configPath).size));
  const exact = run(root, "T-A");
  assert.equal(exact.status, 0, exact.stderr);
  assert.equal(exact.stderr, "");

  fs.appendFileSync(configPath, " ");
  const large = run(root, "T-A", "--stats-json");
  assert.equal(large.status, 0, large.stderr);
  assert.match(large.stderr, /modules\.config\.json 为 524289 字节，超过 524288 字节.*归档已结单模块/);
  assert.equal(JSON.parse(large.stdout).budget_exceeded, false);
  assert.equal(fs.statSync(configPath).size, limit + 1);
});

function sClassFixture(t, { executionMode = "interactive", manifestClass = "S", files = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "context-compile-s-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const processDir = path.join(root, "orchestrator", "process");
  fs.mkdirSync(processDir, { recursive: true });
  for (const file of ["context-compile.mjs", "context-plan.mjs", "rule-bundle.mjs", "tool-catalog.mjs"]) {
    fs.copyFileSync(path.join(HERE, file), path.join(processDir, file));
  }
  fs.writeFileSync(
    path.join(root, "orchestrator", "ARTIFACT_MANIFEST.yaml"),
    `project:\n  current_stage: "1-plan"\n\n# Scale triage\nscale_class: "${manifestClass}"\n`,
  );
  fs.writeFileSync(path.join(root, "orchestrator", "DECISION_LOG.md"), "# Decision Log\n");
  fs.writeFileSync(
    path.join(processDir, "reconcile.config.json"),
    `${JSON.stringify({
      execution_mode: executionMode,
      autonomy_level: executionMode === "autonomous" ? "L2" : "interactive",
      context_policy: { mode: "adaptive", project_packs: [] },
    }, null, 2)}\n`,
  );
  fs.writeFileSync(path.join(processDir, ".skill-version"), `version=test\nskill_dir=${SKILL}\n`);
  fs.writeFileSync(
    path.join(root, "BACKLOG.md"),
    "| ID | 任务 | 状态 | 文档 | 一句话 |\n| --- | --- | --- | --- | --- |\n| T-001 | 下单接口 | 📋 | — | 实现下单 |\n",
  );
  for (const [relative, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    fs.writeFileSync(path.join(root, relative), content);
  }
  return root;
}

test("scale_class=S without modules.config.json compiles a lean single-module Packet and exits 0", (t) => {
  const root = sClassFixture(t, { files: { "pom.xml": "<project/>\n", "PRODUCT_SPEC.md": "# Spec\n" } });
  const result = run(root, "T-001", "--stats-json");
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const stats = JSON.parse(result.stdout);
  assert.equal(stats.packet_mode, "s-single-module");
  assert.equal(stats.step, null);
  assert.equal(stats.write_set_count, 1);
  assert.equal(stats.read_set_count, 3, "PRODUCT_SPEC.md + BACKLOG.md + DECISION_LOG.md");
  assert.equal(stats.budget_exceeded, false);
  const packet = packetAt(root, "T-001");
  assert.match(packet, /S 级单模块/);
  for (const authority of ["PRODUCT_SPEC.md", "BACKLOG.md", "orchestrator/DECISION_LOG.md"]) {
    assert.ok(packet.includes(`\`${authority}\``), `packet must point to ${authority}`);
  }
  assert.match(packet, /rules\/lang\/java\.md/, "detected Java rules flow from context-plan");
  assert.doesNotMatch(packet, /rules\/lang\/(?:go|typescript|python|rust)\.md/);
  assert.match(packet, /项目语言：java（pom\.xml）/);
  assert.match(packet, /不猜测命令/, "verify stays explicit instead of a guessed default");

  const second = run(root, "T-001", "--stats-json");
  assert.equal(second.stdout, result.stdout, "S Packet stays deterministic");
});

test("S Packet marks a missing PRODUCT_SPEC.md instead of dropping the authority", (t) => {
  const root = sClassFixture(t);
  const result = run(root, "T-001");
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const packet = packetAt(root, "T-001");
  assert.match(packet, /`PRODUCT_SPEC\.md`（尚未建立/);
  assert.match(packet, /未检测到受支持语言特征/);
});

test("missing modules.config.json still fails closed for M/L and for autonomous S", async (t) => {
  await t.test("M project", (tt) => {
    const root = sClassFixture(tt, { manifestClass: "M" });
    const result = run(root, "T-001");
    assert.equal(result.status, 2);
    assert.match(result.stderr, /缺少 orchestrator\/process\/modules\.config\.json/);
  });
  await t.test("autonomous S project", (tt) => {
    const root = sClassFixture(tt, { executionMode: "autonomous" });
    const result = run(root, "T-001");
    assert.equal(result.status, 2);
    assert.match(result.stderr, /modules\.config\.json/);
  });
});
