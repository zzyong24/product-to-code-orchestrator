#!/usr/bin/env node
// prctl.mjs — 任务 PR 交付的程序化入口（库 + CLI）。
//
// 每个看板任务都经一个 task/<T-id> 分支和一个 GitHub PR 交付：PR 是任务的交付载体，
// 也是跨会话、跨代理传递上下文的通道（目标、取舍、验证、片内 review、遗留）。
// taskctl.mjs 在 start / resume / complete / block 时调用这里的函数；本文件的 CLI
// 负责一次性接线（bootstrap）、只读查询（preflight / related / status / body）、
// 看板迁移（add-pr-column）以及并行整合（land-candidate / control-sync）。
//
// 用法（vendored 到 <project>/orchestrator/process/ 后）：
//   node orchestrator/process/prctl.mjs bootstrap --authorize [--name <repo>] [--owner <owner>] [--include-dirty]
//   node orchestrator/process/prctl.mjs preflight [--json]
//   node orchestrator/process/prctl.mjs body [<T-id>]                # 打印 PR 描述模板
//   node orchestrator/process/prctl.mjs check-body --file <md>        # 校验 PR 描述必填段
//   node orchestrator/process/prctl.mjs related <T-id> [--deps T-001,T-002] [--limit 5] [--json]
//   node orchestrator/process/prctl.mjs status [--json]
//   node orchestrator/process/prctl.mjs add-pr-column
//   node orchestrator/process/prctl.mjs land-candidate --task <T-id> --branch <branch> --body-file <md>
//   node orchestrator/process/prctl.mjs control-sync [--message "<一句话>"]
//
// 外部工具：git、GitHub CLI（gh，已登录且对仓库有 WRITE 及以上权限）。
// ORCH_GH_BIN 可指向兼容 gh 的可执行文件（测试替身或企业封装）。
// 零 npm 依赖；子进程一律 execFile 传参，不经 shell。

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const HERE = path.dirname(SELF);

export const TASK_BRANCH_PREFIX = "task/";
export const CONTROL_BRANCH_PREFIX = "chore/";
export const PR_BODY_MARKER = "orchestrator:pr-body v1";
export const REQUIRED_SECTIONS = ["目标与验收", "改动要点", "取舍与决定", "验证", "片内 review", "遗留与下一步"];
const WRITE_PERMISSIONS = new Set(["ADMIN", "MAINTAIN", "WRITE"]);
const CONTROL_PATHS = ["BACKLOG.md", "BACKLOG-details.md", "PRODUCT_VOCABULARY.md", "orchestrator/"];
const SCAFFOLD_PATHS = [
  ...CONTROL_PATHS,
  ".claude/",
  ".codex/",
  ".github/workflows/",
  "AGENTS.md",
  "PRODUCT_SPEC.md",
  "PROJECT_CONTEXT.md",
  "docs/",
  ".gitignore",
  ".gitattributes",
];

export class PrError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

// ── 子进程 ────────────────────────────────────────────────────────────────
function exec(bin, args, { cwd, allowFail = false, input } = {}) {
  const result = spawnSync(bin, args, {
    cwd,
    encoding: "utf8",
    input,
    env: process.env,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) {
    if (allowFail) return { status: 127, stdout: "", stderr: result.error.message };
    throw new PrError(`${path.basename(bin)} 无法执行: ${result.error.message}`, 4);
  }
  if (result.status !== 0 && !allowFail) {
    const detail = (result.stderr || result.stdout || "").trim().split("\n").slice(-6).join("\n");
    throw new PrError(`${path.basename(bin)} ${args.slice(0, 3).join(" ")} 失败 (exit ${result.status}):\n${detail}`);
  }
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

export const ghBin = () => process.env.ORCH_GH_BIN || "gh";
export const git = (root, args, options = {}) => exec("git", args, { cwd: root, ...options });
export const gh = (root, args, options = {}) => exec(ghBin(), args, { cwd: root, ...options });
const gitOut = (root, args) => git(root, args).stdout.trim();
const ghJson = (root, args) => {
  const { stdout } = gh(root, args);
  try {
    return JSON.parse(stdout || "null");
  } catch (error) {
    throw new PrError(`gh 返回的 JSON 无法解析: ${error.message}`);
  }
};

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function atomicWrite(file, content) {
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, content);
  renameSync(tmp, file);
}

// ── 配置与授权 ──────────────────────────────────────────────────────────────
const configFile = (root) => path.join(root, "orchestrator", "process", "reconcile.config.json");

function readReconcile(root) {
  const file = configFile(root);
  if (!existsSync(file)) return {};
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("顶层必须是 object");
    return value;
  } catch (error) {
    throw new PrError(`reconcile.config.json 无法安全读取: ${error.message}`);
  }
}

// 返回 null 表示项目尚未接线 PR 交付；接线后字段齐全且已校验。
export function readPrConfig(root) {
  const reconcile = readReconcile(root);
  const raw = reconcile.pr_delivery;
  if (raw === undefined) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new PrError("pr_delivery 必须是 object");
  if (raw.policy !== "required") throw new PrError(`pr_delivery.policy 只接受 "required"，收到 ${JSON.stringify(raw.policy)}`);
  const config = {
    policy: "required",
    remote: raw.remote ?? "origin",
    base_branch: raw.base_branch ?? reconcile.work_branch ?? "main",
    authorization: raw.authorization,
    require_checks: raw.require_checks ?? true,
    checks_waiver: raw.checks_waiver ?? null,
    checks_timeout_seconds: raw.checks_timeout_seconds ?? 1800,
    checks_grace_seconds: raw.checks_grace_seconds ?? 120,
    poll_seconds: raw.poll_seconds ?? 15,
  };
  for (const key of ["remote", "base_branch"]) {
    if (typeof config[key] !== "string" || !/^[A-Za-z0-9._/-]+$/.test(config[key])) {
      throw new PrError(`pr_delivery.${key} 不合法: ${JSON.stringify(config[key])}`);
    }
  }
  if (typeof config.authorization !== "string" || !/^DEC-\d+$/.test(config.authorization)) {
    throw new PrError("pr_delivery.authorization 必须是 DEC 编号（prctl bootstrap --authorize 记录）");
  }
  if (typeof config.require_checks !== "boolean") throw new PrError("pr_delivery.require_checks 必须是 boolean");
  if (!config.require_checks && !(typeof config.checks_waiver === "string" && /^DEC-\d+$/.test(config.checks_waiver))) {
    throw new PrError("pr_delivery.require_checks=false 必须用 checks_waiver 指向一条 active DEC");
  }
  for (const key of ["checks_timeout_seconds", "checks_grace_seconds", "poll_seconds"]) {
    if (!Number.isFinite(config[key]) || config[key] < 0) throw new PrError(`pr_delivery.${key} 必须是非负数`);
  }
  return config;
}

