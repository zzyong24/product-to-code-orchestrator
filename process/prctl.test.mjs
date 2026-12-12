import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  branchForTask,
  checksState,
  parseGithubRemote,
  renderPrBody,
  reviewVerdict,
  validatePrBody,
} from "./prctl.mjs";
import { COMPLETE_BODY, makePrProject, sh } from "./test-support/pr-fixture.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TASKCTL = path.join(HERE, "taskctl.mjs");
const PRCTL = path.join(HERE, "prctl.mjs");

function taskctl(project, ...args) {
  return spawnSync(process.execPath, [TASKCTL, ...args, "--backlog", path.join(project.root, "BACKLOG.md")], {
    cwd: project.root,
    env: project.env,
    encoding: "utf8",
  });
}

function prctl(project, ...args) {
  return spawnSync(process.execPath, [PRCTL, ...args, "--root", project.root], {
    cwd: project.root,
    env: project.env,
    encoding: "utf8",
  });
}

const out = (result) => `${result.stdout}\n${result.stderr}`;
const remoteFile = (project, file, ref = "main") => sh(project.root, ["--git-dir", project.remote, "show", `${ref}:${file}`]);

function writeBody(project, number, body) {
  const file = path.join(project.base, `body-${number}.md`);
  fs.writeFileSync(file, body);
  project.gh("pr", "edit", String(number), "--body-file", file);
}

function commitCode(project, name = "src/app.js") {
  fs.mkdirSync(path.join(project.root, path.dirname(name)), { recursive: true });
  fs.writeFileSync(path.join(project.root, name), "export const ok = true;\n");
  project.git("add", name);
  project.git("commit", "--quiet", "-m", "feat(T-101): 通用任务");
  project.git("push", "--quiet");
}

