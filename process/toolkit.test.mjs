import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { callTool } from "./product-tools.mjs";
import { catalog, selection } from "./tool-catalog.mjs";
import { REQUIRED_SECTIONS } from "./prctl.mjs";

const cli = fileURLToPath(new URL("./product-tools.mjs", import.meta.url));
const expected = ["review_spec", "clarify_requirements", "review_architecture", "check_contract", "inspect_impact",
  "investigate_bug", "refactor_code", "review_code", "review_ui", "review_security", "run_tests",
  "diagnose_failure", "verify_behavior", "check_readiness", "review_pr"];

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "toolkit test 中文 "));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(fs.realpathSync(tmp), "sample project");
  fs.mkdirSync(root);
  const git = (...args) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=x@example.test",
    "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", ...args], { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), typeof value === "string" ? value : JSON.stringify(value));
  };
  const read = f => fs.readFileSync(path.join(root, f), "utf8");
  const policy = path.join(fs.realpathSync(tmp), "host.json");
  const allow = obj => fs.writeFileSync(policy, JSON.stringify({ root, ...obj }));
  const call = (name, args = {}) => callTool(root, name, args);
  function invoke(name, args = {}, withPolicy = true) {
    const run = spawnSync(process.execPath, [cli, "--root", root, ...(withPolicy ? ["--policy", policy] : []),
      "call", name, JSON.stringify(args)], { timeout: 15000, encoding: "utf8" });
    assert.ok(run.status === 0 || run.status === 1, run.stderr + run.error);
    const out = JSON.parse(run.stdout);
    assert.equal(run.status, out.error ? 1 : 0, run.stderr + run.stdout);
    return out;
  }
  write("src/logic.js", "const count = 1;\nexport const value = count;\n");
  git("add", "."); git("commit", "-qm", "baseline");
  return { root, git, call, write, read, invoke, allow, policy };
}

test("all fifteen tools are reachable and each recommendation fits its stage", () => {
  assert.deepEqual(catalog.map(t => t.name).sort(), [...expected].sort());
  const seen = new Set();
  for (const stage of ["plan","contract","design","build","ship"]) {
    for (const intent of [undefined,"bug","refactor","test","security","pr","ui"]) {
      for (const ui of [true,false]) {
        const p = selection({ stage, ui, intent });
        assert.ok(p.available_tools.length >= 3 && p.available_tools.length <= 5);
        assert.equal(new Set(p.available_tools).size,p.available_tools.length);
        p.available_tools.forEach(t => seen.add(t));
        if (stage === "build") assert.ok(p.required_checks.includes("task_pr_and_ci"));
        if (ui && ["build","ship"].includes(stage)) assert.ok(p.required_checks.includes("real_ui_journey"));
      }
    }
  }
  assert.deepEqual([...seen].sort(), [...expected].sort());
  const plan = selection({ stage: "plan" });
  assert.ok(plan.available_tools.includes("review_spec") && !plan.available_tools.includes("run_tests"));
  assert.ok(selection({ stage:"build", intent:"bug" }).available_tools.includes("investigate_bug"));
});

test("spec links and clarification are evidence-based and ignore examples", async t => {
  const { write,call } = fixture(t);
  const spec = "| ID | 用户需要 | 删除影响 | 来源 | 验收入口 |\n|---|---|---|---|---|\n" +
    "| FR-1 | 上传 | 无法上传 | 用户 | AC-1 |\n| FR-2 | 导出 | 无法导出 | 用户 | AC-9 |\n\n" +
    "| AC ID | 可观察条件 | 关联 FR | 证据方式 |\n|---|---|---|---|\n| AC-1 | 能读回 | FR-1 | 实测 |\n";
  write("PRODUCT_SPEC.md",spec + "\n~~~md\n| AC-9 | example | FR-2 | placeholder |\n~~~\n");
  const review = await call("review_spec");
  assert.ok(review.findings.some(f => f.code === "missing_acceptance" && f.id === "FR-2" && f.line === 4));
  const questions = (await call("clarify_requirements")).questions;
  assert.deepEqual(questions.map(q => q.id), ["FR-2"]);
  write("PRODUCT_SPEC.md",spec + "| AC-9 | 可下载 | FR-2 | 实测 |\n");
  assert.deepEqual((await call("clarify_requirements")).questions,[]);
  assert.equal((await call("review_spec")).state, "links_checked");
  const brief = await call("clarify_requirements", { brief: "下载条数上限待确认，不能超过 50 条。" });
  assert.match(brief.questions[0].question,/不能超过 50/);
  assert.notEqual((await call("review_spec",{spec:"src/logic.js"})).state,"links_checked");
});