function decisionBlocks(root) {
  const file = path.join(root, "orchestrator", "DECISION_LOG.md");
  if (!existsSync(file)) return [];
  const text = readFileSync(file, "utf8");
  return [...text.matchAll(/```text\n([\s\S]*?)```/g)].map((match) => match[1]);
}

export function activeDecision(root, id) {
  return decisionBlocks(root).find(
    (block) => new RegExp(`^ID:\\s*${id}\\s*$`, "m").test(block) && /^Status:\s*active\s*$/m.test(block),
  );
}

// 与 init-project.sh 的 `date +%F` 一致：用本地日期，不用 UTC。
function localDate(now = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

// reconcile 要求清单 updated_at 不早于最新 DEC；记录新 DEC 时同步推进。
function bumpManifestDate(root, today) {
  const file = path.join(root, "orchestrator", "ARTIFACT_MANIFEST.yaml");
  if (!existsSync(file)) return;
  const text = readFileSync(file, "utf8");
  const next = text.replace(/^(\s*updated_at:\s*["']?)(\d{4}-\d{2}-\d{2})(["']?\s*)$/m, (all, head, date, tail) =>
    date < today ? `${head}${today}${tail}` : all,
  );
  if (next !== text) atomicWrite(file, next);
}

function nextDecisionId(root) {
  const ids = decisionBlocks(root)
    .map((block) => block.match(/^ID:\s*DEC-(\d+)\s*$/m)?.[1])
    .filter(Boolean)
    .map(Number);
  const next = ids.length ? Math.max(...ids) + 1 : 1;
  return `DEC-${String(next).padStart(3, "0")}`;
}

// ── 仓库状态 ────────────────────────────────────────────────────────────────
export function currentBranch(root) {
  return gitOut(root, ["branch", "--show-current"]);
}

export function headSha(root, ref = "HEAD") {
  return gitOut(root, ["rev-parse", "--verify", `${ref}^{commit}`]);
}

// porcelain -z：返回改动路径（含未跟踪）。被 ignore 的路径不会出现。
export function dirtyPaths(root) {
  const out = git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]).stdout;
  const entries = out.split("\0").filter(Boolean);
  const paths = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const code = entry.slice(0, 2);
    paths.push(entry.slice(3));
    if (code.includes("R") || code.includes("C")) i++; // rename/copy 的原路径
  }
  return paths;
}

// 已跟踪文件的改动（含暂存）；未跟踪文件不算——证据报告在完成时才随 ✅ 提交。
export function trackedChanges(root) {
  const out = git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=no"]).stdout;
  const entries = out.split("\0").filter(Boolean);
  const paths = [];
  for (let i = 0; i < entries.length; i++) {
    const code = entries[i].slice(0, 2);
    paths.push(entries[i].slice(3));
    if (code.includes("R") || code.includes("C")) i++;
  }
  return paths;
}

const underAny = (relative, prefixes) =>
  prefixes.some((prefix) => (prefix.endsWith("/") ? relative.startsWith(prefix) : relative === prefix));

export const isControlPath = (relative) => underAny(relative, CONTROL_PATHS);

export function isTaskBranch(branch, taskId) {
  return branch === `${TASK_BRANCH_PREFIX}${taskId}` || branch.startsWith(`${TASK_BRANCH_PREFIX}${taskId}-`);
}

export function branchForTask(taskId, title = "") {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug ? `${TASK_BRANCH_PREFIX}${taskId}-${slug}` : `${TASK_BRANCH_PREFIX}${taskId}`;
}

const prTitlePrefix = (taskId) => `${taskId}:`;
export const prTitle = (taskId, title) => `${taskId}: ${title || taskId}`;

// ── 远端与权限 ──────────────────────────────────────────────────────────────
// git 远端地址 → gh 的仓库标识：github.com 写 OWNER/REPO，其他主机写 HOST/OWNER/REPO。
// 支持 https://、ssh://、git:// 与 scp 形式（git@host:owner/repo.git）；无法识别返回 null。
export function parseGithubRemote(url) {
  const value = String(url ?? "").trim();
  const match =
    value.match(/^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/) ??
    value.match(/^(?:[^@/]+@)?([^:/]+):([^/]+)\/([^/]+?)(?:\.git)?$/);
  if (!match) return null;
  const [, host, owner, repo] = match;
  return host === "github.com" ? `${owner}/${repo}` : `${host}/${owner}/${repo}`;
}

// 每个 gh pr 调用都显式带 --repo：多远端仓库里 gh 不会再猜或在非交互环境中停下。
const slugCache = new Map();
export function repoSlug(root, remote) {
  let name = remote;
  if (!name) {
    try {
      name = readPrConfig(root)?.remote ?? "origin";
    } catch {
      name = "origin";
    }
  }
  const key = `${root}\0${name}`;
  if (!slugCache.has(key)) {
    const url = git(root, ["remote", "get-url", name], { allowFail: true });
    if (url.status !== 0) {
      throw new PrError(`git remote ${name} 不存在；先运行 prctl.mjs bootstrap --authorize 绑定 GitHub 仓库`, 4);
    }
    slugCache.set(key, parseGithubRemote(url.stdout) ?? url.stdout.trim());
  }
  return slugCache.get(key);
}
const ghPr = (root, args, options) => gh(root, [...args, "--repo", repoSlug(root)], options);
const ghPrJson = (root, args) => ghJson(root, [...args, "--repo", repoSlug(root)]);

export function remoteRepo(root, config) {
  const slug = repoSlug(root, config.remote);
  const repo = ghJson(root, ["repo", "view", slug, "--json", "nameWithOwner,viewerPermission,defaultBranchRef"]);
  if (!repo?.nameWithOwner) throw new PrError(`remote ${config.remote} 不是可访问的 GitHub 仓库`, 4);
  return repo;
}

