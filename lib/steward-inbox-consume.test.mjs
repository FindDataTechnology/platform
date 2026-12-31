// ── steward 收件箱消费（facet-agent-comm 值守闭环）contract ──────────────────
// 临时 better-sqlite3 夹具 + 注入 facts（不连 Tide PG、不碰真账本）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createEnvelope } from "./agent-message.js";
import { openAgentMessageDb, createAgentMessageStore, resetAgentMessageDbCache } from "./agent-message-store.js";
import {
  BLOCKER_DEDUPE_PREFIX,
  STEWARD_CONSUME_BY,
  TRIAGE_PREFIX,
  applyInboxConsume,
  collectConsumeRefs,
  collectTideFacts,
  consumeStewardInbox,
  planInboxConsume,
  triageMessage,
} from "./steward-inbox-consume.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "steward-consume-"));
test.after(() => {
  resetAgentMessageDbCache();
  fs.rmSync(TMP, { recursive: true, force: true });
});

let n = 0;
function fresh() {
  n += 1;
  const file = path.join(TMP, `inbox-${n}.db`);
  const { db, backend } = openAgentMessageDb({ sqlitePath: file });
  const store = createAgentMessageStore(db);
  store.ensureSchema();
  return { store, db, file, backend };
}

let seq = 0;
function blocker({ id, change = "chg-a", task = "bl-a--1.1", now = 1_000_000, dedupeKey } = {}) {
  seq += 1;
  const refs = [];
  if (change) refs.push(`change:${change}`);
  if (task) refs.push(`task:${task}`);
  return createEnvelope(
    {
      from: "role:tide-worker",
      to: "role:tide-steward",
      form: "request",
      title: `[ledger] blocker ${id ?? seq}`,
      refs,
      dedupeKey: dedupeKey ?? `${BLOCKER_DEDUPE_PREFIX}ledger:fp_${id ?? seq}`,
    },
    { now, newId: () => id ?? `amsg_test_${seq}` },
  );
}

const FACTS = {
  ok: true,
  changes: { "chg-archived": "archived", "chg-planned": "planned", "chg-archived-2": "archived" },
  tasks: { "bl-done--1.1": "done", "bl-cancel--1.1": "cancelled", "bl-ready--1.1": "ready", "bl-queued--1.1": "queued" },
};

test("T1 triageMessage: archived change → resolve; done/cancelled task → resolve; in-flight → ack", () => {
  const mk = (over) => ({ id: over.id ?? "m", form: "request", state: "open", dedupeKey: over.dedupeKey ?? `${BLOCKER_DEDUPE_PREFIX}x:fp_1`, refs: over.refs ?? [] });
  const archived = triageMessage(mk({ refs: ["change:chg-archived", "task:bl-ready--1.1"] }), FACTS);
  assert.equal(archived.action, "resolve");
  assert.match(archived.reason, /^steward-triage: change chg-archived archived$/);
  assert.deepEqual(archived.evidence, ["change:chg-archived=archived"]);

  const done = triageMessage(mk({ refs: ["change:chg-planned", "task:bl-done--1.1"] }), FACTS);
  assert.equal(done.action, "resolve");
  assert.equal(done.reason, "steward-triage: task bl-done--1.1 done");

  const cancelled = triageMessage(mk({ refs: ["task:bl-cancel--1.1"] }), FACTS);
  assert.equal(cancelled.action, "resolve");
  assert.equal(cancelled.reason, "steward-triage: task bl-cancel--1.1 cancelled");

  for (const task of ["bl-ready--1.1", "bl-queued--1.1", "bl-unknown--9.9"]) {
    const acked = triageMessage(mk({ refs: ["change:chg-planned", `task:${task}`] }), FACTS);
    assert.equal(acked.action, "ack", task);
    assert.match(acked.reason, /^steward-triage: claimed; /);
    assert.match(acked.reason, /change chg-planned planned/);
  }

  // 无 refs 的 blocker → ack（认领，不猜它已办）
  const noRefs = triageMessage(mk({ refs: [] }), FACTS);
  assert.equal(noRefs.action, "ack");
  assert.match(noRefs.reason, /no change\/task refs/);
});

test("T2 triageMessage: non-blocker / already-acked are kept untouched", () => {
  const other = triageMessage({ id: "m2", form: "request", state: "open", dedupeKey: "manual:fp_x", refs: ["change:chg-archived"] }, FACTS);
  assert.equal(other.action, "keep");
  const acked = triageMessage({ id: "m3", state: "acked", dedupeKey: `${BLOCKER_DEDUPE_PREFIX}env:fp_2`, refs: ["change:chg-archived"] }, FACTS);
  assert.equal(acked.action, "keep");
  assert.match(acked.reason, /already acked/);
});

