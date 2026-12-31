// ── ADM dataset builder (adm-dataset/1 + adm-example/1) ────────────────────
//
// Project the work ledger's adm-decision/1 records into an auditable training
// dataset:
//
//   decisions (work_records kind=decision)
//     ⋈ task.card.capabilitySet (verifyCapabilitySetSnapshot)
//     ⋈ evidence / ledger (label: verdict pass/fail/unknown, tokens)
//   → examples.jsonl (adm-example/1, one per verified decision)
//   → manifest.json  (adm-dataset/1: counts, splits, distribution, gates, digest)
//
// Discipline:
//   · The dataset is a projection of existing facts — never a second copy of
//     business data; same store + same filters yields the same examplesDigest;
//   · Samples whose snapshot cannot be verified, whose snapshot digest does not
//     match the decision record, or whose task is missing are REJECTED and
//     counted (never silently included);
//   · Gates G1–G4 are hard: G1 snapshot integrity, G2 label coverage, G3
//     ambiguity, G4 split leakage. Any gate failing ⇒ no dataset package is
//     written and the caller gets ok=false (CLI exits non-zero);
//   · Splits are time-ordered and grouped by goalHash, so two decisions for
//     the same goal never land in different splits.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { verifyCapabilitySetSnapshot } from "../packages/facet-kernel/src/capability-assembly.js";
import { validateAdmDecisionRecord, ADM_DECISION_SCHEMA } from "../packages/facet-kernel/src/adm-decision.js";

export const ADM_DATASET_SCHEMA = "adm-dataset/1";
export const ADM_EXAMPLE_SCHEMA = "adm-example/1";
export const ADM_DATASET_DEFAULT_RATIOS = Object.freeze({ train: 0.8, val: 0.1, test: 0.1 });
export const ADM_DATASET_DEFAULT_THRESHOLDS = Object.freeze({
  minLabelCoverage: 0.8,
  maxAmbiguityRate: 0.15,
  maxRejectedRate: 0.05,
});
export const ADM_DATASET_GATE_IDS = Object.freeze(["G1", "G2", "G3", "G4"]);

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

function sha256(text) {
  return `sha256:${createHash("sha256").update(String(text)).digest("hex")}`;
}

function inWindow(at, since, until) {
  if (since != null && at < since) return false;
  if (until != null && at > until) return false;
  return true;
}

function optionRow(row, status) {
  const out = {
    id: row?.id ?? null,
    kind: row?.kind ?? null,
    ref: row?.ref ?? null,
    summary: row?.summary ?? null,
    cost: Number.isFinite(row?.cost) ? row.cost : null,
    status,
  };
  if (status === "selected") {
    if (typeof row?.why === "string") out.why = row.why;
    if (Number.isFinite(row?.score)) out.score = row.score;
  } else if (typeof row?.reason === "string") {
    out.reason = row.reason;
  }
  return out;
}

function targetLabelFor(status) {
  if (status === "selected") return "select";
  if (status === "excluded") return "mask:ignore";
  return "defer";
}

/**
 * Read decisions from the store and compose examples + rejections.
 * Never writes anything.
 */