// taskctl 每次 start / resume / complete 前调用：PR 交付已接线、授权有效、gh 可用且可推送。
export function preflight(root, { online = true } = {}) {
  const config = readPrConfig(root);
  if (!config) {
    throw new PrError(
      "项目未接线 PR 交付（reconcile.config.json 缺 pr_delivery）；每个任务必须经 PR 交付。" +
        "先运行 node orchestrator/process/prctl.mjs bootstrap --authorize",
      4,
    );
  }
  if (!activeDecision(root, config.authorization)) {
    throw new PrError(`pr_delivery.authorization=${config.authorization} 在 DECISION_LOG.md 中不存在或不是 active`, 4);
  }
  if (!config.require_checks && !activeDecision(root, config.checks_waiver)) {
    throw new PrError(`pr_delivery.checks_waiver=${config.checks_waiver} 在 DECISION_LOG.md 中不存在或不是 active`, 4);
  }
  if (git(root, ["rev-parse", "--git-dir"], { allowFail: true }).status !== 0) {
    throw new PrError("项目不是 git 仓库", 4);
  }
  let repo = null;
  if (online) {
    repo = remoteRepo(root, config);
    if (!WRITE_PERMISSIONS.has(repo.viewerPermission)) {
      throw new PrError(
        `当前 gh 账号对 ${repo.nameWithOwner} 的权限是 ${repo.viewerPermission || "(none)"}，不能推送任务分支；请用户授予 WRITE 权限或改用可推送的仓库`,
        4,
      );
    }
  }
  return { config, repo };
}

// ── PR 描述 ─────────────────────────────────────────────────────────────────
export function renderPrBody({ taskId = "<T-id>", title = "<任务标题>", summary = "", doc = "" } = {}) {
  const docLine = doc && doc !== "—" ? doc : "无";
  const scope = summary && summary !== "—" ? summary : "<填写：本片范围>";
  return [
    `<!-- ${PR_BODY_MARKER} task=${taskId} -->`,
    "## 目标与验收",
    `- 任务：${taskId} ${title}`,
    `- 范围：${scope}`,
    `- 规格：${docLine}`,
    "- 验收：<填写：逐条列出本片验收条款>",
    "",
    "## 改动要点",
    "<!-- 按模块或文件写改了什么、为什么；接手的人只读这一段也能找到代码 -->",
    "",
    "## 取舍与决定",
    "<!-- 关键取舍与放弃的方案；涉及 DECISION_LOG 时写 DEC 编号；没有就写“无” -->",
    "",
    "## 验证",
    "<!-- 真实执行的命令与结果（退出码、关键输出）；UI 任务附旅程报告路径 -->",
    "",
    "## 片内 review",
    "<!-- prompts/slice-review.md 的输出；最后一行：review: <通过|需修复> · blocker <N> · nit <M> · <独立|自查> -->",
    "",
    "## 遗留与下一步",
    "<!-- 已知风险、未做部分、后续任务；没有就写“无” -->",
    "",
  ].join("\n");
}

function sectionsOf(body) {
  const sections = new Map();
  let current = null;
  for (const line of (body ?? "").split("\n")) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      current = heading[1];
      sections.set(current, []);
    } else if (current) sections.get(current).push(line);
  }
  return new Map([...sections].map(([key, lines]) => [key, lines.join("\n")]));
}

const stripComments = (text) => text.replace(/<!--[\s\S]*?-->/g, "");

export function validatePrBody(body) {
  const errors = [];
  const sections = sectionsOf(body);
  for (const name of REQUIRED_SECTIONS) {
    if (!sections.has(name)) {
      errors.push(`缺少段落「## ${name}」`);
      continue;
    }
    const content = stripComments(sections.get(name)).trim();
    if (!content) errors.push(`段落「${name}」为空`);
    else if (/<填写[^>\n]*>/.test(content)) errors.push(`段落「${name}」仍有未填写的占位符`);
  }
  return errors;
}

const REVIEW_LINE = /review:\s*(通过|需修复)\s*·\s*blocker\s*(\d+)/g;

// 片内 review 结论：评论里最新的一条优先，其次是 PR 描述的「片内 review」段。
export function reviewVerdict(body, comments = []) {
  const lastIn = (text) => {
    const hits = [...stripComments(text ?? "").matchAll(REVIEW_LINE)];
    return hits.length ? hits.at(-1) : null;
  };
  const ordered = [...comments].sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")));
  for (const comment of ordered.reverse()) {
    const hit = lastIn(comment.body);
    if (hit) return { source: "comment", verdict: hit[1], blockers: Number(hit[2]) };
  }
  const hit = lastIn(sectionsOf(body).get("片内 review"));
  return hit ? { source: "body", verdict: hit[1], blockers: Number(hit[2]) } : null;
}

// ── PR 查询 ─────────────────────────────────────────────────────────────────
const PR_FIELDS = "number,title,url,state,isDraft,headRefName,headRefOid,baseRefName,body";

export function openTaskPrs(root, taskId) {
  const prs = ghPrJson(root, ["pr", "list", "--state", "open", "--limit", "200", "--json", PR_FIELDS]) ?? [];
  return prs.filter((pr) => isTaskBranch(pr.headRefName ?? "", taskId) || (pr.title ?? "").startsWith(prTitlePrefix(taskId)));
}

export function viewPr(root, selector) {
  return ghPrJson(root, [
    "pr",
    "view",
    String(selector),
    "--json",
    `${PR_FIELDS},comments,statusCheckRollup,mergeable,mergeCommit`,
  ]);
}

export function checksState(rollup = []) {
  const items = Array.isArray(rollup) ? rollup : [];
  const failed = [];
  const pending = [];
  for (const item of items) {
    const name = item.name || item.context || "(check)";
    if (item.__typename === "StatusContext" || ("state" in item && !("status" in item))) {
      if (["PENDING", "EXPECTED"].includes(item.state)) pending.push(name);
      else if (item.state !== "SUCCESS") failed.push(`${name}=${item.state}`);
      continue;
    }
    if (item.status !== "COMPLETED") pending.push(name);
    else if (!["SUCCESS", "NEUTRAL", "SKIPPED"].includes(item.conclusion)) failed.push(`${name}=${item.conclusion}`);
  }
  return { total: items.length, failed, pending };
}

