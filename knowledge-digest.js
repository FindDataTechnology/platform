// Knowledge upkeep digest (openspec: knowledge-onboarding-upkeep).
//
// Deterministic: counts come from the bundle + lint, never an LLM. The run
// ledger makes "new since last run" honest (baseline = last ok=1 row) and the
// overlap guard prevents two digest runs from producing contradictory counts.

import fs from "node:fs";
import path from "node:path";
import * as knowledge from "./knowledge-store.js";
import { lintBundle } from "./knowledge-lint.js";
import { listConceptFiles } from "./knowledge-map.js";

const REVIEW_AGE_DAYS = Number(process.env.KNOWLEDGE_REVIEW_AGE_DAYS) || 14;
const WEBHOOK_URL =
  (process.env.KNOWLEDGE_DIGEST_WEBHOOK_URL || process.env.MATTERMOST_WEBHOOK_URL || "").trim();

let running = false;

function mtimeMs(abs) {
  try {
    return fs.statSync(abs).mtimeMs;
  } catch {
    return 0;
  }
}

export function computeDigest({ now = Date.now(), reviewAgeDays = REVIEW_AGE_DAYS, bundleDir = knowledge.knowledgeDir() } = {}) {
  const lint = lintBundle(bundleDir, { now, reviewAgeDays });
  const port = knowledge.getStoragePort();
  const last = port.lastSuccessfulKnowledgeDigest();
  const lastMs = last ? Date.parse(last.ranAt) : 0;
  const rels = listConceptFiles(bundleDir);
  const newOrChanged = rels
    .filter((rel) => mtimeMs(path.join(bundleDir, rel)) > lastMs)
    .map((rel) => rel.replace(/\.md$/i, ""))
    .sort();
  const byRule = (rule) => lint.diagnostics.filter((d) => d.ruleId === rule);
  return {
    at: new Date(now).toISOString(),
    total: lint.conceptCount,
    newOrChanged,
    orphans: byRule("orphan").map((d) => d.rel),
    unresolved: byRule("unresolved-link").map((d) => d.rel),
    stale: byRule("stale").map((d) => d.rel),
    reviewDebt: lint.reviewDebt ?? [],
    errors: lint.errorCount,
    warnings: lint.warningCount,
    baseline: last?.ranAt ?? null,
  };
}

export function formatDigest(d) {
  const lines = [
    `知识库周报 — ${d.at.slice(0, 10)}`,
    `- 概念：${d.total}（新/变更：${d.newOrChanged.length}）`,
    `- 孤儿：${d.orphans.length}  断链：${d.unresolved.length}  过期：${d.stale.length}`,
    `- 待审超期：${d.reviewDebt.length}（阈值 ${REVIEW_AGE_DAYS} 天）`,
    `- 错误：${d.errors}  警告：${d.warnings}`,
    `- 基线：${d.baseline ? d.baseline.slice(0, 19).replace("T", " ") : "首次运行"}`,
  ];
  if (d.newOrChanged.length) lines.push(`新/变更页：${d.newOrChanged.slice(0, 10).join(", ")}`);
  if (d.reviewDebt.length) lines.push(`待审页：${d.reviewDebt.slice(0, 10).map((r) => r.rel).join(", ")}`);
  return lines.join("\n");
}

async function deliver(text) {
  if (!WEBHOOK_URL) return { delivered: false, reason: "no_webhook" };
  try {
    const res = await fetch(WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { delivered: false, reason: `http_${res.status}` };
    return { delivered: true };
  } catch (err) {
    return { delivered: false, reason: err?.message || "delivery_failed" };
  }
}

// One run. Returns the digest and delivery outcome; never throws.
export async function runDigest({ now = Date.now(), reviewAgeDays = REVIEW_AGE_DAYS, bundleDir = knowledge.knowledgeDir(), deliverFn = deliver } = {}) {
  if (running) return { skipped: true, reason: "overlap" };
  running = true;
  try {
    const digest = computeDigest({ now, reviewAgeDays, bundleDir });
    const delivery = await deliverFn(formatDigest(digest), digest);
    const ranAt = new Date(now).toISOString();
    const port = knowledge.getStoragePort();
    port.recordKnowledgeDigest({ ranAt, ok: true, delivered: delivery.delivered, summary: digest });
    if (!delivery.delivered) {
      console.warn(`[knowledge-digest] degraded delivery (${delivery.reason})\n${formatDigest(digest)}`);
    }
    return { skipped: false, digest, delivery };
  } catch (err) {
    const port = knowledge.getStoragePort();
    port.recordKnowledgeDigest({ ranAt: new Date(now).toISOString(), ok: false, delivered: false });
    console.error(`[knowledge-digest] failed: ${err?.message || err}`);
    return { skipped: false, error: err?.message || String(err), delivery: { delivered: false } };
  } finally {
    running = false;
  }
}

export function digestStatus() {
  return { running, reviewAgeDays: REVIEW_AGE_DAYS, webhookConfigured: Boolean(WEBHOOK_URL) };
}