test("architecture reports scoped imports, cycles and boundary violations without evaluating code", async t => {
  const {write,call}=fixture(t);
  write("src/a.js","import './b.js';\nimport { send } from 'private-api/client';\n");
  write("src/b.js","export { a } from './a.js';\n");
  write("orchestrator/process/boundaries.config.json",{rules:[{id:"R1",type:"forbidden-import",scopeDirs:["src"],specifiers:["private-api"],ext:[".js"]}]});
  const r = await call("review_architecture",{paths:["src/a.js","src/b.js"]});
  assert.equal(r.cycles.length,1);
  assert.ok(r.findings.some(f=>f.rule==="R1" && f.line===2 && f.path==="src/a.js"));
  write("src/b.js","export const b = 4;\n");
  assert.equal((await call("review_architecture",{paths:["src/a.js","src/b.js"]})).cycles.length,0);
});

test("service and OpenAPI contracts detect removed operations, tighter requests and response drift", async t => {
  const {write,call}=fixture(t);
  const op={id:"API-1",caller:"web",provider:"posts",permission:"owner",errors:["NOT_FOUND"],
    request:{required:["slug"]},response:{properties:{title:{type:"string"}}}};
  write("new.json",{operations:[{...op,request:{required:["slug","id"]},response:{properties:{}}}]});
  write("old.json",{operations:[op,{...op,id:"API-2"}]});
  const r=await call("check_contract",{contract:"new.json",previous:"old.json"});
  assert.deepEqual(new Set(r.findings.map(f=>f.code)),new Set(["operation_removed","new_required_input","response_removed"]));
  write("openapi.json",{openapi:"3.0.3",paths:{"/post":{get:{responses:{"200":{description:"ok"}}}}}});
  assert.ok((await call("check_contract",{contract:"openapi.json"})).findings.some(f=>f.code==="missing_error_response"));
  write("broken.json",{operations:[]});
  await assert.rejects(call("check_contract",{contract:"broken.json"}));
});

test("a failing log can be diagnosed without a repository diff and intersected with current edits", async t=>{
  const {call,write}=fixture(t);
  write("run.log","not ok 1 - quota\nAssertionError: hiddenValue\n    at check (src/logic.js:2:9)\n# fail 1\n");
  const d=await call("diagnose_failure",{log:"run.log"});
  assert.equal(d.category,"assertion");
  assert.ok(!JSON.stringify(d).includes("hiddenValue"));
  assert.equal((await call("investigate_bug",{log:"run.log"})).candidates.length,0);
  write("src/logic.js","const count = 1;\nexport const value = count + 1;\n");
  const r=await call("investigate_bug",{log:"run.log"});
  assert.equal(r.candidates[0].line,2);
  assert.equal(r.candidates[0].path,"src/logic.js");
  assert.equal(r.candidates[0].changed_line,true);
  write("run.log","all tests completed\n");
  assert.equal((await call("diagnose_failure",{log:"run.log"})).category,"unknown");
});

test("defensive review flags changed manifests lacking a companion lockfile and does not expose values", async t=>{
  const {call,write}=fixture(t);
  write("package.json",{name:"test",dependencies:{demo:"1.2.3"}});
  write(".env.local","SYNTHETIC=privateFixture\n");
  const r=await call("review_security");
  assert.ok(r.findings.some(f=>f.code==="dependency_lock_review"));
  assert.ok(r.findings.some(f=>f.code==="sensitive_path"));
  assert.ok(!JSON.stringify(r).includes("privateFixture"));
  write("package-lock.json",{});
  assert.ok(!(await call("review_security")).findings.some(f=>f.code==="dependency_lock_review"));
});