// 等 PR 头指向 expectedSha 且检查全部结束。返回 { ok, reason, checks }。
export function waitForChecks(root, config, number, expectedSha, log = () => {}) {
  const started = Date.now();
  const deadline = started + config.checks_timeout_seconds * 1000;
  let lastNote = "";
  for (;;) {
    const pr = viewPr(root, number);
    const elapsed = (Date.now() - started) / 1000;
    if (pr.headRefOid !== expectedSha) {
      lastNote = `PR 头 ${String(pr.headRefOid).slice(0, 7)} 尚未更新到 ${expectedSha.slice(0, 7)}`;
    } else {
      const state = checksState(pr.statusCheckRollup);
      if (state.failed.length) return { ok: false, reason: `CI 检查失败: ${state.failed.join(", ")}`, checks: state };
      if (state.total === 0) {
        if (!config.require_checks) return { ok: true, reason: "checks waived", checks: state };
        if (elapsed >= config.checks_grace_seconds) {
          return {
            ok: false,
            reason: "PR 没有任何 CI 检查；接入 CI（init-project.sh --update --ci github）后重试，或由用户记录 checks_waiver",
            checks: state,
          };
        }
        lastNote = "等待 CI 检查出现";
      } else if (!state.pending.length) {
        return { ok: true, reason: `${state.total} 项检查通过`, checks: state };
      } else lastNote = `等待 ${state.pending.length} 项检查: ${state.pending.slice(0, 5).join(", ")}`;
    }
    if (Date.now() >= deadline) return { ok: false, reason: `等待超时（${config.checks_timeout_seconds}s）：${lastNote}` };
    log(`· ${lastNote}`);
    sleep(Math.max(1, config.poll_seconds) * 1000);
  }
}

// ── 分支动作 ────────────────────────────────────────────────────────────────
function fetchBase(root, config) {
  git(root, ["fetch", "--quiet", config.remote, config.base_branch]);
  return headSha(root, `${config.remote}/${config.base_branch}`);
}