test("T3 planInboxConsume: overdue first, limit honored, counts right", () => {
  const now = 10_000_000;
  const msgs = [
    { id: "a", state: "open", dedupeKey: `${BLOCKER_DEDUPE_PREFIX}c:fp_a`, refs: ["change:chg-planned"], dueAt: now + 5_000, createdAt: 1 },
    { id: "b", state: "open", dedupeKey: `${BLOCKER_DEDUPE_PREFIX}c:fp_b`, refs: ["change:chg-planned"], dueAt: now - 5_000, createdAt: 2 },
    { id: "c", state: "open", dedupeKey: `${BLOCKER_DEDUPE_PREFIX}c:fp_c`, refs: ["change:chg-archived"], dueAt: now - 1_000, createdAt: 3 },
    { id: "d", state: "open", dedupeKey: "other:fp_d", refs: [], dueAt: now - 9_000, createdAt: 4 },
  ];
  const plan = planInboxConsume(msgs, FACTS, { now, limit: 3 });
  assert.equal(plan.limit, 3);
  assert.equal(plan.dispositions.length, 3);
  assert.deepEqual(plan.dispositions.map((d) => d.id), ["d", "b", "c"]);
  assert.deepEqual(plan.counts, { resolve: 1, ack: 1, keep: 1 });
  const all = planInboxConsume(msgs, FACTS, { now, limit: 50 });
  assert.deepEqual(all.counts, { resolve: 1, ack: 2, keep: 1 });
});

test("T4 collectConsumeRefs + collectTideFacts: one query each, parameters bound", () => {
  const msgs = [
    { refs: ["change:chg-b", "task:bl-2", "sha:abc"] },
    { refs: ["change:chg-a", "task:bl-1"] },
    { refs: ["change:chg-a"] },
  ];
  const { changeIds, taskIds } = collectConsumeRefs(msgs);
  assert.deepEqual(changeIds, ["chg-a", "chg-b"]);
  assert.deepEqual(taskIds, ["bl-1", "bl-2"]);

  const calls = [];
  const fakeDb = {
    prepare(sql) {
      return {
        all(...params) {
          calls.push({ sql, params });
          if (sql.includes("FROM changes")) return [{ change_id: "chg-a", phase: "archived" }];
          return [{ task_id: "bl-1", status: "done" }];
        },
      };
    },
  };
  const facts = collectTideFacts({ changeIds, taskIds, db: fakeDb });
  assert.equal(facts.ok, true);
  assert.deepEqual(facts.changes, { "chg-a": "archived" });
  assert.deepEqual(facts.tasks, { "bl-1": "done" });
  assert.equal(calls.length, 2);
  assert.match(calls[0].sql, /IN \(\?, \?\)/);
  assert.deepEqual(calls[0].params, ["chg-a", "chg-b"]);
  assert.deepEqual(calls[1].params, ["bl-1", "bl-2"]);

  // no tide target → ok:false, query not attempted
  const none = collectTideFacts({ changeIds: ["x"], taskIds: [], db: null });
  assert.equal(none.ok, false);
  assert.equal(none.error, "no_tide_pg_target");
});

test("T5 consumeStewardInbox: no tide facts → ok:false and NOTHING written", () => {
  const { store, file } = fresh();
  const e = blocker({ id: "amsg_t5", change: "chg-archived", task: "bl-done--1.1" });
  store.insert(e);
  const out = consumeStewardInbox({ sqlitePath: file, apply: true, now: 2_000_000, tideDb: null });
  assert.equal(out.ok, false);
  assert.equal(out.error, "no_tide_pg_target");
  assert.equal(store.getById("amsg_t5").state, "open");
});

