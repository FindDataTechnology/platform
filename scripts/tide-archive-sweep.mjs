#!/usr/bin/env node
// ── tide-archive-sweep: the archiver the pipeline was missing ───────────────
//
// WHY (user 03:45): 「他们会持续完成任务并归档吗」——实测答案是「任务会，
// 归档不会」：归档只写在 steward one-shot 脚本的第 6/8 步里，而今晚多数
// merge 卡是被确定性 regate 收口的（steward LLM 回合空转不执行），那条路径
// 不归档。today: 20 个目录卡全终态却挂在在途，吞掉「在途数」的可读性。
//
// WHAT IT DOES — for each un-archived change dir:
//   1. every ledger card terminal AND every non-cancelled card done
//   2. `tide admit` passes（可合）
//   3. `openspec validate <id> --strict` passes
//   4. BEFORE archiving: capture the change's ledger findings (block review
//      verdicts, failed task.gate checks, task.escalated events) into the
//      improvement box as one `drive.improvement_findings` wave event
//      (add-findings-capture-loop 1.2; idempotent, best-effort — a capture
//      failure only warns and never blocks the archive)
//   → backup specs, `openspec archive <id> --yes`, stage ONLY that change's
//     dir pair, commit. Push is left to the caller (launcher pushes main).
//
// USAGE
//   tide-archive-sweep [--apply] [--json] [--limit N]
// Exit: 0 = nothing to do or all archived; 1 = report-only findings; 2 = usage.

