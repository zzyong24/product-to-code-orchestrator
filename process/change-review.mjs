// Read a bounded worktree snapshot. Never stage, execute a project's test
// commands or send source text to the model. Paths are literal Git paths.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

const MAX_FILE = 2 * 1024 * 1024;
const MAX_FILES = 64;
const MAX_HUNKS = 96;
const hash = data => createHash("sha256").update(data).digest("hex");
const names = text => text.split("\0").filter(Boolean);
const diff = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color", "--ignore-submodules=none"];
export const sensitivePath = name => /(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.ssh|\.aws|\.gnupg|\.kube|credentials(?:\.json)?|id_(?:rsa|ed25519)|[^/]+\.(?:key|pem|p12|pfx))(?=\/|$)/i.test(name);
export function safePath(name) {
  return typeof name === "string" && name.length > 0 && name.length <= 1024 &&
    !/[\x00-\x1f\x7f\\\uFFFD]/u.test(name) && !path.isAbsolute(name) &&
    !path.win32.isAbsolute(name) && !name.split("/").some(p => !p || p === "." || p === ".." || p.toLowerCase() === ".git");
}

export function repository(root) {
  const env = { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_EXTERNAL_DIFF"]) delete env[key];
  const flags = ["--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-c", "diff.suppressBlankEmpty=false"];
  function git(args, allowDiff = false) {
    const r = spawnSync("git", [...flags, ...args], {
      cwd: root, env, maxBuffer: 4 * MAX_FILE, timeout: 8000, encoding: "utf8",
    });
    if (r.error || (r.status !== 0 && !(allowDiff && r.status === 1))) {
      throw new Error("Git " + args[0] + " failed or exceeded the limit. Check the repository and narrow the scope.");
    }
    return r.stdout;
  }
  if (fs.realpathSync(git(["rev-parse", "--show-toplevel"]).trimEnd()) !== root) {
    throw new Error("Use the exact Git worktree root. Parent repositories are out of scope.");
  }
  // A diff can invoke configured clean/process filters even with --no-ext-diff.
  // Disable drivers in this command only. Git reports raw worktree differences.
  for (const key of new Set(names(git(["config", "--name-only", "--null", "--list"])))) {
    if (/^filter\..+\.(?:clean|process|required)$/i.test(key)) {
      flags.push("-c", key + (/\.required$/i.test(key) ? "=false" : "="));
    }
  }
  return git;
}

function describePatch(patch) {
  if (/^(Binary files |GIT binary patch|Submodule |(?:new |deleted )?file mode (?:120000|160000)|(?:old|new) mode (?:120000|160000))/m.test(patch) ||
      /^index .+ (?:120000|160000)$/m.test(patch)) return { manual: "binary, link or submodule" };
  const hunks = [], conflict_lines = [];
  let line = null;
  for (const row of patch.split("\n")) {
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row);
    if (m) {
      if (hunks.length === MAX_HUNKS) return { manual: "too many hunks" };
      line = Number(m[3]);
      hunks.push({ before: [Number(m[1]), Number(m[2] ?? 1)], after: [line, Number(m[4] ?? 1)] });
    } else if (line !== null && row.startsWith("+")) {
      if (/^\+(?:<{7}|>{7}|\|{7})(?:\s|$)/.test(row)) {
        if (conflict_lines.length === MAX_HUNKS) return { manual: "too many conflict markers" };
        conflict_lines.push(line);
      }
      line++;
    } else if (line !== null && row.startsWith(" ")) line++;
  }
  return { hunks, conflict_lines };
}