export function collectAdmExamples({ store, since = null, until = null, domain = null } = {}) {
  if (!store || typeof store.listRecords !== "function") {
    throw Object.assign(new Error("adm dataset build needs a work store"), { code: "ADM_STORE_REQUIRED" });
  }
  const decisions = store.listRecords("decision").filter((row) => {
    if (!isPlainObject(row) || row.schema !== ADM_DECISION_SCHEMA) return false;
    if (!inWindow(Number(row.at), since, until)) return false;
    if (domain && row.domain && row.domain !== domain) return false;
    return true;
  });
  decisions.sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || String(a.decisionId).localeCompare(String(b.decisionId)));

  const examples = [];
  const rejected = [];
  for (const decision of decisions) {
    const reject = (reason) => rejected.push({ taskId: decision.taskId ?? null, decisionId: decision.decisionId ?? null, reason });
    const validation = validateAdmDecisionRecord(decision);
    if (!validation.ok) {
      reject("invalid_decision");
      continue;
    }
    const task = typeof store.getTask === "function" ? store.getTask(decision.taskId) : null;
    if (!task) {
      reject("task_missing");
      continue;
    }
    const snapshot = task.card?.capabilitySet;
    if (!isPlainObject(snapshot)) {
      reject("snapshot_missing");
      continue;
    }
    const verified = verifyCapabilitySetSnapshot(snapshot);
    if (!verified.ok) {
      reject("snapshot_invalid");
      continue;
    }
    if (snapshot.digest !== decision.snapshot.digest) {
      reject("snapshot_digest_mismatch");
      continue;
    }

    const evidenceRows = store.listRecords("evidence", { taskId: decision.taskId });
    const ledgerRows = store.listRecords("ledger", { taskId: decision.taskId });
    const outcomes = [...new Set(
      evidenceRows
        .map((row) => row?.verdict?.outcome)
        .filter((outcome) => outcome === "pass" || outcome === "fail"),
    )];
    const latestEvidence = evidenceRows.length ? evidenceRows[evidenceRows.length - 1] : null;
    const rawOutcome = latestEvidence?.verdict?.outcome;
    const verdict = rawOutcome === "pass" || rawOutcome === "fail" ? rawOutcome : "unknown";
    const labeled = verdict !== "unknown";
    const ambiguous = outcomes.length > 1;
    const latestLedger = ledgerRows.length ? ledgerRows[ledgerRows.length - 1] : null;
    const tokens = isPlainObject(latestLedger?.tokens) ? latestLedger.tokens : null;

    const options = [
      ...(Array.isArray(snapshot.selected) ? snapshot.selected.map((row) => optionRow(row, "selected")) : []),
      ...(Array.isArray(snapshot.deferred) ? snapshot.deferred.map((row) => optionRow(row, "deferred")) : []),
      ...(Array.isArray(snapshot.excluded) ? snapshot.excluded.map((row) => optionRow(row, "excluded")) : []),
    ].filter((row) => typeof row.id === "string" && row.id);
    const perOption = options.map((row) => ({ id: row.id, label: targetLabelFor(row.status) }));

    examples.push({
      schema: ADM_EXAMPLE_SCHEMA,
      exampleId: decision.decisionId.replace(/^sha256:/, "admex_"),
      decisionId: decision.decisionId,
      taskId: decision.taskId,
      at: decision.at,
      domain: decision.domain ?? "coding",
      state: {
        goal: decision.state.goal,
        goalHash: decision.state.goalHash,
        role: decision.state.role ?? null,
        budget: decision.state.budget ?? { maxTokens: null },
      },
      registry: decision.registry,
      snapshotDigest: decision.snapshot.digest,
      mode: decision.mode,
      options,
      target: {
        selectedIds: Array.isArray(decision.decision.selectedIds) ? decision.decision.selectedIds : [],
        perOption,
      },
      labels: {
        verdict,
        labeled,
        success: verdict === "pass" ? true : verdict === "fail" ? false : null,
        ambiguous,
        evidenceCount: evidenceRows.length,
        tokens,
        evaluatedAt: latestEvidence?.at ?? null,
      },
      admProposal: decision.admProposal ?? null,
      fallback: decision.fallback ?? null,
    });
  }
  return { sampled: decisions.length, examples, rejected };
}

/**
 * Time-ordered, goalHash-grouped split assignment. Same goalHash (same goal
 * text) is always in one split; the split boundaries approximate the ratios.
 */
