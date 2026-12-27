// Local evidence only. Publication, command execution and gate receipts stay with their owners.
import { isDeepStrictEqual } from "node:util";
import { repository } from "./change-review.mjs";
import { fileInfo, hash, jsonFile, plain, readLocal, sensitivePath } from "./tool-files.mjs";
import { parseAcceptanceRows, validateFrontendReport } from "./frontend-validation.mjs";
import { checksState, reviewVerdict, validatePrBody } from "./prctl.mjs";

function uiEvidence(root, task, report) {
  if (sensitivePath(report)) throw Error("Invalid report path");
  fileInfo(root, report);
  try { return validateFrontendReport({ root, reportPath: report, taskId: task, bounded: true }); }
  catch { throw Error("UI evidence is invalid or stale. Check the task, journey contract, report and captures."); }
}

function uiSummary(task, { reportSha, contractSha, checkIds, visibleCopyCaptureCount }) {
  return { state: "report_checked", executed: false, task, reportSha, contractSha, checkIds, visibleCopyCaptureCount };
}

export function reviewUi(root, task, report) {
  return uiSummary(task, uiEvidence(root, task, report));
}

// Reuse the gate's report validator and table parser. Never invoke taskctl or a project command.
// Require bounded local inputs and the latest task completion, including its actual execution evidence.
function currentUiReceipt(root, git, head, { task, ui_report }, verified) {
  try {
    const config = jsonFile(root, "orchestrator/process/reconcile.config.json").value;
    if (config.receipt_policy !== "required" || !head || !verified.watchedPaths.length) return false;
    const rows = parseAcceptanceRows(readLocal(root, "BACKLOG.md").text).filter(row => row.id === task);
    if (rows.length !== 1 || rows[0].acceptance !== "PASS:" + verified.reportSha) return false;
    const events = readLocal(root, "orchestrator/events.ndjson", 4 * 1024 * 1024).text;
    let latest;
    for (const line of events.split("\n")) {
      if (!line.trim()) continue;
      const event = JSON.parse(line);
      if (event.task === task && event.action === "complete") latest = event;
    }
    const { run, commit_sha } = verified.report;
    const command = config.frontend_verify_commands?.[run.verify_key];
    if (latest?.report !== ui_report || latest.report_sha !== verified.reportSha ||
        latest.verification_executed !== true || !/^[a-f0-9]{12}$/.test(latest.verification_output_sha) ||
        typeof command !== "string" || !command.trim() || command.trim() !== run.command.trim() ||
        latest.verification_command_sha !== hash(command).slice(0, 12) ||
        !/^[a-f0-9]{7,64}$/i.test(latest.commit_sha) || !/^[a-f0-9]{7,64}$/i.test(commit_sha)) return false;
    const resolve = rev => git(["rev-parse", "--verify", "--end-of-options", rev + "^{commit}"]).trim();
    const previous = resolve(commit_sha), paths = verified.watchedPaths;
    return previous === resolve(latest.commit_sha) &&
      !git(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", ...paths]) &&
      !git(["diff", "--no-ext-diff", "--no-textconv", "--name-only", previous, head, "--", ...paths]);
  } catch { return false; }
}

function caseMap(rows, field) {
  if (!Array.isArray(rows) || rows.length > 100) throw Error("Supply at most 100 cases or observations");
  const mapped = new Map();
  for (const row of rows) {
    if (!plain(row) || typeof row.id !== "string" || !/^[\w.-]{1,80}$/.test(row.id) ||
        mapped.has(row.id) || !Object.hasOwn(row, field)) throw Error("Expected distinct case IDs and a " + field + " field");
    mapped.set(row.id, row);
  }
  return mapped;
}

function behavior(root, { contract, report }) {
  const { value: { watched, cases }, sha } = jsonFile(root, contract);
  if (!Array.isArray(watched) || !watched.length || watched.length > 32 ||
      new Set(watched).size !== watched.length) throw Error("Watch 1–32 distinct project files");
  const expected = caseMap(cases, "expected");
  const kinds = new Set(cases.map(c => c.kind));
  if (kinds.size !== 2 || !kinds.has("success") || !kinds.has("error")) throw Error("Include both success and error cases");
  const files = watched.map(name => [name, readLocal(root, name).sha]);
  const subject = hash(JSON.stringify([sha, files]));
  const summary = { subject, case_ids: [...expected.keys()], executed: false };
  if (!report) return { ...summary, state: "needs_observations" };
  const evidence = jsonFile(root, report).value;
  if (evidence.subject !== subject) return { ...summary, state: "stale" };
  const actual = caseMap(evidence.observations, "actual");
  const missing = [], mismatch = [], extra = [];
  for (const [id, c] of expected) {
    if (!actual.has(id)) missing.push(id);
    else if (!isDeepStrictEqual(c.expected, actual.get(id).actual)) mismatch.push(id);
  }
  for (const id of actual.keys()) if (!expected.has(id)) extra.push(id);
  return { ...summary, state: missing.length + mismatch.length + extra.length ? "mismatch" : "observations_match",
    missing, mismatch, extra };
}

const headOf = git => git(["rev-parse", "--verify", "--quiet", "HEAD"], true).trim();
function reviewPr(root, pr, head) {
  const { value: data, sha } = jsonFile(root, pr);
  const { body = "", comments, reviewThreads, statusCheckRollup } = data;
  if (typeof body !== "string" || (comments != null && (!Array.isArray(comments) ||
      comments.some(c => !plain(c) || typeof c.body !== "string"))) ||
      (Array.isArray(statusCheckRollup) && !statusCheckRollup.every(plain))) throw Error("Invalid PR snapshot");
  const blockers = [], sections = validatePrBody(body);
  if (!head || data.headRefOid !== head) blockers.push("stale_head");
  if (data.state !== "OPEN") blockers.push("not_open");
  if (data.isDraft !== false) blockers.push("draft_or_unknown");
  if (data.mergeable !== "MERGEABLE") blockers.push("mergeability");
  if (sections.length) blockers.push("pr_body");
  if (!Array.isArray(comments)) blockers.push("comments_unknown");
  const review = reviewVerdict(body, comments ?? []);
  if (!review || review.verdict !== "通过" || review.blockers !== 0) blockers.push("slice_review");
  if (["CHANGES_REQUESTED", "REVIEW_REQUIRED"].includes(data.reviewDecision)) blockers.push("formal_review");
  const threads = Array.isArray(reviewThreads) ? reviewThreads : reviewThreads?.nodes;
  const threadsKnown = Array.isArray(threads) && !reviewThreads.pageInfo?.hasNextPage;
  if (reviewThreads != null && (!threadsKnown || threads.some(t => t?.isResolved !== true))) blockers.push("review_threads");
  const { total, failed, pending } = checksState(statusCheckRollup);
  if (!total) blockers.push("checks_missing");
  if (failed.length) blockers.push("checks_failed");
  if (pending.length) blockers.push("checks_pending");
  return { state: blockers.length ? "blocked" : "evidence_checked", snapshot: sha, head, blockers, sections, review,
    checks: { total, failed: failed.length, pending: pending.length }, threads_checked: threadsKnown, live: false };
}

export function deliveryTool(root, name, args) {
  if (name === "verify_behavior") return behavior(root, args);
  const git = repository(root), head = headOf(git);
  if (name === "review_pr") return reviewPr(root, args.pr, head);
  const blockers = [];
  if (!head) blockers.push("no_commit");
  const changed = git(["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=all"]);
  if (changed) blockers.push("working_tree");
  const pr = args.pr ? reviewPr(root, args.pr, head) : null;
  if (!pr) blockers.push("pr_snapshot");
  else {
    blockers.push(...pr.blockers);
    if (!pr.threads_checked && !pr.blockers.includes("review_threads")) blockers.push("review_threads_unknown");
  }
  const verification = args.contract ? behavior(root, args) : null;
  if (verification?.state !== "observations_match") blockers.push("verification");
  let ui = null;
  if (args.ui_report) {
    try {
      const verified = uiEvidence(root, args.task, args.ui_report);
      ui = { ...uiSummary(args.task, verified),
        receipt: currentUiReceipt(root, git, head, args, verified) ? "current" : "unverified" };
    } catch { blockers.push("invalid_ui_report"); }
  }
  // A local report alone cannot prove execution against the current tree.
  if ((args.ui || args.ui_report) && ui?.receipt !== "current") blockers.push("real_ui_journey");
  return { state: blockers.length ? "blocked" : "requires_delivery_checks", head, blockers, pr, verification, ui,
    required_checks: ["slice_review", "focused_and_required_verification", "live_pr_and_ci", "stage_gate"] };
}