test("refactor has preview, exact-file authority, stale guard, no staging and a reversible edit", async t=>{
  const {root,read,write,git,invoke,allow,call}=fixture(t);
  const file="src/logic.js";
  const input={file,before:"const count = 1;",after:"const count = 1 + 0;"};
  const original=read(file);
  const preview=await call("refactor_code",input);
  assert.equal(preview.state,"preview");
  assert.equal(preview.line,1);
  assert.equal(read(file),original);
  const apply={...input,apply:true,preview_id:preview.preview_id};
  assert.ok(invoke("refactor_code",apply,false).error);
  allow({write_files:["src/other.js"]});
  assert.ok(invoke("refactor_code",apply).error);
  allow({write_files:[file]});
  assert.ok(invoke("refactor_code",{...apply,after:"different"}).error);
  write(file, original+"// newer\n");
  assert.match(invoke("refactor_code",apply).error,/stale/);
  write(file,original);
  const r=invoke("refactor_code",apply);
  assert.equal(r.state,"applied");
  assert.equal(read(file),original.replace(input.before,input.after));
  assert.equal(git("diff","--cached","--name-only"),"");
  assert.ok(invoke("refactor_code",apply).error);
  const undo={file,before:input.after,after:input.before};
  const back=await call("refactor_code",undo);
  assert.equal(invoke("refactor_code",{...undo,apply:true,preview_id:back.preview_id}).state,"applied");
  assert.equal(read(file),original);
  assert.equal(git("status","--porcelain"),"");
  await assert.rejects(call("refactor_code",{file,before:"count",after:"n"}));
  fs.linkSync(path.join(root,file),path.join(root,"duplicate.js"));
  await assert.rejects(call("refactor_code",input));
});

test("run_tests executes only root-bound host suites, tracks failures, timeout, environment and empty runs", async t=>{
  const {root,call,allow,invoke,write}=fixture(t);
  const suite="unit";
  const args={suite};
  const policy={suites:{unit:{argv:[process.execPath,"--test","unit.test.cjs"],timeout_ms:6000},
    slow:{argv:[process.execPath,"-e","setTimeout(()=>{},5000)"],timeout_ms:150},
    empty:{argv:[process.execPath,"-e","console.log('1..0\\n# tests 0')"]}}};
  assert.ok(invoke("run_tests",args,false).error);
  await assert.rejects(call("run_tests",{suite,command:"bad"}));
  assert.deepEqual((await call("run_tests")).suites,[]);
  allow({root:path.dirname(root),...policy});
  assert.ok(invoke("run_tests",args).error);
  allow(policy);
  assert.deepEqual(invoke("run_tests").suites.sort(),["empty","slow","unit"]);
  assert.ok(invoke("run_tests",{suite:"missing"}).error);
  write("unit.test.cjs","require('node:test')('fixture',()=>{throw new Error('hiddenFailure')})\n");
  const fail=invoke("run_tests",args);
  assert.equal(fail.state,"failed");
  assert.notEqual(fail.exit_code,0);
  assert.ok(!JSON.stringify(fail).includes("hiddenFailure"));
  write("unit.test.cjs","require('node:test')('fixture',()=>require('node:assert').equal(process.env.PRIVATE_EVAL_VALUE,undefined))\n");
  process.env.PRIVATE_EVAL_VALUE="fixture";
  try {assert.equal(invoke("run_tests",args).state,"passed");}
  finally {delete process.env.PRIVATE_EVAL_VALUE;}
  assert.equal(invoke("run_tests",{suite:"slow"}).state,"timed_out");
  assert.equal(invoke("run_tests",{suite:"empty"}).state,"no_tests");
});