// taskctl start：在最新的基线分支上切出任务分支。只在工作区干净时执行。
export function prepareStartBranch(root, config, taskId, title) {
  const branch = currentBranch(root);
  if (branch !== config.base_branch) {
    throw new PrError(`开新任务必须从 ${config.base_branch} 出发；当前在 ${branch || "(detached)"}。先完成或搁置当前任务的 PR`);
  }
  const dirty = trackedChanges(root);
  if (dirty.length) throw new PrError(`工作区有未提交改动，不能开新任务分支：\n  ${dirty.slice(0, 10).join("\n  ")}`);
  const existing = openTaskPrs(root, taskId);
  if (existing.length) {
    throw new PrError(`任务 ${taskId} 已有进行中的 PR #${existing[0].number}（${existing[0].url}）；在该分支上继续，不重复开工`);
  }
  const remoteBase = fetchBase(root, config);
  const local = headSha(root);
  if (local !== remoteBase) {
    const behind = git(root, ["merge-base", "--is-ancestor", local, remoteBase], { allowFail: true }).status === 0;
    if (!behind) {
      throw new PrError(`本地 ${config.base_branch} 与 ${config.remote}/${config.base_branch} 分叉或领先；${config.base_branch} 只接受 PR 合并，先把本地提交移到任务分支`);
    }
    git(root, ["merge", "--ff-only", "--quiet", `${config.remote}/${config.base_branch}`]);
  }
  const target = branchForTask(taskId, title);
  if (git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${target}`], { allowFail: true }).status === 0) {
    throw new PrError(`本地已有分支 ${target}；确认是否是未完成的旧工作，再决定继续还是改名`);
  }
  git(root, ["switch", "--quiet", "-c", target]);
  return { branch: target, baseSha: headSha(root) };
}

export function commitAndPush(root, config, message, files) {
  const existing = files.filter((file) => existsSync(path.join(root, file)));
  if (existing.length) git(root, ["add", "--", ...existing]);
  const staged = git(root, ["diff", "--cached", "--quiet"], { allowFail: true }).status !== 0;
  if (staged) git(root, ["commit", "--quiet", "-m", message]);
  pushCurrent(root, config);
  return headSha(root);
}

export function pushCurrent(root, config) {
  const branch = currentBranch(root);
  if (!branch || branch === config.base_branch) {
    throw new PrError(`拒绝直接推送 ${branch || "(detached)"}；${config.base_branch} 只通过 PR 合并改变`);
  }
  git(root, ["push", "--quiet", "-u", config.remote, `HEAD:refs/heads/${branch}`]);
}

function withBodyFile(body, fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "prctl-body-"));
  const file = path.join(dir, "body.md");
  writeFileSync(file, body);
  try {
    return fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function createDraftPr(root, config, { taskId, title, body, branch }) {
  return withBodyFile(body, (file) => {
    const { stdout } = ghPr(root, [
      "pr",
      "create",
      "--draft",
      "--base",
      config.base_branch,
      "--head",
      branch,
      "--title",
      prTitle(taskId, title),
      "--body-file",
      file,
    ]);
    const url = stdout.trim().split("\n").filter(Boolean).at(-1) ?? "";
    const number = Number(url.match(/\/pull\/(\d+)/)?.[1]);
    if (!number) throw new PrError(`gh pr create 未返回 PR 地址: ${stdout.trim()}`);
    return { number, url };
  });
}

// 把基线最新改动合入任务分支（不改写历史，不 force push）。
export function syncWithBase(root, config) {
  const remoteBase = fetchBase(root, config);
  if (git(root, ["merge-base", "--is-ancestor", remoteBase, "HEAD"], { allowFail: true }).status === 0) return false;
  const merge = git(root, ["merge", "--no-edit", "--quiet", `${config.remote}/${config.base_branch}`], { allowFail: true });
  if (merge.status !== 0) {
    const conflicts = git(root, ["diff", "--name-only", "--diff-filter=U"], { allowFail: true }).stdout.trim();
    git(root, ["merge", "--abort"], { allowFail: true });
    throw new PrError(
      `任务分支与 ${config.base_branch} 冲突，已中止合并：\n  ${conflicts.split("\n").join("\n  ")}\n` +
        `手动 git merge ${config.remote}/${config.base_branch} 解决冲突并提交后重试`,
    );
  }
  return true;
}

// taskctl complete 的前置核对（不改看板）：分支、PR 归属、描述、片内 review。
export function verifyTaskPr(root, config, { taskId, prArg }) {
  const branch = currentBranch(root);
  if (!isTaskBranch(branch, taskId)) {
    throw new PrError(`完成任务 ${taskId} 必须在它的任务分支（${TASK_BRANCH_PREFIX}${taskId}-*）上执行；当前在 ${branch || "(detached)"}`);
  }
  const dirty = trackedChanges(root);
  if (dirty.length) throw new PrError(`工作区有未提交改动；先提交到任务分支：\n  ${dirty.slice(0, 10).join("\n  ")}`);
  pushCurrent(root, config);
  if (syncWithBase(root, config)) pushCurrent(root, config);
  const pr = viewPr(root, prArg ?? branch);
  if (!pr?.number) throw new PrError(`找不到分支 ${branch} 的 PR`);
  if (prArg && Number(prArg) !== pr.number) throw new PrError(`--pr ${prArg} 与分支 ${branch} 的 PR #${pr.number} 不一致`);
  if (pr.state !== "OPEN") throw new PrError(`PR #${pr.number} 状态是 ${pr.state}，只能完成 OPEN 的任务 PR`);
  if (pr.headRefName !== branch) throw new PrError(`PR #${pr.number} 的分支是 ${pr.headRefName}，不是当前分支 ${branch}`);
  if (pr.baseRefName !== config.base_branch) throw new PrError(`PR #${pr.number} 目标分支是 ${pr.baseRefName}，应为 ${config.base_branch}`);
  if (!(pr.title ?? "").startsWith(prTitlePrefix(taskId))) throw new PrError(`PR #${pr.number} 标题必须以「${taskId}:」开头`);
  const bodyErrors = validatePrBody(pr.body);
  if (bodyErrors.length) {
    throw new PrError(
      `PR #${pr.number} 描述未达交付标准（用 gh pr edit ${pr.number} --body-file <md> 补齐）：\n  - ${bodyErrors.join("\n  - ")}`,
    );
  }
  const review = reviewVerdict(pr.body, pr.comments);
  if (!review) {
    throw new PrError(`PR #${pr.number} 没有片内 review 结论；把 slice-review 输出写入 PR 评论或「片内 review」段，最后一行为 review: 通过 · blocker 0 …`);
  }
  if (review.verdict !== "通过" || review.blockers > 0) {
    throw new PrError(`PR #${pr.number} 最新片内 review 结论为「${review.verdict} · blocker ${review.blockers}」；修复后重新 review`);
  }
  return { pr, branch, review, head: headSha(root) };
}

// 等检查通过后 squash 合并，返回基线分支并快进。
export function mergeTaskPr(root, config, { pr, head, subject, log = () => {} }) {
  const checks = waitForChecks(root, config, pr.number, head, log);
  if (!checks.ok) return { merged: false, reason: checks.reason };
  if (pr.isDraft) ghPr(root, ["pr", "ready", String(pr.number)]);
  const latest = viewPr(root, pr.number);
  withBodyFile(latest.body ?? "", (file) =>
    ghPr(root, [
      "pr",
      "merge",
      String(pr.number),
      "--squash",
      "--match-head-commit",
      head,
      "--subject",
      `${subject} (#${pr.number})`,
      "--body-file",
      file,
    ]),
  );
  const after = viewPr(root, pr.number);
  if (after.state !== "MERGED") return { merged: false, reason: `gh 报告合并后 PR 状态仍为 ${after.state}` };
  git(root, ["switch", "--quiet", config.base_branch]);
  git(root, ["pull", "--quiet", "--ff-only", config.remote, config.base_branch]);
  return { merged: true, mergeSha: after.mergeCommit?.oid ?? headSha(root), checks: checks.reason };
}

// 并行整合的状态写入：PR 已合并、标题属于该任务时才可只改本地看板。
export function verifyMergedTaskPr(root, taskId, number) {
  const pr = viewPr(root, number);
  if (pr.state !== "MERGED") throw new PrError(`PR #${number} 状态是 ${pr.state}；control-only 完成只接受已合并的任务 PR`);
  if (!(pr.title ?? "").startsWith(prTitlePrefix(taskId))) throw new PrError(`PR #${number} 标题不属于任务 ${taskId}`);
  return pr;
}

// 并行整合的开工写入：必须存在指向 task/<T-id> 分支的隔离租约。
export function verifyParallelLease(root, taskId, leaseKey) {
  const file = path.join(root, "orchestrator", "progress.json");
  if (!existsSync(file)) throw new PrError("orchestrator/progress.json 不存在，无法核对并行租约");
  const lease = JSON.parse(readFileSync(file, "utf8"))?.leases?.[leaseKey];
  if (!lease) throw new PrError(`progress.json 没有租约 ${leaseKey}`);
  if (!["branch", "worktree"].includes(lease.isolation_kind)) throw new PrError(`租约 ${leaseKey} 不是 branch/worktree 隔离`);
  if (!isTaskBranch(lease.branch ?? "", taskId)) throw new PrError(`租约 ${leaseKey} 的分支 ${lease.branch} 不是 ${TASK_BRANCH_PREFIX}${taskId}-*`);
  return lease;
}

// ── CLI 动作 ────────────────────────────────────────────────────────────────
function backlogRow(root, taskId) {
  const file = path.join(root, "BACKLOG.md");
  if (!existsSync(file)) return null;
  let header = null;
  const lines = readFileSync(file, "utf8").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trimStart().startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) continue;
    if (/^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? "")) {
      header = cells;
      continue;
    }
    if (header && cells[header.findIndex((c) => c.toUpperCase() === "ID")] === taskId) {
      const pick = (needle) => cells[header.findIndex((c) => c.includes(needle))] ?? "";
      return { title: pick("任务"), summary: pick("一句话"), doc: pick("文档") };
    }
  }
  return null;
}

export function taskFacts(root, taskId) {
  return backlogRow(root, taskId) ?? { title: taskId, summary: "", doc: "" };
}

function addPrColumn(root) {
  const file = path.join(root, "BACKLOG.md");
  if (!existsSync(file)) throw new PrError("找不到 BACKLOG.md");
  const lines = readFileSync(file, "utf8").split("\n");
  let changed = 0;
  for (let i = 0; i < lines.length - 1; i++) {
    const isHeader = lines[i].trimStart().startsWith("|") && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1]);
    if (!isHeader) continue;
    const header = lines[i].split("|");
    const cells = header.slice(1, -1).map((cell) => cell.trim());
    if (!cells.some((c) => c.includes("状态")) || cells.includes("PR")) continue;
    let at = cells.findIndex((c) => c.includes("验收"));
    if (at < 0) at = cells.findIndex((c) => c.includes("状态"));
    const insert = (line, value) => {
      const segs = line.split("|");
      segs.splice(at + 2, 0, ` ${value} `);
      return segs.join("|");
    };
    lines[i] = insert(lines[i], "PR");
    lines[i + 1] = insert(lines[i + 1], "---");
    for (let j = i + 2; j < lines.length && lines[j].trimStart().startsWith("|"); j++) lines[j] = insert(lines[j], "—");
    changed++;
  }
  if (changed) atomicWrite(file, lines.join("\n"));
  return changed;
}

