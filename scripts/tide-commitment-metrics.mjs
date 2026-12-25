#!/usr/bin/env node
// ── tide-commitment-metrics：可验证承诺链的 5 个固定指标（只读，路线第 4 步）──
//
// 用法：
//   node scripts/tide-commitment-metrics.mjs [--json] [--root <repo-root>]
//        [--db <ledger.db>] [--no-ledger] [--now <iso>]
//
// 5 个固定指标（定义冻结；分子/分母写死，跨迭代可比）：
//   M1 declared_coverage        链声明覆盖率   = 有 openspec/changes/<id>/commitment.json 的活跃 change
//                                               / 活跃 change 总数（openspec/changes 下非 archive 目录）
//   M2 chain_completeness       声明链完整率   = lintChain(doc).ok 的声明链 / 声明链数（读/解析失败算不 ok）
//   M3 evidence_reproducibility 证据可复现率   = 带非空 run_id 且非空 reproduce 的 Evidence
//                                               / 声明链内全部 Evidence
//   M4 decision_coverage        必需 VC 覆盖率 = 被有效 approve（active、未过期、未被 revoke）引用的
//                                               pass Evidence 覆盖的必需 VerifyCondition 数 / 必需 VC 总数
//   M5 hard_gate_blocks         硬闸拦截数     = 台账 task_events(kind=task.merge_admission) 的 detail
//                                               含 "commitment-chain" 的行数
//                                               （读 --db / TIDE_DB / ~/.facet/tide.db，只读）
//
// 分母为 0 时 value 为 null（不是 0，不撒谎）。只读：不写台账、不改任何文件。
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import Database from "better-sqlite3";

import { lintChain } from "../lib/commitment-chain.js";
import { COMMITMENT_FILENAME, readCommitmentChain } from "../lib/commitment-chain-store.js";

export const METRICS_SCHEMA = "tide-commitment-metrics/v0";
export const METRIC_IDS = Object.freeze([
  "declared_coverage",
  "chain_completeness",
  "evidence_reproducibility",
  "decision_coverage",
  "hard_gate_blocks",
]);

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const USAGE =
  "用法: node scripts/tide-commitment-metrics.mjs [--json] [--root <repo-root>] [--db <ledger.db>] [--no-ledger] [--now <iso>]\n";

const ratio = (num, den) => (den > 0 ? num / den : null);
const nonEmptyString = (v) => typeof v === "string" && v.trim() !== "";

/** 某条链解析后的必需 VerifyCondition（与 lintChain 的 requiredVcs 同义）。 */
export function requiredVerifyConditionIds(doc) {
  const change = doc?.change && typeof doc.change === "object" ? doc.change : {};
  const specs = Array.isArray(change.specs) ? change.specs : [];
  const vcs = Array.isArray(doc?.verifyConditions) ? doc.verifyConditions : [];
  const ids = [];
  for (const vc of vcs) {
    if (!vc || vc.state !== "active") continue;
    if (vc.bound_to !== change.id && !specs.includes(vc.bound_to)) continue;
    if (typeof vc.id === "string") ids.push(vc.id);
  }
  return ids;
}

/** 被有效 approve 裁决的 pass Evidence 覆盖了多少条必需 VC。 */
export function decisionCoverageOf(doc, nowMs = Date.now()) {
  const decisions = Array.isArray(doc?.decisions) ? doc.decisions : [];
  const evidence = Array.isArray(doc?.evidence) ? doc.evidence : [];
  const evById = new Map();
  for (const ev of evidence) {
    if (ev && typeof ev.id === "string") evById.set(ev.id, ev);
  }
  const revoked = new Set();
  for (const dec of decisions) {
    if (dec?.verdict === "revoke" && typeof dec.revokes === "string") revoked.add(dec.revokes);
  }
  const required = new Set(requiredVerifyConditionIds(doc));
  const covered = new Set();
  for (const dec of decisions) {
    if (!dec || dec.verdict !== "approve" || dec.state !== "active") continue;
    if (revoked.has(dec.id)) continue;
    const expiresAt = typeof dec.expires_at === "string" ? Date.parse(dec.expires_at) : Number.NaN;
    if (Number.isFinite(expiresAt) && expiresAt <= nowMs) continue;
    const cites = Array.isArray(dec.cites) ? dec.cites : [];
    for (const c of cites) {
      const ev = evById.get(c);
      if (ev && ev.observed === "pass" && required.has(ev.vc)) covered.add(ev.vc);
    }
  }
  return { required: required.size, covered: covered.size };
}