test("verify_behavior checks typed success and error observations bound to current files",async t=>{
  const {call,write}=fixture(t);
  const contract="behavior.json", report="observed.json";
  const cases=[{id:"ok",kind:"success",expected:{saved:true}},{id:"bad",kind:"error",expected:422}];
  write(contract,{watched:["src/logic.js"],cases});
  const seed=await call("verify_behavior",{contract});
  assert.equal(seed.state,"needs_observations");
  const observations=[{id:"ok",actual:{saved:true}},{id:"bad",actual:"422"}];
  write(report,{subject:seed.subject,observations});
  const check=()=>call("verify_behavior",{contract,report});
  assert.equal((await check()).state,"mismatch");
  observations[1].actual=422;
  write(report,{subject:seed.subject,observations});
  assert.equal((await check()).state,"observations_match");
  write(report,{subject:seed.subject,observations:[observations[0]]});
  assert.equal((await check()).state,"mismatch");
  write(report,{subject:seed.subject,observations});
  write("src/logic.js","new code\n");
  assert.equal((await check()).state,"stale");
  write(contract,{watched:["src/logic.js"],cases:[cases[0]]});
  await assert.rejects(check());
});

test("PR and readiness use the existing PR rubric, reject stale heads and cannot merge or mark done", async t=>{
  const {call,write,git,read}=fixture(t);
  const pr="pr.json";
  const body=REQUIRED_SECTIONS.map(s=>"## "+s+"\n"+(s==="片内 review"?"review: 通过 · blocker 0 · nit 0 · 自查":"details")).join("\n");
  const data={state:"OPEN",isDraft:false,headRefOid:git("rev-parse","HEAD"),mergeable:"MERGEABLE",body,
    comments:[],reviewDecision:"APPROVED",statusCheckRollup:[{name:"test",status:"COMPLETED",conclusion:"SUCCESS"}]};
  write(pr,data);
  write("BACKLOG.md","original\n");
  const review=()=>call("review_pr",{pr});
  assert.equal((await review()).state,"evidence_checked");
  data.comments=[{body:"review: 需修复 · blocker 1",createdAt:"2026-01-01"}];
  write(pr,data);
  assert.ok((await review()).blockers.includes("slice_review"));
  data.comments=[]; data.statusCheckRollup=[]; data.headRefOid="f".repeat(40);
  write(pr,data);
  assert.ok((await review()).blockers.includes("stale_head"));
  const r=await call("check_readiness",{pr,ui:true});
  assert.equal(r.state,"blocked");
  assert.ok(r.blockers.includes("real_ui_journey"));
  assert.ok(r.blockers.includes("verification"));
  assert.equal(read("BACKLOG.md"),"original\n");
  assert.ok(!JSON.stringify(r).includes("PASS:"));
});

test("new interfaces fail closed on mode confusion, path traversal, unexpected input and symlinks",async t=>{
  const {call,root,write}=fixture(t);
  write("bad.json","{invalid:privateText");
  fs.symlinkSync("src/logic.js",path.join(root,"go.md"));
  for(const [name,args] of [["review_spec",{spec:"go.md"}],["clarify_requirements",{brief:"hi",spec:"go.md"}],
    ["review_architecture",{paths:["../escape"]}],["check_contract",{contract:"/tmp/file"}],
    ["diagnose_failure",{log:".env"}],["review_pr",{pr:"../pr.json"}],
    ["refactor_code",{file:".git/config",before:"a",after:"b"}],["verify_behavior",{contract:".git/config"}],
    ["check_readiness",{publish:true}],["review_security",{write:true}],["investigate_bug",{log:"../bad"}],
    ["run_tests",{suite:"bad;fake",argv:["not allowed"]}]]) await assert.rejects(call(name,args),undefined,name);
  await assert.rejects(call("check_contract",{contract:"bad.json"}), e=> !e.message.includes("privateText"));
});

test("a UI intent carries UI delivery checks; a security recommendation cannot increase authority", () => {
  for (const stage of ["build", "ship"]) {
    const p = selection({stage, intent:"ui", security:true});
    assert.ok(p.available_tools.includes("review_ui") && p.available_tools.includes("review_security"));
    assert.ok(p.required_checks.includes("real_ui_journey"));
    assert.ok(p.evidence.includes("journey_receipt"));
    assert.ok(p.constraints.includes("host_policy_for_test_or_write"));
  }
});

