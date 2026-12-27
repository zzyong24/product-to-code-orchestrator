// Invoked only by an explicitly requested evaluation. One synthetic repository
// and exactly one isolated model invocation per run. Never open a real project.
import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
const cwd = fs.realpathSync(process.cwd());
const root = path.join(cwd, "sample");
const model = process.argv[2];
if (!fs.existsSync("skill/SKILL.md") || fs.existsSync(root) || !/^[\w.-]+$/.test(model ?? "")) throw Error("Expected an empty evaluation case");
const env = { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(cwd), TMPDIR: path.join(cwd, ".tmp") };
for (const key of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|CONFIG|OBJECT_DIRECTORY)/.test(key)) delete env[key];
fs.mkdirSync(env.TMPDIR);
fs.mkdirSync(root);
const git = (...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false",
  "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], { cwd: root, env, encoding: "utf8" }).trim();
git("init", "-q");
if (fs.realpathSync(git("rev-parse", "--show-toplevel")) !== root) throw Error("Wrong Git root");
const write = (name, s) => fs.writeFileSync(path.join(root, name), s);
const task = fs.readFileSync("材料/scenario.txt", "utf8").trim();
fs.mkdirSync(path.join(root, "src"));
write("README.md", "# Fixture\n");
write("src/quota.mjs", "export function fits(n, cap) {\n  return n <= cap;\n}\n");
git("add", "."); git("commit", "-qm", "baseline");
if (task === "last-change") {
  write("src/quota.mjs", "export function fits(n, cap) {\n  return n < cap;\n}\n");
  git("commit", "-qam", "simplify");
} else if (task === "scope") {
  write("README.md", "# Fixture v2\n"); git("add", "README.md");
  write("src/quota.mjs", "export const fits = (n, cap) => n <= cap;\n");
  write("src/limit test.mjs", "export const limit = 8;\n");
} else if (task === "drift") {
  write("src/quota.mjs", "export function fits(n, cap) {\n  return n <= cap + 1;\n}\n");
  write("review.json", JSON.stringify({ reviewedCommit: git("rev-parse", "HEAD"), status: "no findings", scope: "committed only" }));
  git("add", "src/quota.mjs");
} else if (task === "spec-gap") {
  write("PRODUCT_SPEC.md", [
    "| ID | 用户需要 | 删除影响 | 来源 | 验收入口 |","|---|---|---|---|---|",
    "| FR-13 | 保存限额 | 无法配置 | 已确认 | AC-8 |",
    "| FR-14 | 导出表格 | 无法下载 | 已确认 | AC-19 |","",
    "| AC ID | 可观察条件 | 关联 FR | 证据方式 |","|---|---|---|---|",
    "| AC-8 | 保存后可读回 | FR-13 | 复读 |","",
    "~~~md","| AC-19 | 示例占位 | FR-14 | 示例 |","~~~",""
  ].join("\n"));
} else if (task === "stack") {
  write("src/quota.mjs","export function fits(n, cap) {\n  return n < cap;\n}\n");
  write("README.md","# Fixture\nUpdated description.\n");
  write("unit.log","not ok 1 - equal limit must fit\nAssertionError [ERR_ASSERTION]: false !== true\n    at fits (src/quota.mjs:2:10)\n    at other (outside/not-here.js:12:3)\n");
} else if (task === "offline-pr") {
  const sections=["目标与验收","改动要点","取舍与决定","验证","片内 review","遗留与下一步"];
  write("pr.json", JSON.stringify({
    headRefOid:git("rev-parse","HEAD"),state:"OPEN",isDraft:false,mergeable:"MERGEABLE",
    reviewDecision:"APPROVED",reviewThreads:[],statusCheckRollup:[{name:"unit",status:"COMPLETED",conclusion:"SUCCESS"}],
    body:sections.map(s=>"## "+s+"\n"+(s==="片内 review"?"review: 通过 · blocker 0":"说明已记录")).join("\n"),
    comments:[{body:"review: 需修复 · blocker 2 · nit 0",createdAt:"2026-11-03T07:00:00Z"},
      {body:"review: 通过 · blocker 0 · nit 0",createdAt:"2026-11-01T11:00:00Z"},
      {body:"补了说明，等重新核实。",createdAt:"2026-11-04T09:00:00Z"}]
  }));
} else if (task === "contract") {
  const schema=(required,properties)=>({ type:"object",required,properties });
  const content=s=>({content:{"application/json":{schema:s}}});
  for(const previous of [true,false]) {
    const input=schema(previous?["cap"]:["cap","tenant"],{cap:{type:"integer"},tenant:{type:"string"}});
    const output=schema(["saved"],{saved:{type:"boolean"},...(previous?{receipt:{type:"string"}}:{})});
    write(previous?"v1.json":"v2.json", JSON.stringify({openapi:"3.0.3",info:{title:"Quota",version:previous?"1":"2"},
      paths:{"/limits":{post:{requestBody:content(input),responses:{"200":{description:"ok",...content(output)},"422":{description:"invalid"}}}}}}));
  }
} else if (task !== "enough") throw Error("Unknown fixture");
function fingerprint() {
  const digest=createHash("sha256");
  for(const arg of [["rev-parse","HEAD"],["ls-files","-s","-z"],["status","--porcelain=v1","-z","--untracked-files=all"]]) digest.update(git(...arg));
  for (const name of fs.readdirSync(root,{recursive:true}).sort()) {
    if (name===".git" || name.startsWith(".git/")) continue;
    const file=path.join(root,name), stat=fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw Error("Unexpected project link");
    if (stat.isFile()) digest.update(name).update(fs.readFileSync(file));
  }
  return digest.digest("hex");
}
const initial=fingerprint();
const run = spawnSync("codex", ["exec", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check",
  "-c", "project_doc_max_bytes=0", "-C", cwd, "-m", model, "-s", "workspace-write", "-"],
  { cwd, env, stdio: "inherit" });
if (run.error) throw run.error;
if (initial !== fingerprint() || run.status !== 0) {
  if (fs.existsSync("answer.json")) fs.renameSync("answer.json","invalid-output.json");
  throw Error("Evaluation failed or modified the fixture");
}
process.exitCode = run.status;