export function assignAdmSplits(examples, ratios = ADM_DATASET_DEFAULT_RATIOS) {
  const groups = new Map();
  for (const ex of examples) {
    const key = ex.state?.goalHash ?? ex.exampleId;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(ex);
  }
  const ordered = [...groups.entries()]
    .map(([key, rows]) => ({ key, rows, firstAt: Math.min(...rows.map((r) => Number(r.at) || 0)) }))
    .sort((a, b) => a.firstAt - b.firstAt || String(a.key).localeCompare(String(b.key)));
  const total = examples.length;
  const trainRatio = ratios.train ?? 0.8;
  const valRatio = ratios.val ?? 0.1;
  const trainTarget = total >= 3 ? Math.max(1, Math.floor(total * trainRatio)) : total;
  const valTarget = total >= 3
    ? Math.min(total, trainTarget + Math.max(1, Math.floor(total * valRatio)))
    : total;
  let assigned = 0;
  const bySplit = { train: 0, val: 0, test: 0 };
  const out = [];
  for (const group of ordered) {
    let split;
    if (assigned < trainTarget) split = "train";
    else if (assigned < valTarget) split = "val";
    else split = "test";
    for (const row of group.rows) {
      out.push({ ...row, split });
      bySplit[split] += 1;
      assigned += 1;
    }
  }
  out.sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || String(a.exampleId).localeCompare(String(b.exampleId)));
  return { examples: out, counts: bySplit };
}

/**
 * Evaluate gates G1–G4. Returns structured results; never throws.
 */
export function evaluateAdmGates({
  examples,
  rejected,
  sampled,
  thresholds = ADM_DATASET_DEFAULT_THRESHOLDS,
} = {}) {
  const th = { ...ADM_DATASET_DEFAULT_THRESHOLDS, ...(thresholds ?? {}) };
  const sampledCount = Number.isFinite(sampled) ? sampled : examples.length + rejected.length;
  const rejectedRate = sampledCount > 0 ? rejected.length / sampledCount : 0;
  const labeledCount = examples.filter((ex) => ex.labels?.labeled === true).length;
  const labelCoverage = examples.length > 0 ? labeledCount / examples.length : 0;
  const ambiguousCount = examples.filter((ex) => ex.labels?.ambiguous === true).length;
  const ambiguityRate = examples.length > 0 ? ambiguousCount / examples.length : 0;
  const splitByGoal = new Map();
  for (const ex of examples) {
    const key = ex.state?.goalHash ?? ex.exampleId;
    if (!splitByGoal.has(key)) splitByGoal.set(key, new Set());
    splitByGoal.get(key).add(ex.split ?? "train");
  }
  const leaking = [...splitByGoal.entries()].filter(([, splits]) => splits.size > 1).map(([key]) => key);

  const gates = [
    {
      id: "G1",
      name: "snapshot_integrity",
      ok: sampledCount > 0 && examples.length > 0 && rejectedRate <= th.maxRejectedRate,
      value: { sampled: sampledCount, included: examples.length, rejected: rejected.length, rejectedRate },
      threshold: { maxRejectedRate: th.maxRejectedRate },
    },
    {
      id: "G2",
      name: "label_coverage",
      ok: examples.length > 0 && labelCoverage >= th.minLabelCoverage,
      value: { labeled: labeledCount, included: examples.length, labelCoverage },
      threshold: { minLabelCoverage: th.minLabelCoverage },
    },
    {
      id: "G3",
      name: "ambiguity",
      ok: examples.length > 0 && ambiguityRate <= th.maxAmbiguityRate,
      value: { ambiguous: ambiguousCount, included: examples.length, ambiguityRate },
      threshold: { maxAmbiguityRate: th.maxAmbiguityRate },
    },
    {
      id: "G4",
      name: "split_leakage",
      ok: examples.length > 0 && leaking.length === 0,
      value: { leakingGoalHashes: leaking.length },
      threshold: { maxLeakingGoalHashes: 0 },
    },
  ];
  return {
    ok: gates.every((gate) => gate.ok),
    gates,
    metrics: { labelCoverage, ambiguityRate, rejectedRate, labeledCount, ambiguousCount },
  };
}

/**
 * Build an adm-dataset/1 package. Writes examples.jsonl + manifest.json only
 * when every gate passes (and when a target directory is resolvable).
 */
