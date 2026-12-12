// 测试夹具：一个已接线 PR 交付的最小项目 + 本地 bare 远端 + fake gh。
// 只供 skill 自测使用；init-project.sh 不把 test-support/ 拷进项目。

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FAKE_GH = path.join(HERE, "fake-gh.mjs");

export const PR_DELIVERY = {
  policy: "required",
  remote: "origin",
  base_branch: "main",
  authorization: "DEC-001",
  require_checks: true,
  checks_timeout_seconds: 5,
  checks_grace_seconds: 0,
  poll_seconds: 0,
};

export const AUTH_DECISION = [
  "# Decision Log",
  "",
  "```text",
  "ID: DEC-001",
  "Type: authorization",
  "Decision: test PR delivery authorization",
  "Source: process/prctl.mjs bootstrap",
  "Status: active",
  "```",
  "",
].join("\n");

export const COMPLETE_BODY = (taskId = "T-101") =>
  [
    `<!-- orchestrator:pr-body v1 task=${taskId} -->`,
    "## 目标与验收",
    `- 任务：${taskId} 通用任务`,
    "- 验收：接口返回 200 且写后可读回",
    "",
    "## 改动要点",
    "- src/app.js：新增处理函数",
    "",
    "## 取舍与决定",
    "无",
    "",
    "## 验证",
    "- `npm test` exit 0",
    "",
    "## 片内 review",
    "无发现（已核对 1-7）",
    "review: 通过 · blocker 0 · nit 0 · 自查",
    "",
    "## 遗留与下一步",
    "无",
    "",
  ].join("\n");

export function gitEnv(extra = {}) {
  return {
    ...process.env,
    GIT_AUTHOR_NAME: "fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    ...extra,
  };
}

export function sh(cwd, args, env = gitEnv()) {
  return execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

// root：项目目录（已提交、已推送 main）。env：taskctl / prctl 子进程应使用的环境。
export function makePrProject({
  rows = ["| T-101 | 通用任务 | 📋 | — | — | — | — | 一句话范围 |"],
  header = "| ID | 任务 | 状态 | 文档 | 审核 | 验收 | PR | 一句话 |",
  config = {},
  prDelivery = PR_DELIVERY,
  decisionLog = AUTH_DECISION,
  checks = "success",
  withRemote = true,
} = {}) {
  const base = mkdtempSync(path.join(os.tmpdir(), "pr fixture-"));
  const root = path.join(base, "project");
  const remote = path.join(base, "remote.git");
  mkdirSync(path.join(root, "orchestrator", "process"), { recursive: true });
  const separator = `|${header.split("|").slice(1, -1).map(() => "---").join("|")}|`;
  writeFileSync(path.join(root, "BACKLOG.md"), [header, separator, ...rows, ""].join("\n"));
  writeFileSync(
    path.join(root, "orchestrator", "process", "reconcile.config.json"),
    `${JSON.stringify({ receipt_policy: "required", delivery_phase: "buildout", research_verify_commands: {}, ...config, ...(prDelivery ? { pr_delivery: prDelivery } : {}) }, null, 2)}\n`,
  );
  if (decisionLog !== null) writeFileSync(path.join(root, "orchestrator", "DECISION_LOG.md"), decisionLog);
  writeFileSync(path.join(root, ".gitattributes"), "orchestrator/events.ndjson merge=union\n");
  sh(root, ["init", "--quiet", "-b", "main"]);
  sh(root, ["add", "-A"]);
  sh(root, ["commit", "--quiet", "-m", "fixture"]);
  if (withRemote) {
    sh(base, ["init", "--quiet", "--bare", remote]);
    sh(root, ["remote", "add", "origin", remote]);
    sh(root, ["push", "--quiet", "-u", "origin", "main"]);
  }
  const statePath = path.join(base, "fake-gh-state.json");
  writeFileSync(
    statePath,
    `${JSON.stringify({ remote, checks, prs: [], next: 1, repo: withRemote ? { nameWithOwner: "fake-owner/project", viewerPermission: "ADMIN", defaultBranch: "main" } : null }, null, 2)}\n`,
  );
  chmodSync(FAKE_GH, 0o755);
  const env = gitEnv({ ORCH_GH_BIN: FAKE_GH, FAKE_GH_STATE: statePath });
  return {
    base,
    root,
    remote,
    env,
    statePath,
    state: () => JSON.parse(readFileSync(statePath, "utf8")),
    setState: (patch) => {
      const next = { ...JSON.parse(readFileSync(statePath, "utf8")), ...patch };
      writeFileSync(statePath, `${JSON.stringify(next, null, 2)}\n`);
    },
    git: (...args) => sh(root, args),
    gh: (...args) => execFileSync(FAKE_GH, args, { cwd: root, env, encoding: "utf8" }),
  };
}

// 给已有提交的夹具仓库接线 PR 交付：写 pr_delivery 与授权 DEC、建 bare 远端并推送 main，
// 再从 main 切出任务分支并开一个描述已补齐的 PR。返回子进程环境（含 fake gh）。
export function wireExistingRepo(root, { taskId, title = taskId, body = COMPLETE_BODY(taskId), checks = "success", openPr = true } = {}) {
  const configPath = path.join(root, "orchestrator", "process", "reconcile.config.json");
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  writeFileSync(configPath, `${JSON.stringify({ ...config, pr_delivery: PR_DELIVERY }, null, 2)}\n`);
  writeFileSync(path.join(root, "orchestrator", "DECISION_LOG.md"), AUTH_DECISION);
  sh(root, ["add", "orchestrator/process/reconcile.config.json", "orchestrator/DECISION_LOG.md"]);
  sh(root, ["commit", "--quiet", "-m", "wire PR delivery"]);
  const base = mkdtempSync(path.join(os.tmpdir(), "pr remote-"));
  const remote = path.join(base, "remote.git");
  sh(base, ["init", "--quiet", "--bare", remote]);
  sh(root, ["remote", "add", "origin", remote]);
  sh(root, ["push", "--quiet", "-u", "origin", "HEAD:refs/heads/main"]);
  const statePath = path.join(base, "fake-gh-state.json");
  writeFileSync(
    statePath,
    `${JSON.stringify({ remote, checks, prs: [], next: 1, repo: { nameWithOwner: "fake-owner/project", viewerPermission: "ADMIN", defaultBranch: "main" } }, null, 2)}\n`,
  );
  chmodSync(FAKE_GH, 0o755);
  const env = gitEnv({ ORCH_GH_BIN: FAKE_GH, FAKE_GH_STATE: statePath });
  if (!openPr) return env;
  const branch = `task/${taskId}`;
  sh(root, ["switch", "--quiet", "-c", branch]);
  sh(root, ["push", "--quiet", "-u", "origin", branch]);
  const bodyFile = path.join(base, "body.md");
  writeFileSync(bodyFile, body);
  execFileSync(FAKE_GH, ["pr", "create", "--base", "main", "--head", branch, "--title", `${taskId}: ${title}`, "--body-file", bodyFile], {
    cwd: root,
    env,
    encoding: "utf8",
  });
  return env;
}