test("architecture ignores sample imports in comments and strings, and records limited coverage", async t => {
  const {write,call}=fixture(t);
  const paths=["src/a.ts","src/b.ts"];
  write(paths[0], "/* import './b'; */\n// require('./b')\nconst example = \"import './b'\";\nimport './other';\n");
  write(paths[1], "import type { T } from './a';\n");
  const graph=await call("review_architecture",{paths});
  assert.equal(graph.cycles.length,0);
  assert.equal(graph.unresolved,1);
  assert.equal(graph.state,"partial");
  assert.deepEqual(graph.edges,[{from:paths[1],to:paths[0],line:1}]);
});

test("test suite policy is bounded and cannot be loaded from a project or a writable shared file", async t => {
  const {root,write,policy,allow,invoke}=fixture(t);
  const args={suite:"unit"}, local={suites:{unit:{argv:[process.execPath,"-v"]}}};
  const approved=()=>invoke("run_tests",args);
  for (const bad of [
    {suites:{unit:{argv:["node","-v"]}}}, {write_files:["../other.js"]},
    {write_files:[".git/config"]}, {write_files:["orchestrator/process/test.js"]},
    {suites:{unit:{argv:[process.execPath,"-v"],timeout_ms:4}}}, {unexpected:true}
  ]) {
    allow(bad);
    assert.ok(approved().error);
  }
  allow(local);
  fs.chmodSync(policy,0o666);
  assert.ok(approved().error);
  fs.chmodSync(policy,0o600);
  fs.unlinkSync(policy);
  write("policy.json",{root,...local});
  fs.symlinkSync(path.join(root,"policy.json"),policy);
  assert.ok(approved().error);
  const run=spawnSync(process.execPath,[cli,"--root",root,"--policy",path.join(root,"policy.json"),"call","run_tests",JSON.stringify(args)],{encoding:"utf8"});
  assert.equal(run.status,1);
  assert.ok(JSON.parse(run.stdout).error);
});

test("test output cap is enforced even on zero exit and does not repeat project output", t => {
  const {allow,invoke}=fixture(t);
  allow({suites:{flood:{argv:[process.execPath,"-e","process.stdout.write('fixtureSecret'.repeat(100000))"]}}});
  const r=invoke("run_tests",{suite:"flood"});
  assert.equal(r.state,"output_limit");
  assert.equal(r.output_complete,false);
  assert.ok(!JSON.stringify(r).includes("fixtureSecret"));
});

test("local PR and behavior checks can be current but never yield formal approval",async t=>{
  const {git,write,call}=fixture(t);
  write(".gitignore","evidence/\n");git("add",".gitignore");git("commit","-qm","ignore local evidence");
  const body=REQUIRED_SECTIONS.map(s=>"## "+s+"\n"+(s==="片内 review"?"review: 通过 · blocker 0":"ok")).join("\n");
  const data={headRefOid:git("rev-parse","HEAD"),state:"OPEN",isDraft:false,mergeable:"MERGEABLE",
    reviewDecision:"APPROVED",body,comments:[],reviewThreads:[],statusCheckRollup:[{status:"COMPLETED",conclusion:"SUCCESS"}]};
  const pr="evidence/pr.json",contract="evidence/contract.json",report="evidence/report.json";
  write(pr,data);
  write(contract,{watched:["src/logic.js"],cases:[{id:"a",kind:"success",expected:true},{id:"b",kind:"error",expected:false}]});
  const {subject}=await call("verify_behavior",{contract});
  write(report,{subject,observations:[{id:"a",actual:true},{id:"b",actual:false}]});
  const result=await call("check_readiness",{pr,contract,report});
  assert.deepEqual(result.blockers,[]);
  assert.equal(result.state,"requires_delivery_checks");
  assert.equal(result.pr.live,false);
  for(const [input,blocker] of [
    [{state:"CLOSED"},"not_open"], [{reviewDecision:"CHANGES_REQUESTED"},"formal_review"],
    [{mergeable:"UNKNOWN"},"mergeability"], [{reviewThreads:[{isResolved:false}]},"review_threads"],
    [{statusCheckRollup:[{status:"IN_PROGRESS"}]},"checks_pending"],
    [{statusCheckRollup:[{status:"COMPLETED",conclusion:"FAILURE"}]},"checks_failed"],
    [{statusCheckRollup:[]},"checks_missing"],[{body:""},"pr_body"], [{comments:null},"comments_unknown"]
  ]) {
    write(pr,{...data,...input});
    assert.ok((await call("review_pr",{pr})).blockers.includes(blocker),blocker);
  }
});

