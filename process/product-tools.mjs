#!/usr/bin/env node
// One catalog for the zero-config CLI, context planner and opt-in stdio MCP.
// Only an explicit, operator-controlled launch policy can enable writing or execution.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { safePath, changeReview } from "./change-review.mjs";
import { catalog, selection } from "./tool-catalog.mjs";
import { plain as object, sensitivePath } from "./tool-files.mjs";
import { readPolicy } from "./tool-actions.mjs";

class InvalidInput extends Error {}
function expect(valid, message) { if (!valid) throw new InvalidInput(message); }
function lookup(name) {
  const found = catalog.find(t => t.name === name);
  expect(found, "Unknown tool. Use list.");
  return found;
}
// Check exactly the schema vocabulary used by our catalog. No coercion or extra properties.
function validateField(value, spec, label) {
  const invalid = "Invalid " + label;
  if (spec.type === "object") {
    expect(object(value) && spec.required.every(k => Object.hasOwn(value,k)), invalid + ". Required: " + spec.required.join(", "));
    for (const [key,v] of Object.entries(value)) {
      expect(Object.hasOwn(spec.properties, key), "Unexpected tool argument");
      validateField(v, spec.properties[key], key);
    }
  } else if (spec.type === "array") {
    expect(Array.isArray(value) && value.length >= spec.minItems && value.length <= spec.maxItems &&
      (!spec.uniqueItems || new Set(value).size === value.length), invalid);
    for (const item of value) validateField(item, spec.items, label);
  } else if (spec.type === "integer") {
    expect(Number.isSafeInteger(value) && value >= spec.minimum, invalid);
  } else if (spec.type === "boolean") {
    expect(typeof value === "boolean", invalid);
  } else {
    expect(spec.type === "string" && typeof value === "string" && !value.includes("\0") &&
      value.length >= (spec.minLength ?? 0) && value.length <= (spec.maxLength ?? 1024) &&
      Buffer.from(value, "utf8").toString("utf8") === value &&
      (!spec.pattern || new RegExp(spec.pattern).test(value)) && (!spec.enum || spec.enum.includes(value)) &&
      (!spec["x-local-path"] || safePath(value)), invalid);
  }
}
export async function callTool(root, name, args = {}, policy = null) {
  validateField(args, lookup(name).inputSchema, name);
  expect(!args.anchors || args.snapshot, "Citations require a snapshot");
  expect(!args.paths || args.offset === undefined, "Offset and paths are alternatives");
  expect(!args.spec || !args.brief, "Pass a spec or a brief");
  expect(!args.report || !["check_readiness","verify_behavior"].includes(name) || args.contract, "A report requires its contract");
  expect(!args.ui_report || args.task, "A UI report requires a task");
  root = fs.realpathSync(root);
  if (policy && policy.root !== root) throw Error("Host policy belongs to a different root");
  switch (name) {
    case "inspect_impact": case "review_code":
      return changeReview(root, args, name === "review_code");
    case "review_spec": case "clarify_requirements": case "review_architecture": case "check_contract":
      return (await import("./tool-design.mjs")).designTool(root, name, args);
    case "run_tests": case "refactor_code":
      return (await import("./tool-actions.mjs")).actionTool(root, name, args, policy);
    case "review_ui":
      expect(!sensitivePath(args.report), "Invalid report");
      return (await import("./tool-delivery.mjs")).reviewUi(root, args.task, args.report);
    case "verify_behavior": case "review_pr": case "check_readiness":
      return (await import("./tool-delivery.mjs")).deliveryTool(root, name, args);
    case "diagnose_failure": case "investigate_bug": case "review_security":
      return (await import("./tool-diagnostics.mjs")).diagnosticTool(root, name, args);
    default: throw new InvalidInput("Unsupported tool");
  }
}

