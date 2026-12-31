import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "budget-cancel-"));
process.env.TIDE_DB = path.join(dir, "tide.db");
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const m = await import(path.join(REPO, "lib", "wave-ledger.js"));
m.configureWaveLedgerDb(process.env.TIDE_DB);

test("cancelTask closes open session_budget rows for the task", async () => {
  const w = m.createWave({ capacity: 3 });
  m.createTask({ taskId: "t-budget-1", waveId: w.waveId, changeId: "x", repo: dir, baseSha: "abc", branch: "b", fileWhitelist: ["./"], acceptance: [{ id: "ticks", kind: "file-contains", target: "x", expect: "y" }], card: { schema: "run-card/1" } });
  m.offerTask("t-budget-1");
  m.claimTask("t-budget-1", { agent: "a", leaseMs: 60_000 });
  m.admitSession({ sessionId: "s-1", taskId: "t-budget-1", parentId: "mgr", agent: "doubao" });
  const before = m.sessionBudgetStatus({ parentId: "mgr" });
  assert.ok(before.live >= 1, "budget row is live before cancel");
  await m.cancelTask("t-budget-1", { executorStop: async () => ({ ok: true }) });
  const after = m.sessionBudgetStatus({ parentId: "mgr" });
  assert.equal(after.live, before.live - 1, "cancel closed the budget row");
});