test("service documents support a fenced contract and surface changes to data types, guarantees and error handling", async t=>{
  const {write,call}=fixture(t);
  const op={id:"store",provider:"store",caller:"ui",permission:"owner",errors:["closed","missing"],
    request:{properties:{count:{type:"number"}}},
    response:{properties:{identifier:{type:"string"}},required:["identifier"]}};
  const block=op=>"# Service\n\n"+String.fromCharCode(96).repeat(3)+"service-contract\n"+
    JSON.stringify({operations:[op]})+"\n"+String.fromCharCode(96).repeat(3)+"\n";
  write("old.md",block(op));
  write("new.md",block({...op,request:{properties:{count:{type:"string"}}},
    errors:["missing"],response:{properties:op.response.properties},required:"not a schema field"}));
  const r=await call("check_contract",{contract:"new.md",previous:"old.md"});
  assert.deepEqual(new Set(r.findings.map(f=>f.code)),new Set(["request_type_changed","response_no_longer_required","error_removed"]));
  write("dup.md",block(op)+block(op));
  await assert.rejects(call("check_contract",{contract:"dup.md"}));
  write("bad.json",{openapi:"3.0.0",paths:{"/test":{get:{parameters:{},responses:{}}}}});
  await assert.rejects(call("check_contract",{contract:"bad.json"}));
});

test("OpenAPI flags obscured references and path parameter drift without reading external documents",async t=>{
  const {write,call}=fixture(t);
  const contract="after.json",previous="before.json";
  const api=(params,resp)=>({openapi:"3.1.0",paths:{"/files":{parameters:params,get:{responses:{"200":{content:{"application/json":{schema:resp}}},"404":{description:"absent"}}}}}});
  write(previous,api([],{type:"object"}));
  write(contract,api([{in:"query",name:"kind",required:true}],{type:"object",properties:{content:{$ref:"./outside.json"}}}));
  const {findings}=await call("check_contract",{contract,previous});
  assert.ok(findings.some(f=>f.code==="references_need_review"));
  assert.ok(findings.some(f=>f.code==="new_required_input" && f.field==="query:kind"));
});

test("an authorized replacement still respects read-only files and malformed Unicode",async t=>{
  const {root,allow,invoke,call,read}=fixture(t);
  const file="src/logic.js",before="const count = 1;",after="const count = 2;";
  const edit={file,before,after}, original=read(file);
  const preview=await call("refactor_code",edit);
  allow({write_files:[file]});
  fs.chmodSync(path.join(root,file),0o444);
  try {
    assert.ok(invoke("refactor_code",{...edit,apply:true,preview_id:preview.preview_id}).error);
    assert.equal(read(file),original);
  } finally { fs.chmodSync(path.join(root,file),0o644); }
  await assert.rejects(call("refactor_code",{...edit,after:"\ud800"}));
});

test("zero collected tests and all-skipped TAP never provide a green suite result",t=>{
  const {allow,invoke}=fixture(t);
  const suite=(body)=>({argv:[process.execPath,"-e","console.log("+JSON.stringify(body)+")"]});
  allow({suites:{empty:suite("running 0 tests\n"),skipped:suite("1..3\n# tests 3\n# pass 0\n# fail 0\n# skipped 3\n")}});
  for(const name of ["empty","skipped"]) assert.equal(invoke("run_tests",{suite:name}).state,"no_tests");
});
