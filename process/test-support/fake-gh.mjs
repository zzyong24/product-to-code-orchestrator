#!/usr/bin/env node
// 测试替身：实现 prctl.mjs 用到的 gh 子集，PR 状态存在 FAKE_GH_STATE 指向的 JSON，
// 远端是本地 bare 仓库（state.remote）。squash 合并真实写入 bare 仓库的基线分支。
// 只供 skill 自测使用；init-project.sh 不把 test-support/ 拷进项目。

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const STATE = process.env.FAKE_GH_STATE;
if (!STATE) {
  console.error("FAKE_GH_STATE 未设置");
  process.exit(2);
}
const state = JSON.parse(readFileSync(STATE, "utf8"));
const save = () => writeFileSync(STATE, `${JSON.stringify(state, null, 2)}\n`);
const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const has = (name) => argv.includes(name);
const gitIn = (cwd, args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "fake-gh",
      GIT_AUTHOR_EMAIL: "fake-gh@example.invalid",
      GIT_COMMITTER_NAME: "fake-gh",
      GIT_COMMITTER_EMAIL: "fake-gh@example.invalid",
    },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const refSha = (ref) => {
  try {
    return gitIn(state.remote, ["rev-parse", "--verify", `${ref}^{commit}`]);
  } catch {
    return null;
  }
};
const fail = (message, code = 1) => {
  console.error(message);
  process.exit(code);
};
const pick = (object, fields) => Object.fromEntries(fields.split(",").map((key) => [key, object[key] ?? null]));

function rollup(pr) {
  const mode = (state.checks_by_pr ?? {})[pr.number] ?? state.checks ?? "success";
  if (mode === "none") return [];
  if (mode === "pending") return [{ __typename: "CheckRun", name: "verify", status: "IN_PROGRESS", conclusion: null }];
  return [{ __typename: "CheckRun", name: "verify", status: "COMPLETED", conclusion: mode === "failure" ? "FAILURE" : "SUCCESS" }];
}

function present(pr) {
  const head = pr.state === "MERGED" ? pr.mergedHead : refSha(`refs/heads/${pr.headRefName}`);
  return { ...pr, headRefOid: head, statusCheckRollup: rollup(pr), mergeable: "MERGEABLE" };
}

function findPr(selector) {
  const value = String(selector ?? "");
  const number = Number(value.match(/(?:\/pull\/)?(\d+)$/)?.[1]);
  const pr = state.prs.find((item) => item.number === number) ??
    [...state.prs].reverse().find((item) => item.headRefName === value);
  if (!pr) fail(`no pull requests found for ${value}`);
  return pr;
}

const [group, command] = argv;
if (group === "auth" && command === "status") {
  if (state.auth === false) fail("not logged in", 1);
  console.log("Logged in to github.com (fake)");
} else if (group === "repo" && command === "view") {
  if (!state.repo) fail("repository not found");
  const fields = flag("--json");
  console.log(JSON.stringify(pick({ ...state.repo, defaultBranchRef: { name: state.repo.defaultBranch } }, fields)));
} else if (group === "repo" && command === "create") {
  const source = flag("--source");
  const remoteName = flag("--remote") ?? "origin";
  gitIn(os.tmpdir(), ["init", "--quiet", "--bare", state.remote]);
  gitIn(source, ["remote", "add", remoteName, state.remote]);
  state.repo = { nameWithOwner: argv[2].includes("/") ? argv[2] : `fake-owner/${argv[2]}`, viewerPermission: "ADMIN", defaultBranch: "main" };
  save();
  console.log(`https://github.com/${state.repo.nameWithOwner}`);
} else if (group === "pr" && command === "list") {
  const wanted = (flag("--state") ?? "open").toUpperCase();
  const fields = flag("--json");
  const list = state.prs
    .filter((pr) => wanted === "ALL" || pr.state === wanted)
    .sort((a, b) => b.number - a.number)
    .map((pr) => pick(present(pr), fields));
  console.log(JSON.stringify(list));
} else if (group === "pr" && command === "create") {
  const head = flag("--head");
  if (state.create_fails) fail(state.create_fails);
  if (!refSha(`refs/heads/${head}`)) fail(`head branch ${head} not pushed`);
  const number = (state.next ?? 1);
  state.next = number + 1;
  const pr = {
    number,
    title: flag("--title"),
    body: readFileSync(flag("--body-file"), "utf8"),
    headRefName: head,
    baseRefName: flag("--base"),
    state: "OPEN",
    isDraft: has("--draft"),
    url: `https://github.com/${state.repo.nameWithOwner}/pull/${number}`,
    comments: [],
    createdAt: new Date().toISOString(),
  };
  state.prs.push(pr);
  save();
  console.log(pr.url);
} else if (group === "pr" && command === "view") {
  const pr = findPr(argv[2]);
  console.log(JSON.stringify(pick(present(pr), flag("--json"))));
} else if (group === "pr" && command === "ready") {
  findPr(argv[2]).isDraft = false;
  save();
} else if (group === "pr" && command === "edit") {
  findPr(argv[2]).body = readFileSync(flag("--body-file"), "utf8");
  save();
} else if (group === "pr" && command === "comment") {
  findPr(argv[2]).comments.push({ body: flag("--body"), createdAt: new Date(Date.now() + state.prs.length).toISOString() });
  save();
} else if (group === "pr" && command === "merge") {
  const pr = findPr(argv[2]);
  if (pr.state !== "OPEN") fail(`PR #${pr.number} is ${pr.state}`);
  if (pr.isDraft) fail(`PR #${pr.number} is still a draft`);
  const head = refSha(`refs/heads/${pr.headRefName}`);
  const expected = flag("--match-head-commit");
  if (expected && expected !== head) fail(`head ${head} does not match ${expected}`);
  if (state.merge_blocked) fail(state.merge_blocked);
  const work = mkdtempSync(path.join(os.tmpdir(), "fake-gh-merge-"));
  try {
    gitIn(work, ["clone", "--quiet", "--branch", pr.baseRefName, state.remote, "."]);
    gitIn(work, ["merge", "--squash", "--quiet", `origin/${pr.headRefName}`]);
    const subject = flag("--subject") ?? `${pr.title} (#${pr.number})`;
    const bodyFile = flag("--body-file");
    const body = bodyFile ? readFileSync(bodyFile, "utf8") : "";
    gitIn(work, ["commit", "--quiet", "-m", body ? `${subject}\n\n${body}` : subject]);
    gitIn(work, ["push", "--quiet", "origin", `HEAD:refs/heads/${pr.baseRefName}`]);
    pr.mergeCommit = { oid: gitIn(work, ["rev-parse", "HEAD"]) };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  pr.state = "MERGED";
  pr.mergedHead = head;
  pr.mergedAt = new Date().toISOString();
  save();
  console.log(`✓ Squashed and merged pull request #${pr.number}`);
} else {
  fail(`fake gh: unsupported command ${argv.join(" ")}`, 2);
}