/** M1–M4：纯文件系统读数（root 下的 openspec/changes；不含 ledger）。 */
export function computeChainMetrics(root, { nowMs = Date.now() } = {}) {
  const changesDir = path.join(root, "openspec", "changes");
  let names = [];
  try {
    names = readdirSync(changesDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== "archive" && !e.name.startsWith("."))
      .map((e) => e.name)
      .sort();
  } catch {
    names = [];
  }

  let declared = 0;
  let ok = 0;
  const failed = [];
  let evTotal = 0;
  let evRepro = 0;
  let vcRequired = 0;
  let vcCovered = 0;

  for (const name of names) {
    const dir = path.join(changesDir, name);
    const file = path.join(dir, COMMITMENT_FILENAME);
    if (!existsSync(file)) continue;
    declared += 1;
    let doc;
    try {
      doc = readCommitmentChain(file, name);
    } catch (err) {
      failed.push({ change: name, error: String(err?.message ?? err) });
      continue;
    }
    const lint = lintChain(doc, { now: nowMs });
    if (lint.ok) {
      ok += 1;
    } else {
      failed.push({
        change: name,
        violations: [...new Set(lint.violations.map((v) => v.code))],
        missing: lint.missing.map((m) => m.ring),
      });
    }
    for (const ev of Array.isArray(doc.evidence) ? doc.evidence : []) {
      evTotal += 1;
      if (nonEmptyString(ev?.run_id) && nonEmptyString(ev?.reproduce)) evRepro += 1;
    }
    const cov = decisionCoverageOf(doc, nowMs);
    vcRequired += cov.required;
    vcCovered += cov.covered;
  }

  return {
    declared_coverage: {
      value: ratio(declared, names.length),
      declared,
      active_changes: names.length,
    },
    chain_completeness: { value: ratio(ok, declared), ok, declared, failed },
    evidence_reproducibility: { value: ratio(evRepro, evTotal), reproducible: evRepro, total: evTotal },
    decision_coverage: { value: ratio(vcCovered, vcRequired), covered: vcCovered, required: vcRequired },
  };
}

/** M5：台账里 detail 含 commitment-chain 的 task.merge_admission 事件行数（只读打开）。 */
export function readHardGateBlocks(dbPath) {
  if (!dbPath) return { value: null, source: null, note: "未给台账路径（--no-ledger 或没有默认 DB）" };
  if (/^postgres(ql)?:\/\//.test(dbPath)) {
    return { value: null, source: null, note: "PG 后端不在 v0 指标范围（只读 SQLite）" };
  }
  if (!existsSync(dbPath)) return { value: null, source: dbPath, note: "台账文件不存在" };
  const t0 = Date.now();
  try {
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
      db.pragma("busy_timeout = 3000");
      const row = db
        .prepare("SELECT COUNT(*) AS n FROM task_events WHERE kind = ? AND detail LIKE ?")
        .get("task.merge_admission", '%"commitment-chain"%');
      return { value: Number(row?.n ?? 0), source: dbPath, scanned_ms: Date.now() - t0 };
    } finally {
      db.close();
    }
  } catch (err) {
    return { value: null, source: dbPath, note: String(err?.message ?? err), scanned_ms: Date.now() - t0 };
  }
}

/** 完整读数：M1–M4（文件系统）+ M5（台账，可选）。 */
export function computeMetrics({ root = REPO_ROOT, dbPath = null, noLedger = false, nowMs = Date.now() } = {}) {
  const file = computeChainMetrics(root, { nowMs });
  const resolvedDb = noLedger
    ? null
    : dbPath || process.env.TIDE_DB || path.join(homedir(), ".facet", "tide.db");
  const hardGateBlocks = noLedger
    ? { value: null, source: null, note: "--no-ledger" }
    : readHardGateBlocks(resolvedDb);
  return {
    schema: METRICS_SCHEMA,
    generated_at: new Date(nowMs).toISOString(),
    root: path.resolve(root),
    metrics: { ...file, hard_gate_blocks: hardGateBlocks },
  };
}

