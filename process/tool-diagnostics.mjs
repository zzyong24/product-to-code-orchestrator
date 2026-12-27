// Evidence-only diagnostics. Raw stack traces, logs, file contents and values stay local.
import path from "node:path";
import { changeReview, safePath } from "./change-review.mjs";
import { readLocal, fileInfo, sensitivePath } from "./tool-files.mjs";

const categories = [
  ["timeout", /timed?\s*out|timeout(?:error|exception)?\b|ETIMEDOUT/i],
  ["dependency", /module_not_found|modulenotfounderror|cannot find (?:package|module)|no module named|command not found/i],
  ["syntax", /syntaxerror|unexpected token|parse error|compilation failed/i],
  ["assertion", /assertionerror|assert(?:ion)? failed|ERR_ASSERTION|expected .+ to (?:be|equal)/i],
  ["permission", /permission denied|\bEACCES\b|\bEPERM\b/i],
  ["test_failure", /(?:^|\n)(?:not ok\b|FAILED\b|FAIL\b)|\b[1-9]\d* failed\b/i],
  ["runtime", /\b(?:TypeError|ReferenceError|ValueError|KeyError|panic:|RuntimeError)\b/i],
];

export function diagnoseText(root, text) {
  const clipped = text.split("\n").slice(0,10000).map(line=>line.slice(0,2048).replace(/\x1b\[[0-9;]*m/g,""));
  const category = categories.find(([,rx])=>clipped.some(l=>rx.test(l)));
  const frames = [], seen = new Set();
  const prefix = root + path.sep;
  let lookups = 0;
  for (const [i,line] of clipped.entries()) {
    if (frames.length >= 30 || lookups >= 120) break;
    // Keep only stack locations resolving to regular local files.
    const raw = line.replaceAll("file://" + prefix, "").replaceAll(prefix,"");
    const match = raw.match(/File "([^"]+)", line (\d+)/) ??
      raw.match(/(?:^|[\s(])((?:\.\/)?[\p{L}\p{N}_@.\-\/]+\.[a-z0-9]{1,9}):(\d+)(?::\d+)?/iu);
    if (!match) continue;
    const file = match[1].replace(/^\.\//,""), loc = Number(match[2]);
    if (!safePath(file) || !Number.isSafeInteger(loc) || loc < 1 || seen.has(file+":"+loc)) continue;
    try { lookups++; fileInfo(root,file); } catch { continue; }
    seen.add(file+":"+loc);
    frames.push({path:file,line:loc,log_line:i+1});
  }
  return { category:category?.[0] ?? "unknown",
    evidence_line:category ? clipped.findIndex(line=>category[1].test(line))+1 : null, frames,
    partial:text.split("\n").length > clipped.length || text.split("\n").some(s=>s.length>2048) };
}

const locks = new Map([
  ["package.json",["package-lock.json","pnpm-lock.yaml","yarn.lock","bun.lock","bun.lockb","npm-shrinkwrap.json"]],
  ["Cargo.toml",["Cargo.lock"]],["go.mod",["go.sum"]],["pyproject.toml",["poetry.lock","uv.lock","pdm.lock"]],
  ["Gemfile",["Gemfile.lock"]],["composer.json",["composer.lock"]],
]);
function securityReview(changes) {
  const findings=[];
  const files = new Set(changes.files.map(f=>f.path));
  for(const file of files) {
    const base=path.posix.basename(file);
    const expected=locks.get(base);
    const flag=code=>findings.push({path:file,code});
    if (sensitivePath(file)) flag("sensitive_path");
    if (expected && !expected.some(lock=>files.has(path.posix.join(path.posix.dirname(file),lock)) || files.has(lock))) flag("dependency_lock_review");
    if (/(?:^|\/)(?:auth|authz|permissions?|roles?|polic(?:y|ies)|session|credentials)(?:[.\/_-]|$)/i.test(file)) flag("authorization_tests_required");
    if (/^(?:\.github\/workflows\/|\.gitlab-ci\.|infra\/)|(?:^|\/)Dockerfile(?:\.|$)/i.test(file)) flag("deployment_permissions_review");
  }
  return {state:findings.length?"review_required":changes.state==="changes"?"paths_checked":changes.state,
    scope:"path metadata only",snapshot:changes.snapshot,omitted:changes.omitted,inspected:files.size,
    incomplete:changes.omitted>0 || changes.state==="incomplete",findings};
}

export function diagnosticTool(root,name,args) {
  if (name==="review_security") return securityReview(changeReview(root,args,false));
  const { text,sha }=readLocal(root,args.log);
  const evidence={log_sha256:sha,...diagnoseText(root,text)};
  if (name==="diagnose_failure") return {state:"log_checked",...evidence};
  const changes=changeReview(root,args,true);
  const candidates=[];
  for (const frame of evidence.frames) {
    const file=changes.files.find(f=>f.path===frame.path);
    if (!file) continue;
    const changed_line = file.hunks?.some(({after:[start,count]})=>frame.line>=start && frame.line<start+count) ?? null;
    candidates.push({...frame,changed_line});
  }
  candidates.sort((a,b)=>Number(b.changed_line)-Number(a.changed_line));
  return {state:candidates.length?"candidates":"no_overlap",...evidence,snapshot:changes.snapshot,
    omitted:changes.omitted,incomplete:changes.state==="incomplete" || changes.omitted>0 || evidence.partial,
    candidates, next:candidates.length?"Reproduce the failing path before assigning cause":"Check reproduction, dependencies and unchanged callers"};
}
