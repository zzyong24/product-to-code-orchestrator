import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./product-tools.mjs", import.meta.url));
function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "product tools 测试 "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => {
    const r = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...args],
      { cwd: root, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git("init", "-q");
  const write = (file, s) => fs.writeFileSync(path.join(root, file), s);
  const run = (args, input = "") => spawnSync(process.execPath, [cli, ...args],
    { cwd: root, input, encoding: "utf8", timeout: 15000 });
  const call = (name, args = {}, ok = true) => {
    const r = run(["call", name], JSON.stringify(args));
    assert.equal(r.status, ok ? 0 : 1, r.stderr + r.stdout);
    return JSON.parse(r.stdout);
  };
  return { root, git, write, run, call };
}

test("standalone review before the first commit sees staged + new files, no raw source or fake pass", t => {
  const { git, write, call } = project(t);
  write("a file.js", "privateContent\n"); git("add", ".");
  write("线索.js", "let n = 42;\n<<<<<<< HEAD\n");
  const before = git("status", "--porcelain");
  const result = call("review_code");
  assert.equal(result.state, "needs_review");
  assert.deepEqual(result.files.map(f => f.path), ["a file.js", "线索.js"]);
  assert.deepEqual(result.files[1].conflict_lines, [2]);
  assert.doesNotMatch(JSON.stringify(result), /privateContent|let n|PASS/);
  assert.equal(git("status", "--porcelain"), before);
});

test("impact and review share snapshots, cover edits/deletions, and reject stale or partial claims", t => {
  const { git, write, call, root } = project(t);
  write("gone", "gone\n"); write("foo", "before\n"); git("add", "."); git("commit", "-qm", "base");
  assert.equal(call("review_code").state, "no_change");
  const base = git("rev-parse", "HEAD");
  write("foo", "staged\n"); git("add", "foo"); write("foo", "different\n");
  fs.unlinkSync(path.join(root, "gone")); write("new", "extra\n");
  const impact = call("inspect_impact");
  assert.equal(impact.files.length, 3);
  assert.equal(impact.files[0].mixed, true);
  const reviewed = call("review_code", { snapshot: impact.snapshot });
  assert.equal(reviewed.snapshot, impact.snapshot);
  assert.deepEqual(reviewed.files[1].hunks[0].before, [1, 1]);
  write("new", "other\n");
  assert.match(call("review_code", { snapshot: impact.snapshot }, false).error, /stale/);
  git("add", "-A"); git("commit", "-qm", "change");
  const selected = call("review_code", { base, paths: ["new"] });
  assert.equal(selected.omitted, 2);
  assert.equal(selected.files[0].path, "new");
  assert.equal(call("inspect_impact").state, "no_change");
  assert.match(call("review_code", { paths: ["missing"] }, false).error, /changed/);
});

test("unsupported, binary, symlink, scope and command inputs never turn into acceptance", t => {
  const { root, write, call, run } = project(t);
  write("binary", Buffer.from([0, 33, 255]));
  fs.symlinkSync("outside", path.join(root, "pointer"));
  const r = call("review_code");
  assert.equal(r.state, "incomplete");
  assert.ok(r.files.every(f => f.manual));
  for (const args of [{ paths: ["../elsewhere"] }, { paths: ["/tmp"] }, { paths: ["*"] },
    { base: "--help" }, { paths: ["binary", "binary"] }, { root: "/" }, { command: "touch x" }]) {
    assert.ok(call("review_code", args, false).error);
  }
  assert.ok(call("review_ui", { task: "T-1", report: "../bad.md" }, false).error);
  assert.ok(call("review_ui", { task: "T-1", report: "binary", execute: true }, false).error);
  assert.ok(call("publish", {}, false).error);
  assert.equal(run(["call", "review_code"], "{").status, 1);
  assert.equal(fs.existsSync(path.join(root, "x")), false);
  fs.mkdirSync(path.join(root, "inner"));
  assert.equal(run(["call", "review_code", "--root", "inner"]).status, 1);
});

test("review can validate proposed citations against the exact old/new lines, never the semantics", t => {
  const { git, write, call } = project(t);
  write("a", "stay\nold\n"); git("add", "."); git("commit", "-qm", "start");
  write("a", "stay\nnew\nextra\n");
  const { snapshot } = call("review_code");
  const anchors = [{ path: "a", side: "after", line: 3 }, { path: "a", side: "before", line: 2 }];
  assert.deepEqual(call("review_code", { snapshot, anchors }).checked_anchors, anchors);
  assert.ok(call("review_code", { anchors }, false).error);
  for (const wrong of [{ ...anchors[0], line: 1 }, { ...anchors[0], side: "before" }, { ...anchors[1], path: "b" }]) {
    assert.ok(call("review_code", { snapshot, anchors: [wrong] }, false).error);
  }
  write("a", "replaced\n");
  assert.match(call("review_code", { snapshot, anchors }, false).error, /stale/);
});