function scaffoldStage(root, includeDirty) {
  const dirty = dirtyPaths(root);
  const unknown = dirty.filter((relative) => !underAny(relative, SCAFFOLD_PATHS));
  if (unknown.length && !includeDirty) {
    throw new PrError(
      `工作区有脚手架以外的未提交改动，bootstrap 不夹带：\n  ${unknown.slice(0, 15).join("\n  ")}\n` +
        "先自行提交或暂存这些改动；确认要一起提交时加 --include-dirty",
      3,
    );
  }
  if (dirty.length) git(root, ["add", "-A", "--", ...dirty]);
  return dirty;
}

function bootstrap(root, args) {
  if (!args.authorize) {
    throw new PrError(
      "bootstrap 会记录一条授权 DEC：允许推送 task/* 与 chore/* 分支、创建/更新 PR，并在 CI 全绿且片内 review 通过后 squash 合并。" +
        "向用户说明并取得同意后加 --authorize 重跑",
      2,
    );
  }
  if (git(root, ["rev-parse", "--verify", "HEAD"], { allowFail: true }).status !== 0) {
    throw new PrError("仓库还没有提交；先运行 init-project.sh 生成并提交脚手架", 3);
  }
  const auth = gh(root, ["auth", "status"], { allowFail: true });
  if (auth.status !== 0) throw new PrError("gh 未登录或不可用；请用户运行 gh auth login 后重试", 4);

  const reconcile = readReconcile(root);
  const remote = reconcile.pr_delivery?.remote ?? "origin";
  const notes = [];
  let createdRepo = false;
  if (git(root, ["remote", "get-url", remote], { allowFail: true }).status !== 0) {
    const name = args.name ?? path.basename(root);
    const full = args.owner ? `${args.owner}/${name}` : name;
    gh(root, ["repo", "create", full, "--private", "--source", root, "--remote", remote]);
    createdRepo = true;
    notes.push(`已创建私有 GitHub 仓库 ${full} 并绑定 ${remote}`);
  }
  const repo = remoteRepo(root, { remote });
  if (!WRITE_PERMISSIONS.has(repo.viewerPermission)) {
    throw new PrError(
      `当前 gh 账号对 ${repo.nameWithOwner} 的权限是 ${repo.viewerPermission || "(none)"}，不能推送；停下请用户决定（授予权限、fork 或换仓库）`,
      4,
    );
  }
  const local = currentBranch(root);
  const base = reconcile.pr_delivery?.base_branch ?? repo.defaultBranchRef?.name ?? local ?? "main";
  const localExclude = git(root, ["check-ignore", "-q", "BACKLOG.md"], { allowFail: true }).status === 0;

  // 授权 DEC（重复运行复用已有 active 记录）
  let decision = decisionBlocks(root).find(
    (block) => /^Source:\s*process\/prctl\.mjs bootstrap\s*$/m.test(block) && /^Status:\s*active\s*$/m.test(block),
  );
  let decisionId = decision?.match(/^ID:\s*(DEC-\d+)\s*$/m)?.[1];
  if (!decisionId) {
    decisionId = nextDecisionId(root);
    const today = localDate();
    const logFile = path.join(root, "orchestrator", "DECISION_LOG.md");
    mkdirSync(path.dirname(logFile), { recursive: true });
    const before = existsSync(logFile) ? readFileSync(logFile, "utf8") : "# Decision Log\n";
    atomicWrite(
      logFile,
      `${before.trimEnd()}\n\n\`\`\`text\nID: ${decisionId}\nDate: ${today}\nStage: 0-init\nType: authorization\n` +
        `Decision: 每个看板任务经 task/<T-id> 分支与 GitHub PR（${repo.nameWithOwner}）交付。授权 agent 推送 task/* 与 chore/* 分支，创建和更新 PR，` +
        `并在 CI 检查全绿且片内 review 通过后 squash 合并到 ${base}。直接推送 ${base}、force push、改写已推送历史和部署仍逐次确认。\n` +
        "Rationale: PR 是任务的交付载体与上下文通道；用户在初始化时一次授权，避免逐个 PR 询问。\n" +
        "Pattern-Ref: none\nAsset-Ref: none\nSource: process/prctl.mjs bootstrap\n" +
        "Affected Artifacts: orchestrator/process/reconcile.config.json\nInvalidates: none\nOwner: user\n" +
        "Revisit Trigger: 用户收回自动合并授权或仓库改为需要人工审批\nStatus: active\n```\n",
    );
    bumpManifestDate(root, today);
    notes.push(`已记录授权 ${decisionId}`);
  }

  const next = {
    ...reconcile,
    pr_delivery: {
      policy: "required",
      remote,
      base_branch: base,
      authorization: decisionId,
      require_checks: reconcile.pr_delivery?.require_checks ?? true,
      ...(reconcile.pr_delivery?.checks_waiver ? { checks_waiver: reconcile.pr_delivery.checks_waiver } : {}),
      checks_timeout_seconds: reconcile.pr_delivery?.checks_timeout_seconds ?? 1800,
    },
  };
  mkdirSync(path.dirname(configFile(root)), { recursive: true });
  atomicWrite(configFile(root), `${JSON.stringify(next, null, 2)}\n`);

  // events.ndjson 只追加：用 git 内置 union 合并，避免并行任务分支的追加冲突。
  const attrLine = "orchestrator/events.ndjson merge=union";
  const attrFile = localExclude
    ? path.join(gitOut(root, ["rev-parse", "--absolute-git-dir"]), "info", "attributes")
    : path.join(root, ".gitattributes");
  const attrs = existsSync(attrFile) ? readFileSync(attrFile, "utf8") : "";
  if (!attrs.split("\n").includes(attrLine)) {
    mkdirSync(path.dirname(attrFile), { recursive: true });
    writeFileSync(attrFile, `${attrs}${attrs && !attrs.endsWith("\n") ? "\n" : ""}${attrLine}\n`);
  }

  const workflows = path.join(root, ".github", "workflows");
  const hasCi = existsSync(workflows) && readdirSafe(workflows).some((file) => /\.ya?ml$/.test(file));
  if (next.pr_delivery.require_checks && !hasCi) {
    notes.push("! 仓库没有 GitHub Actions workflow；PR 合并要求 CI 检查全绿，运行 init-project.sh --update --ci github 并在首个任务 PR 中补齐 verify 命令");
  }

  // 交付接线改动本身
  let shipped = "none";
  if (localExclude) {
    shipped = "local-exclude：控制面只在本地，未提交";
  } else {
    const remoteHasBase = git(root, ["ls-remote", "--exit-code", "--heads", remote, base], { allowFail: true }).status === 0;
    if (createdRepo || !remoteHasBase) {
      if (local !== base) throw new PrError(`新仓库首次发布需要在 ${base} 分支上；当前在 ${local}`, 3);
      scaffoldStage(root, args.includeDirty);
      if (git(root, ["diff", "--cached", "--quiet"], { allowFail: true }).status !== 0) {
        git(root, ["commit", "--quiet", "-m", `chore: bind GitHub remote and PR delivery (${decisionId})`]);
      }
      git(root, ["push", "--quiet", "-u", remote, `HEAD:refs/heads/${base}`]);
      shipped = `首次发布 ${base} 到新仓库`;
    } else {
      const staged = scaffoldStage(root, args.includeDirty);
      git(root, ["fetch", "--quiet", remote, base]);
      const ahead = gitOut(root, ["rev-list", "--count", `${remote}/${base}..HEAD`]);
      if (staged.length || Number(ahead) > 0) {
        const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
        const branch = `${CONTROL_BRANCH_PREFIX}orchestrator-bootstrap-${stamp}`;
        git(root, ["switch", "--quiet", "-c", branch]);
        if (staged.length) git(root, ["commit", "--quiet", "-m", `chore: wire PR delivery (${decisionId})`]);
        git(root, ["push", "--quiet", "-u", remote, `HEAD:refs/heads/${branch}`]);
        const body =
          `<!-- ${PR_BODY_MARKER} bootstrap -->\n## 目标与验收\n- 接线 orchestrator 控制面与 PR 交付（${decisionId}）\n\n` +
          `## 改动要点\n${staged.map((file) => `- ${file}`).join("\n") || "- 本地已有提交"}\n`;
        const created = withBodyFile(body, (file) =>
          ghPr(root, ["pr", "create", "--base", base, "--head", branch, "--title", `chore: wire PR delivery (${decisionId})`, "--body-file", file]),
        );
        const url = created.stdout.trim().split("\n").at(-1);
        const merged = ghPr(root, ["pr", "merge", url, "--squash"], { allowFail: true });
        git(root, ["switch", "--quiet", base]);
        if (merged.status !== 0) {
          throw new PrError(`接线 PR ${url} 已创建但未能合并（可能有分支保护）：${merged.stderr.trim()}\n请用户处理后在 ${base} 上 git pull`, 5);
        }
        git(root, ["pull", "--quiet", "--ff-only", remote, base]);
        shipped = `接线 PR ${url} 已合并`;
      } else shipped = "无改动需要提交";
    }
  }
  return { repo: repo.nameWithOwner, base, decision: decisionId, local_exclude: localExclude, shipped, notes };
}

