// Seed one of each lane for the owner-inbox acceptance run.
// Uses the SAME store APIs the server uses, against the SAME DB file, so the
// rows are indistinguishable from ones a real turn produced.
//
// Run: PLATFORM_DATA_DIR=... DB_PATH=... node scripts/_seed-inbox-acceptance.mjs <fleetId> <memberId>

import path from "node:path";
import fs from "node:fs";

const [fleetId, memberId] = process.argv.slice(2);
if (!fleetId || !memberId) {
  console.error("usage: node scripts/_seed-inbox-acceptance.mjs <fleetId> <memberId>");
  process.exit(1);
}

const dbModule = await import("../db.js");
const { getFleetDatabase } = await import("../server/routes/fleets-db.js");
const { createInputRequest } = await import("../server/input-requests.js");
const { skillEvolutionStore } = await import("../server/skill-evolution.js");

await dbModule.initDb();
const fleetDb = getFleetDatabase();

const now = Date.now();
const mk = (suffix) => `dec_${now}_${suffix}`;

// 1) plain decision (owner route)
fleetDb.appendDecision({
  id: mk("plain"),
  fleetId,
  memberId,
  question: "本周视频是否提前发布",
  options: [
    { value: "now", label: "立即发布" },
    { value: "fri", label: "周五发布" },
  ],
  severity: "high",
  recommendation: "fri",
  suggestedDeadline: "48 小时内",
  submittedAt: now,
});

// 2) config-change: carries detail.changes — the surface must render it
fleetDb.appendDecision({
  id: mk("cfg"),
  fleetId,
  memberId,
  question: "把日常巡检节奏改为每天 10 点",
  options: [
    { value: "yes", label: "同意" },
    { value: "no", label: "不同意" },
  ],
  severity: "normal",
  itemType: "config-change",
  detail: {
    changes: { cadenceDaily: "0 10 * * *" },
    diff: "- cadenceDaily: \"0 9 * * *\"\n+ cadenceDaily: \"0 10 * * *\"",
    settlement: { metric_ref: "reports_per_day", comparator: "gte", threshold: 1 },
  },
  submittedAt: now - 60_000,
});

// 3) carrier-change: consequence must name the post and its new carrier
fleetDb.appendDecision({
  id: mk("carrier"),
  fleetId,
  memberId,
  question: "该岗位是否改用 worker 承载",
  options: [
    { value: "yes", label: "改为 worker" },
    { value: "no", label: "保持 auto" },
  ],
  severity: "normal",
  itemType: "carrier-change",
  detail: { changes: { memberId, carrier: "worker" } },
  submittedAt: now - 120_000,
});

// 4) a deputy-routed item — must NEVER appear in the owner inbox
fleetDb.appendDecision({
  id: mk("deputy"),
  fleetId,
  memberId,
  question: "例行运营：这条不该出现在主人的待办里",
  options: [
    { value: "a", label: "A" },
    { value: "b", label: "B" },
  ],
  severity: "low",
  route: "deputy",
  submittedAt: now,
});

// 5) an approved-but-undelivered ruling — the 在途 tab
const inflight = fleetDb.appendDecision({
  id: mk("inflight"),
  fleetId,
  memberId,
  question: "上季度素材是否归档",
  options: [
    { value: "yes", label: "归档" },
    { value: "no", label: "不归档" },
  ],
  severity: "normal",
  submittedAt: now - 3600_000,
});
fleetDb.transitionDecision(inflight.id, "open", { state: "approved", resolvedAt: now - 1800_000, resolvedBy: "owner" });

// 6) an input request awaiting an answer
const owner = process.env.SEED_OWNER_EMAIL || "owner@local";
createInputRequest(dbModule.getDb(), {
  ownerEmail: owner,
  sessionId: "seed-session",
  card: {
    type: "form",
    title: "这批 12 家商户归属谁",
    fields: [{ key: "owner", label: "跟进人", type: "text", required: true }],
  },
  policy: { onUnattended: "escalate", ttlSec: 600 },
});

// 7) a skill candidate with NO evaluation yet (never counts as passed)
const store = skillEvolutionStore();
const created = store.createCandidate({
  name: `quarterly-report-${now}`,
  description: "季度报表口径对齐",
  body: "当需要产出季度报表时：先确认口径（自然季度 or 财年）、再对齐上一期口径、最后核对同比基数。适用于所有对外报表。",
  evidence: { source: "turn:seed", solved: "两次口径不一致导致的返工", scenario: "把上季度报表按新口径重算" },
  proposedBy: owner,
});

console.log(JSON.stringify({
  decisions: [mk("plain"), mk("cfg"), mk("carrier"), mk("inflight")],
  deputyDecision: mk("deputy"),
  candidate: created.candidate?.id ?? null,
}, null, 2));