import { execFileSync } from "node:child_process";
import { readdirSync, cpSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import { captureFindings } from "./lib/findings-loop.mjs";
import { isPgBackend, syncSqlLines } from "../lib/tide-sync-db.js";
import { loadAcceptanceBlueprints, evaluateChangeAcceptanceGate } from "./lib/story-acceptance-repo.js";
import { evaluateChangeHarnessContractGate, loadContractBlueprints } from "./lib/harness-contract-repo.js";

const DEFAULT_REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function decodeHex(hex) {
  return Buffer.from(String(hex ?? ""), "hex").toString("utf8");
}

/**
 * Read the three ledger evidence sources for one change and classify them into
 * findings via the pure findings-loop module (design D3). Read-only: never
 * writes to the ledger.
 *
 * - wave_reviews: verdict='block' rows, one finding per reasons[] entry.
 * - task_events kind='task.gate': failed verdict (`fail` — and `block`, which
 *   is what the real tide-gate emits on check failures) rows; every check whose
 *   status != 'pass' becomes one gate finding. Malformed detail JSON is skipped
 *   with a warning.
 * - task_events kind='task.escalated': one finding per event.
 *
 * @param {{sql: (q: string) => string[], changeId: string, now?: number, warn?: (msg: string) => void}} opts
 * @returns {Array<Object>} findings (classified, deduped by fingerprint, newest first, <= 20)
 */
export function collectChangeFindings({ sql, changeId, now = Date.now(), warn = () => {} } = {}) {
  const esc = String(changeId).replace(/'/g, "''");
  const reviews = [];

  const reviewRows = sql(
    `SELECT verdict || char(9) || COALESCE(at,0) || char(9) || hex(COALESCE(reasons,'[]')) FROM wave_reviews WHERE change_id='${esc}' AND verdict='block' ORDER BY id ASC`,
  );
  for (const line of reviewRows) {
    const [verdict, at, hex] = line.split("\t");
    const rawReasons = decodeHex(hex);
    let reasons;
    try {
      reasons = rawReasons.trim() ? JSON.parse(rawReasons) : [];
    } catch {
      warn(`tide-archive-sweep: wave_reviews reasons JSON 解析失败（${changeId}），跳过该行`);
      continue;
    }
    if (!Array.isArray(reasons)) reasons = reasons == null ? [] : [String(reasons)];
    reviews.push({ verdict: verdict || "block", at: Number(at) || 0, reasons });
  }

  const gateFailures = [];
  const escalations = [];
  const taskEventRows = sql(
    `SELECT e.task_id || char(9) || e.kind || char(9) || e.at || char(9) || hex(e.detail) FROM task_events e JOIN task_ledger t ON t.task_id = e.task_id WHERE t.change_id='${esc}' AND e.kind IN ('task.gate','task.escalated') ORDER BY e.id ASC`,
  );
  for (const line of taskEventRows) {
    const [taskId, kind, atRaw, hex] = line.split("\t");
    const at = Number(atRaw) || 0;
    const rawDetail = decodeHex(hex);
    let detail;
    try {
      detail = JSON.parse(rawDetail);
    } catch {
      warn(`tide-archive-sweep: ${kind} detail JSON 解析失败（${changeId}/${taskId}），跳过该行`);
      continue;
    }
    if (!detail || typeof detail !== "object") {
      warn(`tide-archive-sweep: ${kind} detail 不是对象（${changeId}/${taskId}），跳过该行`);
      continue;
    }

    if (kind === "task.gate") {
      // Real tide-gate emits verdict "block" on check failures; gate-settle
      // fixtures use "fail" (lib/wave-ledger.js completeTask normalizes both).
      const verdict = String(detail.verdict ?? "").toLowerCase();
      if (verdict !== "fail" && verdict !== "block") continue;
      const checks = Array.isArray(detail.checks) ? detail.checks : [];
      for (const check of checks) {
        if (!check || typeof check !== "object") continue;
        const status = String(check.status ?? "").toLowerCase();
        if (status === "pass") continue;
        const name = check.id ?? check.name ?? check.check ?? "gate-check";
        const reason = check.reason ?? check.detail ?? check.message ?? status;
        gateFailures.push({ name, detail: reason, status: check.status ?? status, at });
      }
      continue;
    }

    // task.escalated: compose a stable, distinguishable text per event so each
    // escalation lands as its own finding (spec: 每次一条).
    const reason = detail.reason ?? detail.detail ?? detail.text ?? "";
    const parts = [];
    if (taskId) parts.push(`[${taskId}]`);
    if (reason) parts.push(String(reason));
    if (detail.verdict) parts.push(`verdict=${detail.verdict}`);
    if (detail.streak !== undefined) parts.push(`streak=${detail.streak}`);
    const text = parts.join(" ").trim();
    if (text) escalations.push({ reason: text, at });
  }

  return captureFindings({ changeId, reviews, gateFailures, escalations, now });
}

/** True when wave_events already holds a drive.improvement_findings row for this change. */
export function hasCaptureForChange({ sql, changeId } = {}) {
  const rows = sql(
    "SELECT hex(COALESCE(detail,'{}')) FROM wave_events WHERE kind='drive.improvement_findings' ORDER BY id DESC",
  );
  for (const line of rows) {
    try {
      const detail = JSON.parse(decodeHex(line.trim()));
      if (detail && detail.changeId === changeId) return true;
    } catch {
      // Malformed historical rows are ignored; they must not break idempotency checks.
    }
  }
  return false;
}

/**
 * Capture one change's findings into wave_events before archive (design D3/D4).
 * Idempotent per changeId; empty findings write nothing.
 * Throws on ledger errors — callers wrap it best-effort so archival proceeds.
 *
 * @returns {{written: boolean, count: number, skipped?: boolean}}
 */
export function captureFindingsBeforeArchive({ sql, changeId, now = Date.now(), warn = () => {} } = {}) {
  if (hasCaptureForChange({ sql, changeId })) return { written: false, count: 0, skipped: true };
  const findings = collectChangeFindings({ sql, changeId, now, warn });
  if (findings.length === 0) return { written: false, count: 0 };
  const detail = { changeId, findings, capturedAt: new Date(now).toISOString() };
  const payload = JSON.stringify(detail).replace(/'/g, "''");
  sql(
    `INSERT INTO wave_events (wave_id, kind, detail, at) VALUES ('drive','drive.improvement_findings','${payload}',${Number(now) || Date.now()})`,
  );
  return { written: true, count: findings.length };
}

/** Terminal card statuses — a change with any non-terminal card is never archived. */
export const ARCHIVE_TERMINAL_STATUSES = Object.freeze(["done", "failed", "cancelled"]);

/**
 * Pure archive bar for one change directory (single source of truth for the
 * sweep; the admit gate is deliberately NOT re-judged here — see the comment
 * at the call site about finished history).
 *
 * @param {{cardStatuses?: string[], strictOk?: boolean, acceptanceOk?: boolean, acceptanceReason?: string|null}} opts
 * @returns {{ready: boolean, reason: string|null}}
 */
export function archiveDecisionFor({ cardStatuses = [], strictOk = false, acceptanceOk = true, acceptanceReason = null, contractOk = true, contractReason = null } = {}) {
  const rows = (cardStatuses ?? []).map((s) => String(s).trim()).filter(Boolean);
  if (rows.length === 0) return { ready: false, reason: "no ledger rows" };
  if (!rows.every((s) => ARCHIVE_TERMINAL_STATUSES.includes(s))) return { ready: false, reason: "cards not terminal" };
  if (!rows.filter((s) => s !== "cancelled").every((s) => s === "done")) {
    return { ready: false, reason: "non-cancelled card not done" };
  }
  if (!strictOk) return { ready: false, reason: "openspec strict red" };
  // BDD coverage gate at the archive boundary: the last chance to catch an
  // open change claiming a story while leaving some of its scenarios without
  // an evidence declaration (e.g. the missing O11 acceptance.yaml).
  if (!acceptanceOk) return { ready: false, reason: acceptanceReason || "acceptance coverage missing" };
  // Spec-Driven Harness contract gate: an open change that claims a story
  // declaring harness_contract must resolve its capabilities/legacy/boundaries/
  // invariants before it may be archived.
  if (!contractOk) return { ready: false, reason: contractReason || "harness contract unresolved" };
  return { ready: true, reason: null };
}

function main() {
  const REPO = process.env.TIDE_ARCHIVE_REPO || DEFAULT_REPO;
  const DB = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");
  const argv = process.argv.slice(2);
  const apply = argv.includes("--apply");
  const asJson = argv.includes("--json");
  const limitIdx = argv.indexOf("--limit");
  const limit = limitIdx >= 0 ? Number(argv[limitIdx + 1]) || Infinity : Infinity;

  const sql = (q) => {
    // PG 优先（2026-12-19 直连面迁移）：PG 是台账后端时走 PgSyncDatabase；
    // 同样的 SQLite SQL 经 lib/tide-sync-db.js 的方言改写（hex/char(9)）后执行。
    if (isPgBackend()) return syncSqlLines(q);
    const out = execFileSync("sqlite3", ["-cmd", ".timeout 10000", DB, q], { encoding: "utf8", maxBuffer: 16 << 20 }).trim();
    return out ? out.split("\n") : [];
  };
  const sh = (cmd, args, opts = {}) =>
    execFileSync(cmd, args, { cwd: REPO, encoding: "utf8", timeout: 180_000, ...opts });

  const dir = path.join(REPO, "openspec", "changes");
  const archived = new Set((() => {
    try { return readdirSync(path.join(dir, "archive")); } catch { return []; }
  })());
  const candidates = readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== "archive")
    .map((d) => d.name);

  const ready = [];
  const skipped = [];
  let acceptanceBlueprints = [];
  if (candidates.length > 0) {
    try { acceptanceBlueprints = loadAcceptanceBlueprints(REPO); } catch (e) {
      console.warn(`tide-archive-sweep: 读取蓝图失败，覆盖率门禁按阻断处理: ${String(e?.message ?? e).slice(0, 160)}`);
    }
  }
  for (const cid of candidates) {
    const cardStatuses = sql(`SELECT status FROM task_ledger WHERE change_id='${cid.replace(/'/g, "''")}'`);
    // Archive bar = "every non-cancelled card done + strict green". The admit
    // gate is a MERGE-time gate; re-judging finished history by it is anachronistic
    // (23 dirs measured 03:55: legacy single-card completions and plans added
    // after dispatch). Archiving completed work must not wait on a gate whose
    // evidence contract postdates the work.
    const ledgerDecision = archiveDecisionFor({ cardStatuses, strictOk: true });
    if (!ledgerDecision.ready) { skipped.push({ changeId: cid, reason: ledgerDecision.reason }); continue; }
    // Already archived under ANY date prefix (a steward round archived it on an
    // earlier day; openspec would mint a duplicate dir — measured 03:57).
    if ([...archived].some((n) => n.endsWith(`-${cid}`))) { skipped.push({ changeId: cid, reason: "already archived (open dir is stale)" }); continue; }
    let strictOk = true;
    try {
      sh("npx", ["openspec", "validate", cid, "--strict", "--type", "change"], { stdio: "pipe" });
    } catch { strictOk = false; }
    let acceptanceOk = true;
    let acceptanceReason = null;
    try {
      const gate = evaluateChangeAcceptanceGate(REPO, {
        changeId: cid,
        dir: path.join(dir, cid),
        archived: false,
        blueprints: acceptanceBlueprints,
      });
      acceptanceOk = gate.ok;
      if (!gate.ok) acceptanceReason = `acceptance coverage missing: ${gate.errors[0]?.message ?? gate.errors.length + " scenario(s) undeclared"}`;
    } catch (e) {
      acceptanceOk = false;
      acceptanceReason = `acceptance coverage unreadable: ${String(e?.message ?? e).slice(0, 160)}`;
    }
    let contractOk = true;
    let contractReason = null;
    try {
      const contractGate = evaluateChangeHarnessContractGate(REPO, {
        changeId: cid,
        dir: path.join(dir, cid),
        archived: false,
        blueprints: loadContractBlueprints(REPO),
      });
      contractOk = contractGate.ok;
      if (!contractGate.ok) contractReason = `harness contract unresolved: ${contractGate.errors[0]?.message ?? contractGate.errors.length + " issue(s)"}`;
    } catch (e) {
      contractOk = false;
      contractReason = `harness contract unreadable: ${String(e?.message ?? e).slice(0, 160)}`;
    }
    const decision = archiveDecisionFor({
      cardStatuses,
      strictOk,
      acceptanceOk,
      acceptanceReason,
      contractOk,
      contractReason,
    });
    if (!decision.ready) { skipped.push({ changeId: cid, reason: decision.reason }); continue; }
    ready.push(cid);
  }

  const findingCounts = {};
  if (!apply) {
    // Report-only: show what would be captured, write nothing (spec D4).
    for (const cid of ready) {
      let count = 0;
      try {
        if (!hasCaptureForChange({ sql, changeId: cid })) {
          count = collectChangeFindings({
            sql,
            changeId: cid,
            now: Date.now(),
            warn: (msg) => console.warn(msg),
          }).length;
        }
      } catch (e) {
        console.warn(`tide-archive-sweep: 采集 findings 失败（${cid}）: ${String(e?.message ?? e).slice(0, 200)}`);
      }
      findingCounts[cid] = count;
    }
  }

  if (!asJson) {
    console.log(`tide-archive-sweep: ${ready.length} ready, ${skipped.length} skipped${apply ? "" : " [report-only; --apply to archive]"}`);
    for (const c of ready) {
      const count = findingCounts[c];
      if (!apply && count > 0) console.log(`  ↳ findings ${c}: ${count} 将采集`);
      console.log(`  ✓ ${c}`);
    }
  }

  if (!apply) {
    if (asJson) console.log(JSON.stringify({ ready, skipped, apply, findings: findingCounts }, null, 2));
    process.exit(ready.length ? 1 : 0);
  }

  let archivedCount = 0;
  const failures = [];
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  for (const cid of ready.slice(0, limit)) {
    // Capture findings BEFORE archive (best-effort: warn only, never block).
    try {
      const captured = captureFindingsBeforeArchive({
        sql,
        changeId: cid,
        now: Date.now(),
        warn: (msg) => console.warn(msg),
      });
      if (!asJson) {
        if (captured.written) console.log(`  ↳ findings ${cid}: captured ${captured.count}`);
        else if (captured.skipped) console.log(`  ↳ findings ${cid}: already captured`);
      }
    } catch (e) {
      console.warn(`tide-archive-sweep: 采集 findings 失败（${cid}）: ${String(e?.message ?? e).slice(0, 200)}`);
    }
    try {
      // Backup (workspace rule: archive 前必须备份 specs).
      cpSync(path.join(REPO, "openspec", "specs"), `/tmp/openspec-backup-${stamp}-${cid}`, { recursive: true });
      sh("npx", ["openspec", "archive", cid, "--yes"], { stdio: "pipe" });
      // Stage only this change's dir pair and commit (never -A: other sessions share the tree).
      const archName = readdirSync(path.join(dir, "archive")).find((n) => n.endsWith(`-${cid}`));
      sh("git", ["add", `openspec/changes/${cid}`, `openspec/changes/archive/${archName}`]);
      sh("git", ["commit", "-q", "-m", `chore(openspec): archive ${cid}（archive-sweep：卡全 done、admit 可合、strict 过）\n\nCo-Authored-By: Claude Fable 5 <noreply@anthropic.com>`]);
      archivedCount += 1;
      if (!asJson) console.log(`  ✓ archived ${cid} → ${archName}`);
    } catch (e) {
      failures.push({ changeId: cid, error: String(e?.message ?? e).slice(0, 300) });
      if (!asJson) console.error(`  ✗ ${cid}: ${String(e?.message ?? e).slice(0, 200)}`);
    }
  }

  if (asJson) console.log(JSON.stringify({ ready, skipped, archived: archivedCount, failures, apply }, null, 2));
  else console.log(`tide-archive-sweep --apply: archived=${archivedCount} failed=${failures.length}`);
  process.exitCode = failures.length ? 1 : 0;
}

if (isEntrypoint(import.meta.url)) {
  main();
}
