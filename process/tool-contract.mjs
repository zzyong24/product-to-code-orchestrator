// Deliberately structural. Never fetch references or execute code from either contract.
import { isDeepStrictEqual } from "node:util";
import { plain, readLocal } from "./tool-files.mjs";

const verbs = new Set(["get", "head", "post", "put", "delete", "patch", "options", "trace"]);
const nonempty = s => typeof s === "string" && !!s.trim();
const keys = obj => plain(obj) ? Object.keys(obj) : [];
const schemaOf = content => content?.["application/json"]?.schema;

function hasReference(value) {
  const queue = [value];
  while (queue.length) {
    const item = queue.pop();
    if (item === null || typeof item !== "object") continue;
    if (Object.hasOwn(item, "$ref")) return true;
    for (const child of Object.values(item)) queue.push(child);
  }
  return false;
}

function service(id, op, flag) {
  const { caller, provider, permission, request, response, errors } = op;
  for (const key of ["caller", "provider", "permission"]) {
    if (!nonempty(op[key])) flag("missing_" + key);
  }
  if (!plain(request)) flag("missing_request");
  if (!plain(response)) flag("missing_response");
  if (!Array.isArray(errors) || !errors.length) flag("missing_error_response");
  const codes = Array.isArray(errors) ? errors.map(e => plain(e) ? e.code : e).filter(nonempty) : [];
  if (Array.isArray(errors) && codes.length !== errors.length) flag("unstructured_errors");
  return { id, caller, provider, permission, request, response, errors: codes };
}

function openApi(route, op, defaults, flag) {
  const statuses = keys(op.responses);
  const success = statuses.filter(k => /^2(?:\d\d|XX)$/.test(k));
  const errors = statuses.filter(k => /^(?:[45](?:\d\d|XX)|default)$/.test(k));
  if (!success.length) flag("missing_success_response");
  if (!errors.length) flag("missing_error_response");
  if (success.length > 1) flag("multiple_success_schemas_need_review");
  const params = new Map();
  for (const list of [route.parameters ?? [], op.parameters ?? []]) {
    if (!Array.isArray(list)) throw Error("Expected OpenAPI parameter lists");
    for (const p of list) {
      if (plain(p) && p.$ref) continue;
      if (!plain(p) || !nonempty(p.in) || !nonempty(p.name)) throw Error("Malformed OpenAPI parameter");
      params.set(p.in + ":" + p.name, p.required === true);
    }
  }
  const required = [...params].filter(([, needed]) => needed).map(([key]) => key);
  if (op.requestBody?.required) required.push("requestBody");
  const request = schemaOf(op.requestBody?.content);
  const response = schemaOf(op.responses?.[success[0]]?.content);
  if ((op.requestBody?.content && !request) || (op.responses?.[success[0]]?.content && !response)) {
    flag("non_json_schema_needs_review");
  }
  return { request, response, success, errors, required, permission: op.security ?? defaults ?? [] };
}

function document(root, file) {
  const { text, sha } = readLocal(root, file);
  let body = text.replace(/^\uFEFF/, "");
  if (/\.md$/i.test(file)) {
    const blocks = [...body.matchAll(/^```service-contract[ \t]*\r?\n([\s\S]+?)\r?\n```[ \t]*\r?$/gm)];
    if (blocks.length !== 1) throw Error("Supply one service-contract JSON block in the Markdown file, or pass JSON");
    body = blocks[0][1];
  }
  let value;
  try { value = JSON.parse(body); }
  catch { throw Error("Expected JSON service operations or OpenAPI 3 JSON"); }
  if (!plain(value)) throw Error("Invalid contract object");
  const format = Array.isArray(value.operations) ? "service" : "openapi";
  const operations = new Map(), findings = [];
  function add(id, source, route) {
    if (!nonempty(id) || id.length > 240 || !plain(source) || operations.has(id)) {
      throw Error("Each operation needs a unique, nonempty ID");
    }
    if (operations.size >= 500) throw Error("Limit the comparison to 500 operations");
    const flag = code => findings.push({ id, code });
    if (hasReference(source) || hasReference(route?.parameters) || route?.$ref) flag("references_need_review");
    const op = route ? openApi(route, source, value.security, flag) : service(id, source, flag);
    for (const schema of [op.request, op.response]) {
      if (schema?.required !== undefined && (!Array.isArray(schema.required) || !schema.required.every(nonempty))) {
        throw Error("Expected a required-field array");
      }
      if (schema?.properties !== undefined && !plain(schema.properties)) throw Error("Expected schema properties");
    }
    operations.set(id, op);
  }
  if (format === "service") {
    for (const op of value.operations) add(op?.id, op);
  } else if (typeof value.openapi === "string" && value.openapi.startsWith("3.") && plain(value.paths)) {
    for (const [url, route] of Object.entries(value.paths)) {
      if (!plain(route)) throw Error("Malformed OpenAPI route");
      if (route.$ref) findings.push({ id: url, code: "references_need_review" });
      for (const [verb, op] of Object.entries(route)) {
        if (verbs.has(verb)) add(verb.toUpperCase() + " " + url, op, route);
      }
    }
  }
  if (!operations.size) throw Error("No operations found in this contract");
  return { sha, operations, findings, format };
}

const inputs = op => new Set([...(op.required ?? []), ...(op.request?.required ?? [])]);
function compare(id, old, op, findings) {
  const flag = (code, values = {}) => findings.push({ id, code, ...values });
  if (!op) return flag("operation_removed");
  const was = inputs(old);
  for (const field of inputs(op)) if (!was.has(field)) flag("new_required_input", { field });
  for (const status of old.success ?? []) if (!op.success.includes(status)) flag("success_removed", { status });
  const errors = new Set(op.errors);
  for (const code of old.errors) if (!errors.has(code)) flag("error_removed", { error: code });
  const guaranteed = new Set(op.response?.required ?? []);
  for (const field of old.response?.required ?? []) {
    if (!guaranteed.has(field)) flag("response_no_longer_required", { field });
  }
  for (const side of ["request", "response"]) {
    const current = op[side]?.properties ?? {}, before = old[side]?.properties;
    for (const field of keys(before)) {
      if (!Object.hasOwn(current, field)) flag(side + "_removed", { field });
      else if (!isDeepStrictEqual(before[field]?.type, current[field]?.type)) flag(side + "_type_changed", { field });
    }
  }
  for (const key of ["permission", "provider", "caller"]) {
    if (!isDeepStrictEqual(old[key], op[key])) flag(key + "_changed");
  }
}

export function checkContract(root, { contract, previous }) {
  const current = document(root, contract), prior = previous ? document(root, previous) : null;
  if (prior && prior.format !== current.format) throw Error("Use the same contract format on both sides");
  const findings = current.findings;
  if (prior?.findings.length) findings.push({ code: "baseline_needs_review", count: prior.findings.length });
  for (const [id, old] of prior?.operations ?? []) compare(id, old, current.operations.get(id), findings);
  return {
    state: findings.length ? "review_required" : "structure_checked", format: current.format,
    operations: current.operations.size, sha256: current.sha, previous_sha256: prior?.sha ?? null,
    findings: findings.slice(0, 100), omitted: Math.max(0, findings.length - 100),
  };
}