export function changeReview(root, { base = "HEAD", paths, snapshot, anchors, offset = 0 }, detailed) {
  const git = repository(root);
  const hasHead = git(["rev-parse", "--verify", "--quiet", "HEAD"], true).trim();
  const revision = base === "HEAD" ? hasHead : git(["rev-parse", "--verify", "--end-of-options", base + "^{commit}"]).trim();
  const from = revision ? [revision] : [];
  const untracked = new Set(names(git(["ls-files", "--others", "--exclude-standard", "-z"])));
  const cached = new Set(names(git([...diff, "--cached", "--name-only", "-z", ...from, "--"])));
  const working = new Set(names(git([...diff, "--name-only", "-z", "--"])));
  const all = [...new Set([...cached, ...working, ...untracked])].sort();
  if (offset && offset >= all.length) throw new Error("Offset exceeds the current change list");
  const selected = paths ? [...paths].sort() : detailed ? all : all.slice(offset, offset + MAX_FILES);
  const next = !paths && offset + selected.length < all.length ? offset + selected.length : null;
  if (selected.length > MAX_FILES) throw new Error("Over 64 changed paths. Supply exact paths in batches of up to 64.");
  if (selected.some(p => !safePath(p) || !all.includes(p))) throw new Error("Use exact changed paths within the project.");
  const index = selected.length ? names(git(["ls-files", "--stage", "-z", "--", ...selected])) : [];
  const unmerged = new Set(index.filter(row => /^[0-7]+ [a-f0-9]+ [123]\t/.test(row)).map(row => row.slice(row.indexOf("\t") + 1)));
  const entries = new Map(index.map(row => [row.slice(row.indexOf("\t") + 1), row.slice(0, row.indexOf("\t"))]));
  const fingerprints = [];
  let budget = 16 * MAX_FILE, hunkBudget = 256;
  const files = selected.map(file => {
    const item = { path: file, indexed: cached.has(file), unstaged: working.has(file), untracked: untracked.has(file),
      mixed: cached.has(file) && (working.has(file) || untracked.has(file)) };
    if (sensitivePath(file)) return { ...item, manual: "sensitive path, content withheld" };
    if (unmerged.has(file)) return { ...item, manual: "unmerged index" };
    const name = path.join(root, file);
    let stat;
    try { stat = fs.lstatSync(name); } catch (e) { if (e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e; }
    // Do not follow parent symlinks, read devices, or recurse into nested repositories.
    if (stat && (!stat.isFile() || fs.realpathSync(name) !== name)) return { ...item, manual: "link, non-regular file or nested repository" };
    if (stat && (stat.size > MAX_FILE || (budget -= stat.size) < 0)) return { ...item, manual: "file or total byte limit" };
    const data = stat ? fs.readFileSync(name) : null;
    fingerprints.push([item, entries.get(file), stat?.mode, data && hash(data)]);
    if (!detailed) return item;
    if (data?.includes(0)) return { ...item, manual: "binary" };
    if (item.mixed && item.untracked) return { ...item, manual: "staged deletion plus untracked replacement" };
    let patch;
    if (item.untracked || !revision) {
      if (!stat) return { ...item, manual: "missing staged file" };
      patch = git([...diff, "--no-index", "-U0", "--", "/dev/null", file], true);
    } else {
      patch = git([...diff, "-U0", revision, "--", file]);
    }
    const info = describePatch(patch);
    if ((hunkBudget -= (info.hunks?.length ?? 0) + (info.conflict_lines?.length ?? 0)) < 0) return { ...item, manual: "output limit" };
    return { ...item, ...info };
  });
  const incomplete = files.some(f => f.manual);
  const id = hash(JSON.stringify([revision, hasHead, all, fingerprints]));
  if (snapshot && (incomplete || snapshot !== id)) throw new Error("stale or incomplete snapshot; inspect the current changes again");
  for (const anchor of anchors ?? []) {
    const file = files.find(f => f.path === anchor.path);
    const covered = file?.hunks?.some(h => {
      const [start, length] = h[anchor.side];
      return anchor.line >= start && anchor.line < start + length;
    });
    if (!covered) throw new Error("Citation does not point to a changed line on the selected side");
  }
  return {
    ...(!detailed && { next_offset: next }),
    ...(anchors && { checked_anchors: anchors }),
    state: incomplete ? "incomplete" : !files.length ? "no_change" : detailed ? "needs_review" : "changes",
    base: revision || null, head: hasHead || null, snapshot: incomplete ? null : id,
    omitted: all.length - selected.length, files,
    ...(detailed && { remaining: ["check semantics and scope", "verify real behavior including a failure path", "reconcile staged and working changes before committing"] }),
  };
}
