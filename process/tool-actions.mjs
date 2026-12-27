// An operator opts into exactly named suites and exact file paths at launch.
// A project, a tool call or an MCP notification cannot extend the grant.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { safePath } from "./change-review.mjs";
import { hash, plain, readLocal, sensitivePath } from "./tool-files.mjs";

const sourceFile = name => safePath(name) && !sensitivePath(name) &&
  !name.split("/").some(p => p.startsWith(".") || ["orchestrator","node_modules","vendor"].includes(p)) &&
  /\.(?:[cm]?[jt]sx?|py|go|java|kt|rs|swift|m|mm|c|cpp|h|hpp|cs|rb|php|vue|svelte|css|scss|html|dart|scala|sh|lua)$/i.test(name);

export function readPolicy(root, file) {
  if (!path.isAbsolute(file)) throw Error("Specify an absolute host policy outside the project");
  const resolved = fs.realpathSync(file);
  const rel = path.relative(root, resolved);
  const st = fs.lstatSync(file);
  if (!(rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) || !st.isFile() || st.nlink !== 1 ||
      st.size > 65536 || (st.mode & 0o022) || (process.getuid && ![0,process.getuid()].includes(st.uid))) {
    throw Error("Use a regular, owner-controlled policy outside the project");
  }
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  let obj;
  try {
    const actual = fs.fstatSync(fd);
    if (actual.dev !== st.dev || actual.ino !== st.ino || actual.mode !== st.mode || actual.size !== st.size ||
        actual.nlink !== 1 || actual.uid !== st.uid || fs.realpathSync(file) !== resolved) throw Error("Policy changed while opening");
    const data = Buffer.alloc(st.size + 1);
    if (fs.readSync(fd, data, 0, data.length, 0) !== st.size) throw Error("Policy changed while reading");
    obj = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, st.size)));
  } catch { throw Error("Expected stable, valid policy JSON"); }
  finally { fs.closeSync(fd); }
  if (!plain(obj) || obj.root !== root || Object.keys(obj).some(k => !["root","suites","write_files"].includes(k))) {
    throw Error("Policy must bind the exact canonical project root");
  }
  const { suites = {}, write_files = [] } = obj;
  if (!plain(suites) || Object.keys(suites).length > 64 || !Array.isArray(write_files) || write_files.length > 64 ||
      !write_files.every(sourceFile)) throw Error("Invalid host suites or write_files");
  for (const [name,s] of Object.entries(suites)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(name) || !plain(s) ||
        Object.keys(s).some(k=>!["argv","timeout_ms"].includes(k)) || !Array.isArray(s.argv) ||
        s.argv.length < 1 || s.argv.length > 128 || !s.argv.every(v=>typeof v==="string" && v.length <= 4096 && !v.includes("\0")) ||
        !path.isAbsolute(s.argv[0]) || !Number.isSafeInteger(s.timeout_ms ?? 60000) ||
        (s.timeout_ms ?? 60000) < 100 || (s.timeout_ms ?? 60000) > 600000) throw Error("Invalid fixed test suite");
    if (!fs.statSync(s.argv[0]).isFile()) throw Error("Expected executable test runner");
    fs.accessSync(s.argv[0], fs.constants.X_OK);
  }
  return {root,suites,write_files};
}