test("PR 描述模板：必填段、占位符与片内 review 结论", () => {
  const draft = renderPrBody({ taskId: "T-1", title: "登录", summary: "邮箱登录", doc: "[spec](a.md)" });
  const errors = validatePrBody(draft);
  assert.ok(errors.some((e) => e.includes("目标与验收") && e.includes("占位符")));
  assert.ok(errors.some((e) => e.includes("改动要点") && e.includes("为空")));
  assert.deepEqual(validatePrBody(COMPLETE_BODY("T-1")), []);
  assert.match(validatePrBody("## 目标与验收\nx\n").join("\n"), /缺少段落「## 验证」/);

  assert.deepEqual(reviewVerdict(COMPLETE_BODY()), { source: "body", verdict: "通过", blockers: 0 });
  const comments = [
    { body: "review: 通过 · blocker 0 · nit 1 · 独立", createdAt: "2026-01-01T00:00:00Z" },
    { body: "复审\nreview: 需修复 · blocker 2 · nit 0 · 独立", createdAt: "2026-01-02T00:00:00Z" },
  ];
  assert.deepEqual(reviewVerdict(COMPLETE_BODY(), comments), { source: "comment", verdict: "需修复", blockers: 2 });
  assert.equal(reviewVerdict(draft), null, "模板注释里的示例结论不算数");
});

test("git 远端地址解析为 gh 仓库标识（gh pr 调用都显式带 --repo）", () => {
  assert.equal(parseGithubRemote("git@github.com:acme/shop.git"), "acme/shop");
  assert.equal(parseGithubRemote("https://github.com/acme/shop.git"), "acme/shop");
  assert.equal(parseGithubRemote("https://github.com/acme/shop"), "acme/shop");
  assert.equal(parseGithubRemote("ssh://git@github.com/acme/shop.git"), "acme/shop");
  assert.equal(parseGithubRemote("https://token@github.com/acme/shop.git\n"), "acme/shop");
  assert.equal(parseGithubRemote("git@ghe.example.com:team/svc.git"), "ghe.example.com/team/svc");
  assert.equal(parseGithubRemote("/tmp/remote.git"), null);
});

test("检查汇总与分支命名", () => {
  assert.deepEqual(checksState([]), { total: 0, failed: [], pending: [] });
  const state = checksState([
    { __typename: "CheckRun", name: "verify", status: "COMPLETED", conclusion: "SUCCESS" },
    { __typename: "CheckRun", name: "lint", status: "IN_PROGRESS", conclusion: null },
    { __typename: "StatusContext", context: "deploy", state: "FAILURE" },
  ]);
  assert.deepEqual(state.pending, ["lint"]);
  assert.deepEqual(state.failed, ["deploy=FAILURE"]);
  assert.equal(branchForTask("T-7", "Add Login Page!"), "task/T-7-add-login-page");
  assert.equal(branchForTask("T-7", "通用任务"), "task/T-7");
});

test("完整闭环：start 开分支与草稿 PR → complete 校验后 squash 合并回 main", () => {
  const project = makePrProject();
  let result = taskctl(project, "start", "T-101");
  assert.equal(result.status, 0, out(result));
  assert.equal(project.git("branch", "--show-current"), "task/T-101");
  const backlog = fs.readFileSync(path.join(project.root, "BACKLOG.md"), "utf8");
  assert.match(backlog, /\| T-101 \| 通用任务 \| 🔨 \|.*\| #1 \|/);
  const [pr] = project.state().prs;
  assert.equal(pr.title, "T-101: 通用任务");
  assert.equal(pr.isDraft, true);
  assert.match(pr.body, /## 目标与验收[\s\S]*范围：一句话范围/);
  assert.match(remoteFile(project, "BACKLOG.md"), /\| 📋 \|/, "main 只能经 PR 改变");

  commitCode(project);
  writeBody(project, 1, COMPLETE_BODY());
  result = taskctl(project, "complete", "T-101", "--evidence", "npm test exit 0");
  assert.equal(result.status, 0, out(result));
  assert.match(out(result), /squash 合并/);
  assert.equal(project.git("branch", "--show-current"), "main");
  const merged = project.state().prs[0];
  assert.equal(merged.state, "MERGED");
  assert.equal(merged.isDraft, false);
  assert.match(remoteFile(project, "BACKLOG.md"), /\| T-101 \| 通用任务 \| ✅ \|.*\| #1 \|/);
  assert.equal(remoteFile(project, "src/app.js"), "export const ok = true;");
  const message = sh(project.root, ["log", "-1", "--format=%B", "main"]);
  assert.match(message, /^T-101: 通用任务 \(#1\)/);
  assert.match(message, /## 验证/, "PR 描述随 squash 进入 git log");
  const events = fs
    .readFileSync(path.join(project.root, "orchestrator", "events.ndjson"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(events.map((e) => e.action), ["start", "pr_opened", "complete"]);
  assert.equal(events[0].branch, "task/T-101");
  assert.equal(events[2].pr, 1);
  assert.match(events[2].review, /通过 · blocker 0/);
});

test("未接线 PR 交付、缺 PR 列或已有进行中 PR 时拒绝开工且不改文件", () => {
  const unwired = makePrProject({ prDelivery: null });
  let result = taskctl(unwired, "start", "T-101");
  assert.equal(result.status, 1);
  assert.match(out(result), /未接线 PR 交付|prctl\.mjs bootstrap/);
  assert.equal(unwired.git("branch", "--show-current"), "main");
  assert.match(fs.readFileSync(path.join(unwired.root, "BACKLOG.md"), "utf8"), /📋/);

  const noColumn = makePrProject({
    header: "| ID | 任务 | 状态 | 文档 | 审核 | 验收 | 一句话 |",
    rows: ["| T-101 | 通用任务 | 📋 | — | — | — | x |"],
  });
  result = taskctl(noColumn, "start", "T-101");
  assert.equal(result.status, 1);
  assert.match(out(result), /add-pr-column/);
  result = prctl(noColumn, "add-pr-column");
  assert.equal(result.status, 0, out(result));
  assert.match(fs.readFileSync(path.join(noColumn.root, "BACKLOG.md"), "utf8"), /\| 验收 \| PR \| 一句话 \|[\s\S]*\| — \| — \| x \|/);

  const busy = makePrProject();
  busy.setState({ prs: [{ number: 9, title: "T-101: 通用任务", headRefName: "task/T-101", baseRefName: "main", state: "OPEN", isDraft: true, url: "https://github.com/fake-owner/project/pull/9", body: "", comments: [] }] });
  result = taskctl(busy, "start", "T-101");
  assert.equal(result.status, 1);
  assert.match(out(result), /已有进行中的 PR #9/);
  assert.equal(busy.git("branch", "--show-current"), "main");
});

test("PR 描述未补齐或最新 review 要求修复时拒绝完成", () => {
  const project = makePrProject();
  assert.equal(taskctl(project, "start", "T-101").status, 0);
  commitCode(project);
  let result = taskctl(project, "complete", "T-101", "--evidence", "x");
  assert.equal(result.status, 1);
  assert.match(out(result), /描述未达交付标准[\s\S]*改动要点/);

  writeBody(project, 1, COMPLETE_BODY());
  project.gh("pr", "comment", "1", "--body", "独立复审\nreview: 需修复 · blocker 1 · nit 0 · 独立");
  result = taskctl(project, "complete", "T-101", "--evidence", "x");
  assert.equal(result.status, 1);
  assert.match(out(result), /需修复 · blocker 1/);
  assert.equal(project.state().prs[0].state, "OPEN");
  assert.match(fs.readFileSync(path.join(project.root, "BACKLOG.md"), "utf8"), /🔨/);
});

test("CI 失败时提交 ✅→🔨 回退，修复后重新 complete 才合并；没有任何检查也不放行", () => {
  const project = makePrProject({ checks: "failure" });
  assert.equal(taskctl(project, "start", "T-101").status, 0);
  commitCode(project);
  writeBody(project, 1, COMPLETE_BODY());
  let result = taskctl(project, "complete", "T-101", "--evidence", "x");
  assert.equal(result.status, 1);
  assert.match(out(result), /CI 检查失败: verify=FAILURE[\s\S]*退回 🔨/);
  assert.equal(project.state().prs[0].state, "OPEN");
  assert.match(remoteFile(project, "BACKLOG.md", "task/T-101"), /\| 🔨 \|/);
  const events = fs.readFileSync(path.join(project.root, "orchestrator", "events.ndjson"), "utf8");
  assert.match(events, /"action":"merge_blocked"/);

  project.setState({ checks: "none" });
  result = taskctl(project, "complete", "T-101", "--evidence", "x");
  assert.equal(result.status, 1);
  assert.match(out(result), /没有任何 CI 检查/);

  project.setState({ checks: "success" });
  result = taskctl(project, "complete", "T-101", "--evidence", "x");
  assert.equal(result.status, 0, out(result));
  assert.equal(project.state().prs[0].state, "MERGED");
  assert.match(remoteFile(project, "BACKLOG.md"), /\| ✅ \|/);
});

test("开 PR 中途失败后在任务分支上重跑 start 只补开 PR", () => {
  const project = makePrProject();
  project.setState({ create_fails: "GraphQL: rate limited" });
  let result = taskctl(project, "start", "T-101");
  assert.equal(result.status, 1);
  assert.match(out(result), /rate limited/);
  assert.equal(project.git("branch", "--show-current"), "task/T-101");
  assert.equal(project.state().prs.length, 0);

  project.setState({ create_fails: null });
  result = taskctl(project, "start", "T-101");
  assert.equal(result.status, 0, out(result));
  assert.equal(project.state().prs.length, 1);
  assert.match(fs.readFileSync(path.join(project.root, "BACKLOG.md"), "utf8"), /🔨.*#1/);
});

test("不在基线上开工、不在任务分支上完成都会被拒绝", () => {
  const project = makePrProject({
    rows: ["| T-101 | 通用任务 | 📋 | — | — | — | — | x |", "| T-102 | 第二项 | 🔨 | — | — | — | — | y |"],
  });
  project.git("switch", "--quiet", "-c", "scratch");
  let result = taskctl(project, "start", "T-101");
  assert.equal(result.status, 1);
  assert.match(out(result), /必须从 main 出发/);
  result = taskctl(project, "complete", "T-102", "--evidence", "x");
  assert.equal(result.status, 1);
  assert.match(out(result), /必须在任务分支/);
});

test("并行整合：已合并 PR 才能在基线上写 ✅，控制面经 control-sync PR 合入", () => {
  const project = makePrProject({
    rows: ["| T-102 | 并行任务 | 🔨 | — | — | — | — | y |"],
  });
  project.git("switch", "--quiet", "-c", "task/T-102-parallel");
  fs.writeFileSync(path.join(project.root, "worker.js"), "1\n");
  project.git("add", "worker.js");
  project.git("commit", "--quiet", "-m", "feat(T-102): worker");
  project.git("switch", "--quiet", "main");
  const body = path.join(project.base, "candidate.md");
  fs.writeFileSync(body, COMPLETE_BODY("T-102"));

  let result = taskctl(project, "complete", "T-102", "--pr", "1", "--evidence", "x");
  assert.equal(result.status, 1, "PR 还不存在");

  result = prctl(project, "land-candidate", "--task", "T-102", "--branch", "task/T-102-parallel", "--body-file", body);
  assert.equal(result.status, 0, out(result));
  assert.equal(remoteFile(project, "worker.js"), "1");

  result = taskctl(project, "complete", "T-102", "--pr", "1", "--evidence", "merged via land-candidate");
  assert.equal(result.status, 0, out(result));
  assert.match(out(result), /control-sync/);
  assert.match(remoteFile(project, "BACKLOG.md"), /\| 🔨 \|/, "控制面尚未同步");

  result = prctl(project, "control-sync", "--message", "T-102 完成");
  assert.equal(result.status, 0, out(result));
  assert.match(remoteFile(project, "BACKLOG.md"), /\| T-102 \| 并行任务 \| ✅ \|.*\| #1 \|/);
  assert.equal(project.git("branch", "--show-current"), "main");

  fs.writeFileSync(path.join(project.root, "stray.js"), "x\n");
  result = prctl(project, "control-sync");
  assert.equal(result.status, 1);
  assert.match(out(result), /不属于控制面[\s\S]*stray\.js/);
});

test("bootstrap：需要显式授权；无远端时建私有仓并首次发布，记录 DEC 与 pr_delivery", () => {
  const project = makePrProject({ prDelivery: null, decisionLog: "# Decision Log\n", withRemote: false });
  let result = prctl(project, "bootstrap");
  assert.equal(result.status, 2);
  assert.match(out(result), /--authorize/);

  fs.writeFileSync(path.join(project.root, "orchestrator", "ARTIFACT_MANIFEST.yaml"), 'project:\n  updated_at: "2000-01-01"\n');
  project.git("add", "-A");
  project.git("commit", "--quiet", "-m", "manifest");
  result = prctl(project, "bootstrap", "--authorize", "--name", "demo");
  assert.equal(result.status, 0, out(result));
  const manifestDate = fs.readFileSync(path.join(project.root, "orchestrator", "ARTIFACT_MANIFEST.yaml"), "utf8").match(/updated_at: "(.+)"/)[1];
  const decisionDate = fs.readFileSync(path.join(project.root, "orchestrator", "DECISION_LOG.md"), "utf8").match(/Date: (\S+)/)[1];
  assert.ok(manifestDate >= decisionDate, `manifest ${manifestDate} 不得早于 DEC ${decisionDate}`);
  const now = new Date();
  assert.equal(decisionDate, `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`, "DEC 用本地日期");
  const config = JSON.parse(fs.readFileSync(path.join(project.root, "orchestrator", "process", "reconcile.config.json"), "utf8"));
  assert.equal(config.pr_delivery.policy, "required");
  assert.equal(config.pr_delivery.authorization, "DEC-001");
  const log = fs.readFileSync(path.join(project.root, "orchestrator", "DECISION_LOG.md"), "utf8");
  assert.match(log, /ID: DEC-001[\s\S]*Type: authorization[\s\S]*force push[\s\S]*Status: active/);
  assert.match(remoteFile(project, "orchestrator/process/reconcile.config.json"), /pr_delivery/);
  assert.equal(project.state().repo.nameWithOwner, "fake-owner/demo");

  result = prctl(project, "bootstrap", "--authorize");
  assert.equal(result.status, 0, out(result));
  assert.equal((fs.readFileSync(path.join(project.root, "orchestrator", "DECISION_LOG.md"), "utf8").match(/ID: DEC-/g) ?? []).length, 1, "重跑复用已有授权");
});

test("bootstrap：已有远端但没有推送权限时停下，不写授权", () => {
  const project = makePrProject({ prDelivery: null, decisionLog: "# Decision Log\n" });
  project.setState({ repo: { nameWithOwner: "someone/else", viewerPermission: "READ", defaultBranch: "main" } });
  const result = prctl(project, "bootstrap", "--authorize");
  assert.equal(result.status, 4);
  assert.match(out(result), /READ[\s\S]*停下请用户决定/);
  assert.doesNotMatch(fs.readFileSync(path.join(project.root, "orchestrator", "DECISION_LOG.md"), "utf8"), /DEC-/);
});
