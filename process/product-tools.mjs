#!/usr/bin/env node
// One catalog for the zero-config CLI, context planner and opt-in stdio MCP.
// All calls are local reads. There is intentionally no shell or state mutation tool.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { safePath, changeReview } from "./change-review.mjs";
import { catalog } from "./tool-catalog.mjs";

class InvalidInput extends Error {}
function expect(valid, message) { if (!valid) throw new InvalidInput(message); }
const object = x => x !== null && typeof x === "object" && !Array.isArray(x);
function lookup(name) {
  const found = catalog.find(t => t.name === name);
  expect(found, "Unknown tool. Use list.");
  return found;
}
function validate(name, args) {
  const { properties, required } = lookup(name).inputSchema;
  expect(object(args) && required.every(k => Object.hasOwn(args, k)), "Expected object. Required: " + required.join(", "));
  for (const [key, value] of Object.entries(args)) {
    expect(Object.hasOwn(properties, key), "Unexpected tool argument");
    const spec = properties[key];
    if (key === "anchors") {
      expect(args.snapshot && Array.isArray(value) && value.length >= spec.minItems && value.length <= spec.maxItems &&
        value.every(a => object(a) && Object.keys(a).length === 3 && safePath(a.path) &&
          spec.items.properties.side.enum.includes(a.side) && Number.isSafeInteger(a.line) && a.line > 0),
        "Supply a matching snapshot and 1-32 {path, side: before|after, line} anchors");
    } else if (key === "offset") {
      expect(!args.paths && Number.isSafeInteger(value) && value >= spec.minimum, "Use a nonnegative offset without paths");
    } else if (spec.type === "array") {
      expect(Array.isArray(value) && value.length >= spec.minItems && value.length <= spec.maxItems &&
        value.every(safePath) && new Set(value).size === value.length, "Expected unique project-relative paths (1-64)");
    } else {
      expect(typeof value === "string" && (!spec.pattern || new RegExp(spec.pattern).test(value)) &&
        (key !== "report" || safePath(value)), "Invalid " + key);
    }
  }
}
export async function callTool(root, name, args = {}) {
  validate(name, args);
  root = fs.realpathSync(root);
  if (name !== "review_ui") return changeReview(root, args, name === "review_code");
  const { validateFrontendReport } = await import("./frontend-validation.mjs");
  const { reportSha, contractSha, checkIds, visibleCopyCaptureCount } =
    validateFrontendReport({ root, reportPath: args.report, taskId: args.task, bounded: true });
  return { state: "report_checked", executed: false, task: args.task, reportSha, contractSha, checkIds, visibleCopyCaptureCount };
}

const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const brief = e => String(e.message).slice(0, 450);
const content = obj => ({ content: [{ type: "text", text: JSON.stringify(obj) }], structuredContent: obj });
async function serve(root) {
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
          capabilities: { tools: { listChanged: false } }, serverInfo: { name: "product-tools", version: "1.0.0" } } });
      } else if (phase !== "ready") error(-32600, "Initialize the server first");
      else if (method === "tools/list") send({ result: { tools: catalog } });
      else if (method === "tools/call") {
        expect(object(params) && typeof params.name === "string", "Expected tool name");
        const result = await callTool(root, params.name, params.arguments);
        send({ result: content(result) });
      } else error(-32601, "Method not found");
    } catch (e) {
      if (e instanceof InvalidInput) error(-32602, brief(e));
      else send({ result: { ...content({ error: brief(e) }), isError: true } });
    }
  }
}

async function main(argv) {
  const index = argv.indexOf("--root");
  let root = process.cwd();
  if (index !== -1) {
    expect(argv[index + 1], "Missing --root");
    root = fs.realpathSync(argv.splice(index, 2)[1]);
  }
  const [verb, name, json] = argv;
  if (verb === "--stdio" && argv.length === 1) {
    expect(index !== -1, "--stdio requires an explicit --root");
    return serve(root);
  }
  let out;
  if (verb === "list" && argv.length === 1) out = { tools: catalog };
  else if (verb === "describe" && argv.length === 2) out = lookup(name);
  else if (verb === "call" && name && argv.length <= 3) {
    const input = json ?? (process.stdin.isTTY ? "" : fs.readFileSync(0, "utf8"));
    expect(Buffer.byteLength(input) <= 128 * 1024, "Input exceeds 128 KiB");
    let args;
    try { args = JSON.parse(input.trim() || "{}"); } catch { throw new InvalidInput("Expected valid JSON"); }
    out = await callTool(root, name, args);
  } else throw new InvalidInput("Usage: list | describe NAME | call NAME [JSON] | --stdio --root DIR");
  process.stdout.write(JSON.stringify(out) + "\n");
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(e => {
    process.stdout.write(JSON.stringify({ error: brief(e) }) + "\n");
    process.exitCode = 1;
  });
}