const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const brief = e => e?.syscall ? "Local I/O failed (" + (e.code ?? "unknown") + "). Check access and paths." : String(e.message).slice(0, 450);
const content = obj => ({ content: [{ type: "text", text: JSON.stringify(obj) }], structuredContent: obj });
async function serve(root, policy, visible) {
  let phase = "new";
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    const send = result => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...result }) + "\n");
    const error = (code, message) => send({ error: { code, message } });
    let msg, id = null;
    if (Buffer.byteLength(line) > 128 * 1024) { error(-32600, "Request exceeds 128 KiB"); continue; }
    try { msg = JSON.parse(line); } catch { error(-32700, "Parse error"); continue; }
    if (!object(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string" ||
        (msg.id !== undefined && !["number", "string"].includes(typeof msg.id))) {
      error(-32600, "Invalid Request"); continue;
    }
    const { method, params } = msg;
    if (msg.id === undefined) {
      if (method === "notifications/initialized" && phase === "starting") phase = "ready";
      continue;
    }
    id = msg.id;
    try {
      if (method === "ping") send({ result: {} });
      else if (method === "initialize" && phase === "new") {
        expect(typeof params?.protocolVersion === "string" && object(params.capabilities) && object(params.clientInfo), "Invalid initialize params");
        phase = "starting";
        send({ result: { protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
          capabilities: { tools: { listChanged: false } }, serverInfo: { name: "product-tools", version: "1.1.0" } } });
      } else if (phase !== "ready") error(-32600, "Initialize the server first");
      else if (method === "tools/list") send({ result: { tools: visible } });
      else if (method === "tools/call") {
        expect(object(params) && typeof params.name === "string", "Expected tool name");
        expect(visible.some(t => t.name === params.name), "Unknown tool for this session");
        const result = await callTool(root, params.name, params.arguments, policy);
        send({ result: content(result) });
      } else error(-32601, "Method not found");
    } catch (e) {
      if (e instanceof InvalidInput) error(-32602, brief(e));
      else send({ result: { ...content({ error: brief(e) }), isError: true } });
    }
  }
}

async function main(argv) {
  const take = flag => {
    const i = argv.indexOf(flag);
    if (i < 0) return undefined;
    expect(argv[i+1] && !argv[i+1].startsWith("--"), "Missing " + flag);
    return argv.splice(i, 2)[1];
  };
  const dir = take("--root"), policyFile = take("--policy");
  const stage = take("--stage"), intent = take("--intent");
  const ui = argv.includes("--ui");
  if (ui) argv.splice(argv.indexOf("--ui"),1);
  const root = fs.realpathSync(dir ?? process.cwd());
  const [verb, name, json] = argv;
  expect(!(stage || intent || ui) || ["--stdio","list"].includes(verb), "Selection flags require list or --stdio");
  const visible = (stage || intent || ui)
    ? selection({ stage: stage ?? "build", intent, ui }).available_tools.map(lookup) : catalog;
  const policy = policyFile ? readPolicy(root, policyFile) : null;
  if (verb === "--stdio" && argv.length === 1) {
    expect(dir, "--stdio requires an explicit --root");
    return serve(root, policy, visible);
  }
  let out;
  if (verb === "list" && argv.length === 1) out = { tools: visible };
  else if (verb === "describe" && argv.length === 2) out = lookup(name);
  else if (verb === "call" && name && argv.length <= 3) {
    const input = json ?? (process.stdin.isTTY ? "" : fs.readFileSync(0, "utf8"));
    expect(Buffer.byteLength(input) <= 128 * 1024, "Input exceeds 128 KiB");
    let args;
    try { args = JSON.parse(input.trim() || "{}"); } catch { throw new InvalidInput("Expected valid JSON"); }
    out = await callTool(root, name, args, policy);
  } else throw new InvalidInput("Usage: list [--stage STAGE --intent INTENT --ui] | describe NAME | call NAME [JSON] | --stdio --root DIR [--policy FILE]");
  process.stdout.write(JSON.stringify(out) + "\n");
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(e => {
    process.stdout.write(JSON.stringify({ error: brief(e) }) + "\n");
    process.exitCode = 1;
  });
}