function readdirSafe(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function truncate(text, limit) {
  const value = (text ?? "").trim();
  return value.length > limit ? `${value.slice(0, limit)}\n…（已截断，完整内容见 PR）` : value;
}

function related(root, taskId, { deps = [], limit = 5 }) {
  const fields = "number,title,url,headRefName,mergedAt,body";
  const merged = ghPrJson(root, ["pr", "list", "--state", "merged", "--limit", "50", "--json", fields]) ?? [];
  const open = ghPrJson(root, ["pr", "list", "--state", "open", "--limit", "100", "--json", fields]) ?? [];
  const isTask = (pr) => (pr.headRefName ?? "").startsWith(TASK_BRANCH_PREFIX);
  const forTask = (pr, id) => isTaskBranch(pr.headRefName ?? "", id) || (pr.title ?? "").startsWith(prTitlePrefix(id));
  const picked = new Map();
  const add = (pr, reason) => {
    if (!picked.has(pr.number)) picked.set(pr.number, { ...pr, reason });
  };
  for (const pr of [...open, ...merged].filter((pr) => forTask(pr, taskId))) add(pr, "本任务");
  for (const id of deps) for (const pr of merged.filter((pr) => forTask(pr, id))) add(pr, `依赖 ${id}`);
  for (const pr of merged.filter(isTask).slice(0, limit)) add(pr, "最近合并");
  const result = [];
  for (const pr of picked.values()) {
    const detail = viewPr(root, pr.number);
    const comments = (detail.comments ?? []).slice(-3).map((comment) => truncate(comment.body, 800));
    result.push({
      number: pr.number,
      title: pr.title,
      url: pr.url,
      reason: pr.reason,
      merged_at: pr.mergedAt ?? null,
      body: truncate(pr.body, 2500),
      recent_comments: comments,
    });
  }
  return result;
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      args._.push(token);
      continue;
    }
    const key = token.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) args[key] = true;
    else {
      args[key] = next;
      i++;
    }
  }
  return args;
}