test("T6 consumeStewardInbox apply: resolve/ack land through the state machine", () => {
  const { store, file, backend } = fresh();
  store.insert(blocker({ id: "amsg_arch", change: "chg-archived", task: "bl-ready--1.1", now: 1_000_000 }));
  store.insert(blocker({ id: "amsg_done", change: "chg-planned", task: "bl-done--1.1", now: 1_000_000 }));
  store.insert(blocker({ id: "amsg_ready", change: "chg-planned", task: "bl-ready--1.1", now: 1_000_000 }));
  store.insert(
    createEnvelope(
      { from: "role:tide-worker", to: "role:tide-steward", form: "request", title: "非 blocker 的普通请求", dedupeKey: "manual:fp_1", refs: ["change:chg-archived"] },
      { now: 1_000_000, newId: () => "amsg_other" },
    ),
  );
  const now = Date.now() + 2 * 86_400_000; // 全部 overdue
  const dry = consumeStewardInbox({ sqlitePath: file, facts: FACTS, apply: false, now });
  assert.equal(dry.ok, true);
  assert.equal(dry.backend, backend);
  assert.equal(dry.before.overdue, 4, "dry-run: 4 条都还 overdue");
  assert.deepEqual(dry.planned, { resolve: 2, ack: 1, keep: 1 });
  assert.deepEqual(dry.applied, { ack: 0, resolve: 0, skipped: 0, failed: 0 });
  assert.equal(store.getById("amsg_arch").state, "open", "dry-run writes nothing");

  const out = consumeStewardInbox({ sqlitePath: file, facts: FACTS, apply: true, now });
  assert.equal(out.ok, true);
  assert.deepEqual(out.applied, { ack: 1, resolve: 2, skipped: 0, failed: 0 });
  const arch = store.getById("amsg_arch");
  assert.equal(arch.state, "resolved");
  assert.equal(arch.resolvedBy, STEWARD_CONSUME_BY);
  assert.equal(arch.resolution, `${TRIAGE_PREFIX} change chg-archived archived`);
  assert.equal(store.getById("amsg_done").resolution, `${TRIAGE_PREFIX} task bl-done--1.1 done`);
  const ready = store.getById("amsg_ready");
  assert.equal(ready.state, "acked");
  assert.equal(ready.ackedBy, STEWARD_CONSUME_BY);
  assert.equal(store.getById("amsg_other").state, "open", "non-blocker 不替 steward 作主");
  // overdue 只剩那条 non-blocker（ack 过的不再欠 ack 义务）
  assert.equal(out.after.overdue, 1);
  assert.equal(out.after.states.resolved, 2);
  assert.equal(out.after.states.acked, 1);
  assert.equal(out.after.states.open, 1);
});

test("T7 applyInboxConsume: illegal transition counted as skipped, never throws", () => {
  const { store } = fresh();
  store.insert(blocker({ id: "amsg_dup", change: "chg-archived", task: "bl-ready--1.1", now: 1_000_000 }));
  store.transition("amsg_dup", "resolved", { by: "role:tide-steward", note: "done before" });
  const res = applyInboxConsume(
    store,
    [
      { id: "amsg_dup", action: "resolve", reason: "steward-triage: again" },
      { id: "amsg_missing", action: "ack", reason: "steward-triage: missing" },
      { id: "amsg_keep", action: "keep", reason: "noop" },
    ],
    { now: 2_000_000 },
  );
  assert.deepEqual(res.applied, { ack: 0, resolve: 0, skipped: 2, failed: 0 });
  assert.deepEqual(res.errors, []);
  assert.equal(store.getById("amsg_dup").resolution, "done before", "已有结案不改写");
});

test("T8 limit caps one batch; remaining items stay for the next round", () => {
  const { store, file } = fresh();
  for (let i = 0; i < 5; i += 1) {
    store.insert(blocker({ id: `amsg_lim_${i}`, change: "chg-archived", task: "bl-ready--1.1", now: 1_000_000 + i }));
  }
  const now = Date.now() + 2 * 86_400_000;
  const first = consumeStewardInbox({ sqlitePath: file, facts: FACTS, apply: true, now, limit: 2 });
  assert.deepEqual(first.applied, { ack: 0, resolve: 2, skipped: 0, failed: 0 });
  assert.equal(first.after.open, 3);
  const second = consumeStewardInbox({ sqlitePath: file, facts: FACTS, apply: true, now, limit: 10 });
  assert.deepEqual(second.applied, { ack: 0, resolve: 3, skipped: 0, failed: 0 });
  assert.equal(second.after.open, 0);
});

test("T9 steward duty workflow wires consumeStewardInbox into real tide-watch rounds only", () => {
  const runner = fs.readFileSync(path.join(ROOT, "scripts", "steward-duty-run.mjs"), "utf8");
  assert.match(runner, /import \{ runStewardDutyRound \} from "\.\.\/lib\/steward-duty-workflow\.js";/);
  const src = fs.readFileSync(path.join(ROOT, "lib", "steward-duty-workflow.js"), "utf8");
  assert.match(src, /import \{ consumeStewardInbox \} from "\.\/steward-inbox-consume\.js";/);
  assert.match(src, /!fixturePath &&\s*plan\.duty\.id === "tide-watch" &&\s*inputSource\?\.kind === "collected"/);
  assert.match(src, /consumeStewardInbox\(\{ env, limit: lim, apply: true, now: runAt \}\)/);
  assert.match(src, /STEWARD_INBOX_CONSUME \?\? "1"/);
  assert.match(src, /inboxConsume/);
  // 非真机（fixture / 非 tide-watch / 非 collected）不写：守卫块必须逐个排除。
  const guard = src.slice(src.indexOf("let inboxConsume = null;"), src.indexOf("const report = reportBody("));
  assert.match(guard, /!fixturePath/);
  assert.match(guard, /plan\.duty\.id === "tide-watch"/);
  assert.match(guard, /inputSource\?\.kind === "collected"/);
});