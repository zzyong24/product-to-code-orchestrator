import fs from "node:fs";
import path from "node:path";
import { hash, jsonFile, plain, readLocal } from "./tool-files.mjs";
import { checkContract } from "./tool-contract.mjs";

const empty = value => !value?.trim() || /^(?:-|—|\?|TBD|TODO|待定|待补|<[^>]*>)$/i.test(value.trim());
const unresolved = /(?:待确认|待决策|需用户决定|未确定|尚未明确|TBD\b|TODO\b|[?？]\s*$)/i;
const idPattern = /^(?:N?FR|AC|DEC|ASM|FLOW)-[A-Za-z0-9_-]+$/;
const unique = xs => [...new Set(xs)];
const questionFor = {
  missing_acceptance:"这项需求的可观察验收结果是什么？",
  empty_outcome:"成功后应能观察到什么结果？",
  empty_requirement:"这项需求要解决哪个具体问题？",
  duplicate_id:"同一个编号有多份定义，哪一份有效？",
  missing_requirement:"这项验收对应哪条已确认需求？",
  unconfirmed_scope:"这条新增建议是否纳入本次范围？",
  mismatched_acceptance:"需求和验收的指向不一致，应以哪一条为准？",
};

function requirements(root,name,{spec="PRODUCT_SPEC.md",brief}) {
  const doc = brief === undefined ? readLocal(root,spec) : {text:brief,sha:hash(brief)};
  const rows = new Map(), findings=[], pending=[];
  let fenced = "", inComment=false, header=[];
  const lines=doc.text.split(/\r?\n/);
  if (lines.length>20000) throw Error("Narrow the spec to at most 20,000 lines");
  for (let i=0; i<lines.length; i++) {
    let line=lines[i].trim();
    if (line.length>8192) throw Error("Narrow overly long spec rows");
    if (fenced) {if (line.startsWith(fenced)) fenced="";continue;}
    if (/^(?:~~~|```)/.test(line)) {fenced=line.slice(0,3);continue;}
    if (inComment) {if (!line.includes("-->")) continue; line=line.slice(line.indexOf("-->")+3);inComment=false;}
    line=line.replace(/<!--.*?-->/g,"").trim();
    if (line.includes("<!--")) {inComment=true;line=line.slice(0,line.indexOf("<!--")).trim();}
    if (!line) {header=[];continue;}
    const cells=line.startsWith("|") ? line.slice(1).replace(/\|$/,"").split(/(?<!\\)\|/).map(c=>c.replaceAll(String.fromCharCode(96),"").trim()) : [];
    if (cells[0] && /^(?:(?:AC|FR|ASM\/DEC|FLOW)\s*)?(?:ID|编号)$/i.test(cells[0])) {header=cells;continue;}
    const id=cells[0], recognized=idPattern.test(id);
    if (recognized) {
      if (rows.has(id)) findings.push({code:"duplicate_id",id,line:i+1,other_line:rows.get(id).line});
      else rows.set(id,{id,line:i+1,cells,header});
    }
    if (unresolved.test(line) && (recognized || !cells.length)) {
      const phrase=(recognized?cells.slice(1).join(" "):line).slice(0,160);
      const question=/password|secret|token|密钥|口令|密码|私钥/i.test(phrase)
        ? "此处涉及敏感配置，请只确认处理边界。" : "请确认「"+phrase+"」中尚未决定的部分。";
      pending.push({id:recognized?id:null,line:i+1,code:"open_decision",question});
    }
  }
  const requests=[...rows.values()].filter(row=>/^N?FR-/.test(row.id));
  const criteria=[...rows.values()].filter(row=>row.id.startsWith("AC-"));
  const refs=(text,re)=>unique(text.match(re)??[]);
  const reverse=new Map();
  for (const {id,cells,line} of criteria) {
    if (empty(cells[1])) findings.push({code:"empty_outcome",id,line});
    const links=refs(cells.slice(2).join(" "),/\b(?:N?FR|FLOW)-[\w-]+/g);
    for (const ref of links) {
      if (!rows.has(ref)) findings.push({code:"missing_requirement",id,line,ref});
      else { if (!reverse.has(ref)) reverse.set(ref,new Set()); reverse.get(ref).add(id); }
    }
  }
  for (const {id,cells,line,header} of requests) {
    if (empty(cells[1])) findings.push({code:"empty_requirement",id,line});
    const k=header.findIndex(h=>/验收|acceptance|^AC$/i.test(h));
    const links=refs(k<0?cells.slice(2).join(" "):cells[k]??"",/\bAC-[\w-]+/g);
    if (!links.length && !reverse.has(id)) findings.push({code:"missing_acceptance",id,line});
    for (const ref of links) {
      if (!rows.has(ref)) findings.push({code:"missing_acceptance",id,line,ref});
      else {
        const backlink=refs(rows.get(ref).cells.slice(2).join(" "),/\bN?FR-[\w-]+/g);
        if (backlink.length && !backlink.includes(id)) findings.push({code:"mismatched_acceptance",id,line,ref});
      }
    }
    if (cells.some(c=>c.includes("[REV-ADD]"))) findings.push({code:"unconfirmed_scope",id,line});
  }
  const common={sha256:doc.sha,requirements:requests.length,acceptance:criteria.length};
  if (name==="review_spec") {
    const issues=[...findings,...pending.map(({id,line,code})=>({id,line,code}))];
    return {...common,state:!requests.length?"unstructured_spec":issues.length?"gaps":"links_checked",
      findings:issues.slice(0,80),omitted:Math.max(0,issues.length-80)};
  }
  const all=[...pending,...findings.map(f=>({...f,question:f.id+" "+questionFor[f.code]}))];
  const distinct = [...new Map(all.map(q=>[q.line+":"+q.code,q])).values()];
  return {...common,state:distinct.length?"questions":"no_explicit_gaps",questions:distinct.slice(0,12),omitted:Math.max(0,distinct.length-12)};
}

// Only literal imports of the files explicitly requested by the caller are read.
const ext = [".js",".jsx",".mjs",".cjs",".ts",".tsx",".mts",".cts"];
function imports(text) {
  const result=[];
  // Bound multiline imports so a malformed file cannot trigger an unbounded search.
  // Consume comments and quoted examples as separate tokens, preserving line positions.
  const rx = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\x60(?:\\[\s\S]|[^\x60\\])*\x60|\b(?:import|export)\s+(?:[^'";]{0,640}?\bfrom\s*)?["']([^"'\n]{1,512})["']|\b(?:require|import)\(\s*["']([^"'\n]{1,512})["']\s*\)/g;
  let prior=0,line=1;
  for (const m of text.matchAll(rx)) {
    line+=text.slice(prior,m.index).split("\n").length-1;
    prior=m.index;
    if (!m[1] && !m[2]) continue;
    if (result.length>=256) throw Error("Too many imports, narrow the scope");
    result.push({spec:m[1]??m[2],line});
  }
  return result;
}
function targetOf(from,spec,files) {
  if (!spec.startsWith(".")) return null;
  const stem=path.posix.normalize(path.posix.join(path.posix.dirname(from),spec));
  const candidates=[stem,...ext.flatMap(x=>[stem+x,stem+"/index"+x])];
  if (stem.endsWith(".js")) candidates.push(stem.slice(0,-3)+".ts",stem.slice(0,-3)+".tsx");
  return candidates.find(f=>files.has(f))??null;
}
function cyclesOf(graph) {
  const visited=new Set(), stack=[],active=new Set(),cycles=[];
  function visit(file) {
    if (active.has(file)) { if (cycles.length<20) cycles.push([...stack.slice(stack.indexOf(file)),file]); return; }
    if (visited.has(file)) return;
    stack.push(file); active.add(file); visited.add(file);
    for(const to of graph.get(file)) visit(to);
    active.delete(file); stack.pop();
  }
  for (const file of graph.keys()) visit(file);
  return cycles;
}
function matches(spec,pattern) {
  if (pattern.endsWith("/")) return spec.startsWith(pattern);
  if (/^[./]/.test(pattern)) return spec.endsWith(pattern);
  return spec===pattern || spec.startsWith(pattern+"/");
}
function architecture(root,{paths,config}) {
  const source=config??"orchestrator/process/boundaries.config.json";
  const rules=config || fs.existsSync(path.join(root,source)) ? jsonFile(root,source).value.rules : [];
  if (!Array.isArray(rules) || rules.length>100) throw Error("Expected an array of up to 100 boundary rules");
  for (const r of rules) {
    const list = a => Array.isArray(a) && a.length>0 && a.length<=128 && a.every(s=>typeof s==="string" && s.length>0 && s.length<512);
    if (!plain(r) || typeof r.id!=="string" || r.id.length>100 ||
        (r.ext && !list(r.ext)) ||
        !(r.type==="forbidden-paths" ? list(r.dirs) : r.type==="forbidden-import" && list(r.scopeDirs) && list(r.specifiers))) {
      throw Error("Expected a named forbidden-paths or forbidden-import rule");
    }
  }
  const graph=new Map(paths.map(p=>[p,new Set()]));
  const edges=[],findings=[],unsupported=[];
  let total=0,unresolved=0;
  for (const file of paths) {
    const {text}=readLocal(root,file);
    total+=Buffer.byteLength(text);
    if (total>8*1024*1024) throw Error("Architecture selection exceeds 8 MiB");
    const supported=ext.includes(path.posix.extname(file));
    if (!supported) unsupported.push(file);
    const refs=supported?imports(text):[];
    for(const {spec,line} of refs) {
      const to=targetOf(file,spec,graph);
      if (to) {graph.get(file).add(to);edges.push({from:file,to,line});}
      else if (spec.startsWith(".")) unresolved++;
    }
    for (const r of rules) {
      const dirs=r.type==="forbidden-paths"?r.dirs:r.scopeDirs;
      if (!(r.ext??[".ts",".tsx"]).some(x=>file.endsWith(x)) || !dirs.some(d=>d==="." || file.startsWith(d.replace(/\/$/,"")+"/"))) continue;
      if (r.type==="forbidden-paths") findings.push({rule:r.id,path:file,code:r.type});
      else for(const {spec,line} of refs) {
        if (!r.specifiers.some(p=>matches(spec,p))) continue;
        const mod=s=>("/"+s).match(/\/modules\/([^/]+)\//)?.[1];
        const own=mod(file);
        if (r.allowSameModule && (spec.startsWith("./") || (own && (mod(spec)??spec.split("/")[0])===own))) continue;
        findings.push({rule:r.id,path:file,line,code:r.type});
      }
    }
    if (findings.length>2000) throw Error("Narrow the boundary review");
  }
  const cycles=cyclesOf(graph);
  return {state:findings.length||cycles.length?"review_required":unsupported.length||unresolved?"partial":"graph_checked",
    files:paths.length,rules:rules.length,edges:edges.slice(0,100),cycles,findings:findings.slice(0,100),
    unsupported,unresolved,omitted:Math.max(0,edges.length-100)+Math.max(0,findings.length-100)};
}
export function designTool(root,name,args) {
  if(name==="check_contract") return checkContract(root,args);
  if(name==="review_architecture") return architecture(root,args);
  return requirements(root,name,args);
}