function projectRoot(args) {
  if (args.root) return realpathSync(path.resolve(args.root));
  return realpathSync(path.resolve(HERE, "..", ".."));
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const [command, taskId] = args._;
  const root = projectRoot(args);
  const print = (value, text) => {
    if (args.json) process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
    else console.log(text ?? value);
  };
  switch (command) {
    case "bootstrap": {
      const result = bootstrap(root, args);
      print(result, [`✓ PR 交付已接线：${result.repo}（基线 ${result.base}，授权 ${result.decision}）`, `· ${result.shipped}`, ...result.notes.map((n) => `· ${n}`)].join("\n"));
      break;
    }
    case "preflight": {
      const { config, repo } = preflight(root, { online: !args.offline });
      print({ ok: true, config, repo }, `✓ PR 交付就绪：${repo?.nameWithOwner ?? "(offline)"} · 基线 ${config.base_branch} · 授权 ${config.authorization}`);
      break;
    }
    case "body": {
      const facts = taskId ? taskFacts(root, taskId) : {};
      process.stdout.write(renderPrBody({ taskId: taskId ?? "<T-id>", ...facts }));
      break;
    }
    case "check-body": {
      if (!args.file) throw new PrError("check-body 需要 --file <md>", 2);
      const errors = validatePrBody(readFileSync(path.resolve(args.file), "utf8"));
      if (errors.length) throw new PrError(`PR 描述未达标：\n  - ${errors.join("\n  - ")}`);
      console.log("✓ PR 描述必填段齐全");
      break;
    }
    case "related": {
      if (!taskId) throw new PrError("related 需要 <T-id>", 2);
      const deps = typeof args.deps === "string" ? args.deps.split(",").map((d) => d.trim()).filter(Boolean) : [];
      const items = related(root, taskId, { deps, limit: Number(args.limit ?? 5) });
      if (args.json) print(items);
      else if (!items.length) console.log(`（没有与 ${taskId} 相关的 PR）`);
      else {
        for (const item of items) {
          console.log(`\n### #${item.number} ${item.title}  [${item.reason}]\n${item.url}\n\n${item.body}`);
          for (const comment of item.recent_comments) console.log(`\n> 评论：\n${comment.replace(/^/gm, "> ")}`);
        }
      }
      break;
    }
    case "status": {
      const prs = (ghPrJson(root, ["pr", "list", "--state", "open", "--limit", "100", "--json", "number,title,url,isDraft,headRefName"]) ?? []).filter(
        (pr) => (pr.headRefName ?? "").startsWith(TASK_BRANCH_PREFIX) || (pr.headRefName ?? "").startsWith(CONTROL_BRANCH_PREFIX),
      );
      print(prs, prs.length ? prs.map((pr) => `#${pr.number} ${pr.isDraft ? "[draft] " : ""}${pr.title} — ${pr.url}`).join("\n") : "（没有进行中的任务 PR）");
      break;
    }
    case "add-pr-column": {
      const changed = addPrColumn(root);
      console.log(changed ? `✓ BACKLOG.md 已为 ${changed} 个任务表加入 PR 列（现有行填 —）` : "· BACKLOG.md 已有 PR 列，未修改");
      break;
    }
    case "land-candidate": {
      const { config } = preflight(root);
      if (!args.task || !args.branch || !args.bodyFile) throw new PrError("land-candidate 需要 --task --branch --body-file", 2);
      if (!isTaskBranch(args.branch, args.task)) throw new PrError(`候选分支必须是 ${TASK_BRANCH_PREFIX}${args.task}-*`);
      const body = readFileSync(path.resolve(args.bodyFile), "utf8");
      const errors = validatePrBody(body);
      if (errors.length) throw new PrError(`PR 描述未达标：\n  - ${errors.join("\n  - ")}`);
      const review = reviewVerdict(body);
      if (!review || review.verdict !== "通过" || review.blockers > 0) throw new PrError("候选 PR 描述缺少通过的片内 review 结论");
      const head = headSha(root, `refs/heads/${args.branch}`);
      git(root, ["push", "--quiet", config.remote, `${head}:refs/heads/${args.branch}`]);
      const facts = taskFacts(root, args.task);
      let pr = openTaskPrs(root, args.task)[0];
      if (!pr) {
        const created = withBodyFile(body, (file) =>
          ghPr(root, ["pr", "create", "--base", config.base_branch, "--head", args.branch, "--title", prTitle(args.task, facts.title), "--body-file", file]),
        );
        pr = viewPr(root, created.stdout.trim().split("\n").at(-1));
      }
      const checks = waitForChecks(root, config, pr.number, head, (line) => console.error(line));
      if (!checks.ok) throw new PrError(`候选 PR #${pr.number} 未合并：${checks.reason}`);
      withBodyFile(body, (file) =>
        ghPr(root, ["pr", "merge", String(pr.number), "--squash", "--match-head-commit", head, "--subject", `${prTitle(args.task, facts.title)} (#${pr.number})`, "--body-file", file]),
      );
      const after = viewPr(root, pr.number);
      if (after.state !== "MERGED") throw new PrError(`PR #${pr.number} 合并后状态为 ${after.state}`);
      git(root, ["pull", "--quiet", "--ff-only", config.remote, config.base_branch]);
      console.log(`✓ 候选 ${args.branch} 经 PR #${pr.number} 合并 → ${after.mergeCommit?.oid ?? headSha(root)}`);
      break;
    }
    case "control-sync": {
      const { config } = preflight(root);
      if (currentBranch(root) !== config.base_branch) throw new PrError(`control-sync 在 ${config.base_branch} 上运行`);
      const dirty = dirtyPaths(root);
      if (!dirty.length) {
        console.log("· 没有待同步的控制面改动");
        break;
      }
      const foreign = dirty.filter((relative) => !isControlPath(relative));
      if (foreign.length) throw new PrError(`control-sync 只提交控制面文件；以下改动不属于控制面：\n  ${foreign.join("\n  ")}`);
      const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
      const branch = `${CONTROL_BRANCH_PREFIX}control-sync-${stamp}`;
      const message = typeof args.message === "string" ? args.message : "同步并行整合的任务状态";
      git(root, ["switch", "--quiet", "-c", branch]);
      git(root, ["add", "-A", "--", ...dirty]);
      git(root, ["commit", "--quiet", "-m", `chore(control): ${message}`]);
      const head = headSha(root);
      git(root, ["push", "--quiet", "-u", config.remote, `HEAD:refs/heads/${branch}`]);
      const body = `<!-- ${PR_BODY_MARKER} control-sync -->\n## 控制面同步\n${message}\n\n${dirty.map((file) => `- ${file}`).join("\n")}\n`;
      const created = withBodyFile(body, (file) =>
        ghPr(root, ["pr", "create", "--base", config.base_branch, "--head", branch, "--title", `chore(control): ${message}`, "--body-file", file]),
      );
      const pr = viewPr(root, created.stdout.trim().split("\n").at(-1));
      const checks = waitForChecks(root, config, pr.number, head, (line) => console.error(line));
      if (!checks.ok) throw new PrError(`控制面 PR #${pr.number} 未合并：${checks.reason}（仍在分支 ${branch}）`);
      ghPr(root, ["pr", "merge", String(pr.number), "--squash", "--match-head-commit", head]);
      git(root, ["switch", "--quiet", config.base_branch]);
      git(root, ["pull", "--quiet", "--ff-only", config.remote, config.base_branch]);
      console.log(`✓ 控制面经 PR #${pr.number} 合并`);
      break;
    }
    default:
      throw new PrError(
        "用法: prctl.mjs <bootstrap|preflight|body|check-body|related|status|add-pr-column|land-candidate|control-sync> …",
        2,
      );
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(SELF)) {
  try {
    main();
  } catch (error) {
    console.error(`✗ ${error.message}`);
    process.exit(error instanceof PrError ? error.code : 1);
  }
}