function pct(value) {
  if (value === null || value === undefined) return "n/a";
  return `${(value * 100).toFixed(1)}%`;
}

function renderText(out) {
  const m = out.metrics;
  const lines = [];
  lines.push(`schema: ${out.schema}  root: ${out.root}`);
  lines.push("5 个固定指标（定义见本脚本头部注释）：");
  lines.push(
    `  M1 declared_coverage        ${pct(m.declared_coverage.value)}  (${m.declared_coverage.declared}/${m.declared_coverage.active_changes} 活跃 change 声明了链)`,
  );
  lines.push(
    `  M2 chain_completeness       ${pct(m.chain_completeness.value)}  (${m.chain_completeness.ok}/${m.chain_completeness.declared} 声明链 lint ok)`,
  );
  for (const f of m.chain_completeness.failed) {
    lines.push(`     ✗ ${f.change}: ${f.error ?? `violations=${f.violations.join(",")} missing=${f.missing.join(",")}`}`);
  }
  lines.push(
    `  M3 evidence_reproducibility ${pct(m.evidence_reproducibility.value)}  (${m.evidence_reproducibility.reproducible}/${m.evidence_reproducibility.total} Evidence 带 run_id+reproduce)`,
  );
  lines.push(
    `  M4 decision_coverage        ${pct(m.decision_coverage.value)}  (${m.decision_coverage.covered}/${m.decision_coverage.required} 必需 VC 被有效 approve 覆盖)`,
  );
  const hg = m.hard_gate_blocks;
  lines.push(
    `  M5 hard_gate_blocks         ${hg.value === null ? "n/a" : hg.value}  (${hg.note ?? hg.source ?? ""}${hg.scanned_ms ? `, ${hg.scanned_ms}ms` : ""})`,
  );
  return `${lines.join("\n")}\n`;
}

function usageError(message) {
  process.stderr.write(`tide-commitment-metrics: ${message}\n${USAGE}`);
  process.exit(2);
}

function parseArgs(argv) {
  let json = false;
  let root = REPO_ROOT;
  let db = null;
  let noLedger = false;
  let now = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") json = true;
    else if (arg === "--no-ledger") noLedger = true;
    else if (arg === "--root") {
      root = argv[i + 1];
      i += 1;
      if (!root) usageError("--root 缺少路径");
    } else if (arg.startsWith("--root=")) {
      root = arg.slice("--root=".length);
    } else if (arg === "--db") {
      db = argv[i + 1];
      i += 1;
      if (!db) usageError("--db 缺少路径");
    } else if (arg.startsWith("--db=")) {
      db = arg.slice("--db=".length);
    } else if (arg === "--now") {
      now = argv[i + 1];
      i += 1;
      if (!now) usageError("--now 缺少时间");
    } else if (arg.startsWith("--now=")) {
      now = arg.slice("--now=".length);
    } else if (arg === "-h" || arg === "--help") {
      process.stdout.write(USAGE);
      process.exit(0);
    } else {
      usageError(`未知参数: ${arg}`);
    }
  }
  let nowMs = Date.now();
  if (now) {
    nowMs = Date.parse(now);
    if (!Number.isFinite(nowMs)) usageError(`--now 不是合法时间: ${now}`);
  }
  return { json, root: path.resolve(root), db, noLedger, nowMs };
}

export function commitmentMain(argv = []) {
  const args = parseArgs(argv);
  const out = computeMetrics({ root: args.root, dbPath: args.db, noLedger: args.noLedger, nowMs: args.nowMs });
  process.stdout.write(args.json ? `${JSON.stringify(out, null, 2)}\n` : renderText(out));
  return 0;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath && fileURLToPath(import.meta.url) === invokedPath) {
  commitmentMain(process.argv.slice(2));
}