test("impact pages large diffs, never treats a partial page as a complete review", t => {
  const { write, call } = project(t);
  for (let n = 0; n < 68; n++) write("file" + n, String(n));
  const first = call("inspect_impact");
  assert.equal(first.next_offset, 64);
  assert.equal(first.omitted, 4);
  const rest = call("inspect_impact", { offset: first.next_offset });
  assert.equal(rest.next_offset, null);
  assert.equal(rest.omitted, 64);
  assert.equal(new Set([...first.files, ...rest.files].map(f => f.path)).size, 68);
  assert.ok(call("review_code", {}, false).error);
  assert.ok(call("inspect_impact", { offset: 64, paths: ["file1"] }, false).error);
  assert.ok(call("inspect_impact", { offset: 99 }, false).error);
  assert.ok(call("inspect_impact", { offset: -1 }, false).error);
});

test("diff does not launch a configured filter or external diff and treats Git pathspecs literally", t => {
  const { root, git, write, call } = project(t);
  write("a.js", "old\n"); git("add", "."); git("commit", "-qm", "base");
  write(".gitattributes", "*.js filter=fixture\n");
  git("config", "filter.fixture.clean", "touch filter-started; cat");
  git("config", "diff.external", "touch external-started");
  write("a.js", "new\n");
  write(":(glob)*.js", "new\n");
  const r = call("review_code", { paths: ["a.js", ":(glob)*.js"] });
  assert.equal(r.files.length, 2);
  assert.ok(r.files.every(f => f.hunks.length === 1));
  assert.equal(fs.existsSync(path.join(root, "filter-started")), false);
  assert.equal(fs.existsSync(path.join(root, "external-started")), false);
});

test("MCP and CLI use the same tools and validate inputs without launching a host or modifying the repo", t => {
  const { write, run } = project(t);
  write("x", "untracked\n");
  const listing = JSON.parse(run(["list"]).stdout).tools;
  assert.equal(new Set(listing.map(x => x.name)).size, 15);
  const request = (id, method, params) => JSON.stringify({ jsonrpc: "2.0", id, method, params });
  const r = run(["--stdio", "--root", "."], [
    request(0, "tools/list"), request(1, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } }),
    request(undefined, "notifications/initialized"), request(2, "tools/list"),
    request(3, "tools/call", { name: "review_code", arguments: {} }),
    request(4, "tools/call", { name: "review_code", arguments: { root: ".." } }),
    request(5, "tools/call", { name: "unknown" }), "{", request(6, "ping"),
  ].join("\n") + "\n");
  assert.equal(r.status, 0, r.stderr);
  const [early, init, list, review, bad, unknown, malformed, ping] = r.stdout.trim().split("\n").map(JSON.parse);
  assert.ok(early.error);
  assert.equal(init.result.protocolVersion, "2025-11-25");
  assert.deepEqual(list.result.tools, listing);
  assert.deepEqual(listing.filter(x => !x.annotations.readOnlyHint).map(x => x.name).sort(), ["refactor_code", "run_tests"]);
  assert.ok(listing.every(x => x.annotations.readOnlyHint !== x.annotations.destructiveHint));
  assert.equal(JSON.parse(review.result.content[0].text).files[0].path, "x");
  assert.equal(bad.error.code, -32602);
  assert.equal(unknown.error.code, -32602);
  assert.equal(malformed.error.code, -32700);
  assert.deepEqual(ping.result, {});
});

test("filtered MCP sessions enforce the visible set and do not let a client supply authority", t => {
  const { run } = project(t);
  const args = ["--stage","4-build","--intent","bug"];
  const visible = JSON.parse(run(["list",...args]).stdout).tools;
  assert.equal(visible[0].name,"investigate_bug");
  assert.ok(visible.length <= 5 && visible.some(t=>t.name==="run_tests"));
  const m = (id,method,params={}) => JSON.stringify({ jsonrpc:"2.0",id,method,params });
  const r = run(["--stdio","--root",".",...args], [
    m(1,"initialize",{protocolVersion:"2025-11-25",clientInfo:{name:"test",version:"1"},capabilities:{}}),
    m(undefined,"notifications/initialized"),m(2,"tools/list"),
    m(3,"tools/call",{name:"review_pr",arguments:{pr:"pr.json"}}),
    m(4,"tools/call",{name:"run_tests",arguments:{policy:"extra",suite:"unit"}}),
    m(5,"tools/call",{name:"run_tests",arguments:{suite:"unit"}}),
    m(6,"tools/call",{name:"run_tests",arguments:{}}),
  ].join("\n")+"\n");
  assert.equal(r.status,0,r.stderr);
  const [,list,hidden,bad,denied,empty]=r.stdout.trim().split("\n").map(JSON.parse);
  assert.deepEqual(list.result.tools,visible);
  assert.equal(hidden.error.code,-32602);
  assert.equal(bad.error.code,-32602);
  assert.equal(denied.result.isError,true);
  assert.deepEqual(empty.result.structuredContent.suites,[]);
  assert.equal(run(["list","--intent","unknown"]).status,1);
});