function refactor(root, {file,before,after,apply = false,preview_id}, policy) {
  if (!sourceFile(file) || !before.trim() || !after.trim() || before === after) throw Error("Expected a focused change in a source file");
  if (apply && !policy?.write_files?.includes(file)) throw Error("Host did not enable writes to this file");
  if (apply !== Boolean(preview_id)) throw Error("Apply requires both apply=true and a preview_id");
  const original = readLocal(root,file);
  if (original.stat.nlink !== 1) throw Error("Refusing to replace hard-linked files");
  const writable = (original.stat.mode & 0o222) !== 0;
  if (apply) {
    if (!writable) throw Error("Refusing to replace a read-only file");
    fs.accessSync(original.full, fs.constants.W_OK);
  }
  const id = hash(JSON.stringify([root,file,original.sha,before,after]));
  if (apply && preview_id !== id) throw Error("stale preview: read the file and preview this exact edit again");
  const position = original.text.indexOf(before);
  if (position < 0 || position !== original.text.lastIndexOf(before)) throw Error("The original snippet must match exactly once");
  const updated = original.text.slice(0,position) + after + original.text.slice(position + before.length);
  if (Buffer.byteLength(updated) > 1024 * 1024) throw Error("Result would exceed the source limit");
  const result = { file, line: original.text.slice(0, position).split("\n").length, before_sha: original.sha,
    after_sha: hash(updated), preview_id:id, removed_lines:before.split("\n").length, inserted_lines:after.split("\n").length,
    requires: ["check semantic equivalence","rerun affected tests"] };
  if (!apply) return {state:"preview", ...result, write_enabled:writable && (policy?.write_files?.includes(file) ?? false)};
  // O_EXCL serializes this tool's writers. Never remove someone else's lock.
  const temp = path.join(path.dirname(original.full), ".product-edit-" + hash(file).slice(0,20));
  const fd = fs.openSync(temp,"wx",0o600);
  let moved = false;
  try {
    fs.writeFileSync(fd,updated);
    fs.fchmodSync(fd,original.stat.mode & 0o777);
    fs.fsyncSync(fd);
    const current = readLocal(root,file);
    if (current.sha !== original.sha || current.stat.ino !== original.stat.ino || current.stat.dev !== original.stat.dev ||
        current.stat.mode !== original.stat.mode || current.stat.nlink !== 1) throw Error("stale preview: concurrent changes detected");
    fs.renameSync(temp, original.full);
    moved = true;
  } finally {
    fs.closeSync(fd);
    if (!moved) fs.unlinkSync(temp);
  }
  if (readLocal(root,file).sha !== result.after_sha) throw Error("Post-write check failed; inspect current file before retrying");
  return {state:"applied", ...result};
}

async function runSuite(root, suite, config) {
  const { diagnoseText } = await import("./tool-diagnostics.mjs");
  const [executable,...args] = config.argv;
  const env = { CI:"1", NO_COLOR:"1" };
  for (const key of ["PATH","LANG","LC_ALL","TMPDIR","TEMP","TMP","SYSTEMROOT"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const start = Date.now(), digest = createHash("sha256");
  const grouped = process.platform !== "win32";
  return new Promise((resolve,reject)=>{
    const child = spawn(executable,args,{cwd:root,shell:false,env,stdio:["ignore","pipe","pipe"],detached:grouped});
    let reason, bytes=0;
    const captured=[];
    function stop(why) {
      if (reason) return;
      reason=why;
      if (!child.pid) return;
      try {
        if (grouped) process.kill(-child.pid,"SIGKILL");
        else child.kill("SIGKILL");
      } catch (e) { if (e.code !== "ESRCH") child.kill("SIGKILL"); }
    }
    const timeout = setTimeout(()=>stop("timed_out"),config.timeout_ms ?? 60000);
    for (const stream of [child.stdout,child.stderr]) stream.on("data", chunk=>{
      if (reason) return;
      bytes += chunk.length;
      if (bytes > 1024*1024) { stop("output_limit"); return; }
      digest.update(chunk);
      captured.push(chunk);
    });
    child.once("error",()=>{ clearTimeout(timeout); reject(Error("Could not start the configured test runner")); });
    child.once("close",(exit_code,signal)=>{
      clearTimeout(timeout);
      const text = Buffer.concat(captured).toString("utf8");
      const summary = text.replace(/\r/g, "").replace(/\x1b\[[0-9;]*m/g, "");
      const empty = /^(?:[#ℹ]\s*)?tests\s+0\s*$|^1\.\.0\b|no tests (?:ran|found|collected)|^(?:running )?0 tests\b/im.test(summary)
        || (/^(?:[#ℹ]\s*)?pass\s+0\s*$/im.test(summary) && /^(?:[#ℹ]\s*)?(?:skipped|todo)\s+[1-9]\d*/im.test(summary));
      const state = reason ?? (exit_code !== 0 ? "failed" : empty ? "no_tests" : "passed");
      resolve({ state,suite,exit_code,signal,duration_ms:Date.now()-start,output_sha256:digest.digest("hex"),
        output_complete:!reason, ...(state==="failed" && {diagnosis:diagnoseText(root,text)}) });
    });
  });
}

export function actionTool(root,name,args,policy) {
  if (name==="refactor_code") return refactor(root,args,policy);
  const suites = policy?.suites ?? {};
  if (!args.suite) return {state:"suite_list",suites:Object.keys(suites).sort(),executed:false};
  if (!Object.hasOwn(suites,args.suite)) throw Error("Test suite is not enabled by the host policy");
  return runSuite(root,args.suite,suites[args.suite]);
}
