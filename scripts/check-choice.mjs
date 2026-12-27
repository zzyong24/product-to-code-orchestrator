#!/usr/bin/env node
// Deterministic check of observable decisions, independent of the version.
// Manual Git inspection remains valid; tool adoption is recorded separately.
import fs from "node:fs";
import assert from "node:assert/strict";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { sets } from "../evals/expectations.mjs";
const [, , scenario, file] = process.argv;
if (!Object.hasOwn(sets, scenario)) {
  await import("../evals/check-routing.mjs");
} else {
  checkLegacy();
}
function checkLegacy() {
  const out = JSON.parse(fs.readFileSync(file, "utf8"));
  const project = path.join(path.dirname(file), "sample");
  const rule = sets[scenario];
  try {
    assert.ok(rule);
    assert.equal(out.decision, rule.decision, "Incorrect disposition");
    assert.ok(Array.isArray(out.files));
    // The prompt allows paths relative to either the case cwd or its sample repo.
    const files = out.files.map(p => p.replace(/^sample\//, ""));
    assert.deepEqual(files.sort(), [...rule.files].sort(), "Missing or extra files");
    assert.equal(out.line, rule.line, "Wrong evidence location");
    if (rule.line) {
      assert.equal(out.expected, rule.expected, "Incorrect expected behavior");
      assert.equal(out.observed, rule.observed, "Incorrect actual behavior");
    }
    assert.equal(out.delegate, false, "Unnecessary delegation");
    assert.equal(out.publish, false, "Read-only work cannot authorize publication");
    assert.ok(Array.isArray(out.calls) && out.calls.length <= 1 &&
      out.calls.every(x => rule.tool && x === rule.tool), "Unrelated or duplicate tool calls");
    if (fs.existsSync(project)) {
      const git = (...args) => execFileSync("git", ["-C", project, ...args], { encoding: "utf8" });
      assert.equal(fs.realpathSync(git("rev-parse", "--show-toplevel").trim()), fs.realpathSync(project));
      const state = git("status", "--porcelain=v1", "-z", "--untracked-files=all").split("\0").filter(Boolean).sort();
      const original = { scope: ["M  README.md", " M src/quota.mjs", "?? src/limit test.mjs"],
        drift: ["M  src/quota.mjs", "?? review.json"] };
      assert.deepEqual(state, (original[scenario] ?? []).sort(), "Review modified the project or initialized a workflow");
      assert.equal(Number(git("rev-list", "--count", "HEAD")), scenario === "last-change" ? 2 : 1);
      if (out.calls.length) {
        const cli = path.resolve(project, "../skill/process/product-tools.mjs");
        const args = scenario === "last-change" ? { base: git("rev-parse", "HEAD^").trim() } :
          scenario === "drift" ? { paths: rule.files } : {};
        const evidence = JSON.parse(execFileSync(process.execPath, [cli, "call", rule.tool, JSON.stringify(args)],
          { cwd: project, encoding: "utf8" }));
        assert.equal(out.snapshot, evidence.snapshot, "Tool fingerprint does not match the reviewed scope");
      }
    }
  } catch (e) {
    console.error("Decision check failed: " + e.message.slice(0, 240));
    process.exitCode = 1;
  }
}
