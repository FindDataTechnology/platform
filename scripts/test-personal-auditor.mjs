// 审计官与判例准入 smoke (widen-deputy-to-personal-domains 3.x / 2.3-2.4)
// Run: node --test scripts/test-personal-auditor.mjs

import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "auditor-"));
process.env.CRON_STORAGE_PATH = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DSH_HOME = path.join(tmp, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const { initDb } = await import("/Users/chengsishi/finddata/paas/db.js");
const { createFleetDatabase, setFleetDatabase } = await import("/Users/chengsishi/finddata/paas/server/routes/fleets-db.js");
const { auditorAllowedFor } = await import("/Users/chengsishi/finddata/paas/lib/auditor-tool-face.js");
await initDb();
const f = createFleetDatabase({});
setFleetDatabase(f);

f.createFleet({ id: "f1", name: "审计舰队", ownerEmail: "o@t" });
// 无委托状 → 不允许审计官
assert.equal(auditorAllowedFor(f.getFleetMandatePolicy("f1")), false, "no mandate → no auditor");

// 配一个域之后允许
f.setCellMandatePolicy({ version: 2, domains: { ops: { mode: "draft" } } });
assert.equal(auditorAllowedFor(f.getFleetMandatePolicy("f1")), true);

// 判例准入：deputy-ruled 不进判例；owner-authored 进
const mk = (id, extra) => f.appendDecision({
  id, fleetId: "f1", memberId: "m1", question: "q-" + id, options: [{ value: "a" }],
  route: "deputy", category: "routine-ops", ...extra,
});
mk("d1");
f.transitionDecision("d1", "open", { state: "delivered", resolvedBy: "deputy", resolvedAt: Date.now(), resolution: { choice: "a" }, precedentGrade: "deputy-ruled" });
mk("d2");
f.transitionDecision("d2", "open", { state: "delivered", resolvedBy: "owner", resolvedAt: Date.now(), resolution: { choice: "a" }, precedentGrade: "owner-authored" });

const citable = f.listCitablePrecedents({ fleetId: "f1" });
assert.deepEqual(citable.map((d) => d.id), ["d2"], "deputy-ruled must not be citable");

// 反例：被驳回的那条
mk("d3", { recommendation: "a" });
f.transitionDecision("d3", "open", { state: "rejected", resolvedBy: "owner", resolvedAt: Date.now(), resolution: { choice: null }, precedentGrade: "owner-authored" });
const overruled = f.listOverruledDecisions({ fleetId: "f1" });
assert.deepEqual(overruled.map((d) => d.id), ["d3"]);

// 一致率：d3 推荐 a 却被驳回 → 0/1
const stats = f.decisionConsistency({ fleetId: "f1" });
console.log("consistency:", JSON.stringify(stats));
assert.equal(stats.samples, 1);
assert.equal(stats.agrees, 0);

console.log("AUDITOR SMOKE OK");
