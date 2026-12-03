// In-cell weekly knowledge digest scheduler
// (openspec: knowledge-onboarding-upkeep).
//
// The bundle is per-cell data, so the schedule must live in the cell. A dormant
// cell cannot fire on time; on the next boot the scheduler catches up when the
// last successful run is older than the window, which is why every digest run
// records the last successful baseline.

import schedule from "node-schedule";
import * as knowledge from "./knowledge-store.js";
import { runDigest, digestStatus } from "./knowledge-digest.js";

const DISABLED = process.env.KNOWLEDGE_DIGEST_DISABLED === "1";
const CRON = (process.env.KNOWLEDGE_DIGEST_CRON || "0 9 * * 1").trim();
const TZ = (process.env.KNOWLEDGE_DIGEST_TZ || "").trim();
const CATCHUP_MS = (Number(process.env.KNOWLEDGE_DIGEST_CATCHUP_HOURS) || 24 * 7) * 3600_000;

let job = null;

export function startKnowledgeDigestScheduler() {
  if (DISABLED) {
    console.log("[knowledge-digest] disabled by KNOWLEDGE_DIGEST_DISABLED=1");
    return { disabled: true };
  }
  const port = knowledge.getStoragePort();
  // Check if storage is ready by trying a simple query
  let storageReady = false;
  try {
    port.listKnowledgeDigests(1);
    storageReady = true;
  } catch {
    storageReady = false;
  }
  if (!storageReady) {
    console.log("[knowledge-digest] storage unavailable; scheduler not armed");
    return { disabled: false, armed: false, reason: "storage_unavailable" };
  }
  try {
    job = schedule.scheduleJob({ rule: CRON, ...(TZ ? { tz: TZ } : {}) }, () => {
      void runDigest();
    });
  } catch (err) {
    console.error(`[knowledge-digest] invalid schedule ${JSON.stringify(CRON)}: ${err?.message || err}`);
    return { disabled: false, armed: false, reason: "invalid_schedule" };
  }
  if (!job) {
    console.error(`[knowledge-digest] schedule did not arm: ${JSON.stringify(CRON)}`);
    return { disabled: false, armed: false, reason: "unarmed" };
  }

  // Catch-up after a dormant period.
  const last = port.lastSuccessfulKnowledgeDigest();
  const lastMs = last ? Date.parse(last.ranAt) : 0;
  if (Date.now() - lastMs > CATCHUP_MS) {
    setTimeout(() => void runDigest(), 30_000).unref?.();
  }

  console.log(
    `[knowledge-digest] armed ${JSON.stringify(CRON)}${TZ ? ` tz=${TZ}` : ""} ` +
      `(webhook ${digestStatus().webhookConfigured ? "configured" : "missing"})`,
  );
  return { disabled: false, armed: true };
}

export function stopKnowledgeDigestScheduler() {
  if (job) job.cancel();
  job = null;
}