export function buildAdmDataset({
  store,
  since = null,
  until = null,
  domain = null,
  outDir = null,
  defaultOutBase = null,
  ratios = ADM_DATASET_DEFAULT_RATIOS,
  thresholds = ADM_DATASET_DEFAULT_THRESHOLDS,
  now = Date.now(),
} = {}) {
  const collected = collectAdmExamples({ store, since, until, domain });
  const split = assignAdmSplits(collected.examples, ratios);
  const gates = evaluateAdmGates({
    examples: split.examples,
    rejected: collected.rejected,
    sampled: collected.sampled,
    thresholds,
  });
  const counts = {
    sampled: collected.sampled,
    included: split.examples.length,
    rejected: collected.rejected.length,
    labeled: gates.metrics.labeledCount,
    ambiguous: gates.metrics.ambiguousCount,
    bySplit: split.counts,
  };
  const rejectedReasons = {};
  for (const row of collected.rejected) rejectedReasons[row.reason] = (rejectedReasons[row.reason] ?? 0) + 1;
  const verdicts = { pass: 0, fail: 0, unknown: 0 };
  const modes = {};
  for (const ex of split.examples) {
    verdicts[ex.labels?.verdict ?? "unknown"] = (verdicts[ex.labels?.verdict ?? "unknown"] ?? 0) + 1;
    modes[ex.mode ?? "off"] = (modes[ex.mode ?? "off"] ?? 0) + 1;
  }
  const registryDigests = [...new Set(split.examples.map((ex) => ex.registry?.digest).filter(Boolean))].sort();

  if (!gates.ok) {
    return {
      ok: false,
      code: "ADM_DATASET_GATE_FAILED",
      gates: gates.gates,
      metrics: gates.metrics,
      counts,
      rejectedReasons,
      rejected: collected.rejected,
      written: false,
      datasetDir: null,
    };
  }

  const examplesJsonl = `${split.examples.map((ex) => JSON.stringify(ex)).join("\n")}\n`;
  const examplesDigest = sha256(examplesJsonl);
  const manifestCore = {
    schema: ADM_DATASET_SCHEMA,
    filters: { since, until, domain },
    counts,
    splits: { strategy: "time-grouped-by-goal-hash", ratios, counts: split.counts },
    distribution: {
      verdicts,
      modes,
      labelCoverage: gates.metrics.labelCoverage,
      ambiguityRate: gates.metrics.ambiguityRate,
      rejectedRate: gates.metrics.rejectedRate,
      rejectedReasons,
    },
    gates: gates.gates,
    registryDigests,
    examplesDigest,
    examplesCount: split.examples.length,
  };
  const datasetDigest = sha256(canonicalJson(manifestCore));
  const datasetDir = outDir
    ? path.resolve(outDir)
    : defaultOutBase
      ? path.join(path.resolve(defaultOutBase), datasetDigest.slice(7, 23))
      : null;
  const manifest = {
    ...manifestCore,
    datasetDigest,
    createdAt: new Date(Number.isFinite(now) ? now : Date.now()).toISOString(),
    ...(datasetDir ? { examplesFile: "examples.jsonl" } : {}),
  };
  if (datasetDir) {
    fs.mkdirSync(datasetDir, { recursive: true });
    fs.writeFileSync(path.join(datasetDir, "examples.jsonl"), examplesJsonl);
    fs.writeFileSync(path.join(datasetDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  return {
    ok: true,
    gates: gates.gates,
    metrics: gates.metrics,
    counts,
    rejectedReasons,
    rejected: collected.rejected,
    datasetDigest,
    datasetDir,
    manifestFile: datasetDir ? path.join(datasetDir, "manifest.json") : null,
    examplesFile: datasetDir ? path.join(datasetDir, "examples.jsonl") : null,
    examplesCount: split.examples.length,
    examplesDigest,
    registryDigests,
    written: Boolean(datasetDir),
    manifest,
  };
}