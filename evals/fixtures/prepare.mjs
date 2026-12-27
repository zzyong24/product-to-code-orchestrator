// Invoked only by an explicitly requested evaluation. One synthetic repository
// and exactly one isolated model invocation per run. Never open a real project.
import fs from "node:fs";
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
} else if (task !== "enough") throw Error("Unknown fixture");
const run = spawnSync("codex", ["exec", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check",
  "-c", "project_doc_max_bytes=0", "-C", cwd, "-m", model, "-s", "workspace-write", "-"],
  { cwd, env, stdio: "inherit" });
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
