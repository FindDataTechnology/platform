#!/usr/bin/env node
// 6.1 会话事件日志落 PG（append-only 表 + 哈希链）与 wake(sessionId) 重放恢复的真实回归。
//
// 用本机真实 PostgreSQL（agent_runner_test 库，或 AGENT_RUNNER_TENANT_QUOTA_PG_URL / FLOTILLA_PG_URL）
// 建隔离 schema，跑完 drop；连不上 PG 时整组 skip（不伪造通过）。
//
// 覆盖：
//   1) session-log.js 的哈希链原样落表（sink 写入 == 内存内核 append 的 seq/hash 链）
//   2) append-only 由数据库守：UPDATE / DELETE / TRUNCATE 全部被触发器拒绝
//   3) 链守卫：跳号（CHAIN_GAP）/ prev_hash 不衔接（CHAIN_MISMATCH）/ 重复 seq（SEQ_CONFLICT）
//   4) entry 自校验：hash 与链公式不符直接拒绝（ENTRY_HASH_MISMATCH）
//   5) wake(sessionId)：读回 → 验链 → replay（turns/toolCalls/messages/lastSeq）
//   6) 篡改（临时关触发器改 payload）→ wake 报 LOG_CORRUPT，不装看不见
//   7) sink 失败留存重试：第 N 条写失败后，第 N+1 条 sink 会先补 N 再写 N+1（链条不出洞）
//   8) supervisor 接线：admit/release 的每个事件进 PG；新 supervisor（只给 loadLog）wake 重放恢复；
//      终态会话不复活；续写后的链在 PG 里仍可验
//
//   node scripts/test-session-log-pg.mjs
import assert from "node:assert/strict";
import { userInfo } from "node:os";
import pg from "pg";

import {
  DEFAULT_SESSION_LOG_TABLE,
  SessionLogPgError,
  createPgSessionLogStore,
  sessionLogDdl,
} from "../agent-runner/session-plane/session-log-pg.js";
import { append as appendLog, createSessionLog, entryHash, verify } from "../agent-runner/session-plane/session-log.js";
import { createSessionSupervisor } from "../agent-runner/session-plane/supervisor.js";

const { Client, Pool } = pg;
const IMG = `registry.example.test:5000/alpine@sha256:${"d".repeat(64)}`;

const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const skip = (message) => Object.assign(new Error(message), { skip: true });

async function probeWritableSchema(url) {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 1500 });
  const probe = `ar_slog_probe_${process.pid}_${Date.now().toString(36)}`;
  try {
    await client.connect();
    await client.query(`CREATE SCHEMA "${probe}"`);
    await client.query(`DROP SCHEMA "${probe}" CASCADE`);
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => {});
  }
}

async function resolvePgUrl() {
  const candidates = [];
  const explicit = String(process.env.AGENT_RUNNER_TENANT_QUOTA_PG_URL || process.env.FLOTILLA_PG_URL || "").trim();
  if (explicit) candidates.push(explicit);
  const user = encodeURIComponent(process.env.PGUSER || userInfo().username || "postgres");
  const password = process.env.PGPASSWORD ? `:${encodeURIComponent(process.env.PGPASSWORD)}` : "";
  const host = process.env.PGHOST || "127.0.0.1";
  const port = process.env.PGPORT || "5432";
  const database = process.env.AGENT_RUNNER_TEST_PG_DATABASE || "agent_runner_test";
  candidates.push(`postgresql://${user}${password}@${host}:${port}/${database}`);
  for (const url of candidates) if (await probeWritableSchema(url)) return url;
  return null;
}

const PG_URL = await resolvePgUrl();
const NO_PG = "PostgreSQL not reachable (set AGENT_RUNNER_TENANT_QUOTA_PG_URL or create local agent_runner_test)";

let schemaSeq = 0;
async function withSchema(fn) {
  if (!PG_URL) throw skip(NO_PG);
  const schema = `ar_slog_${process.pid}_${(++schemaSeq).toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const admin = new Pool({ connectionString: PG_URL, max: 2 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  try {
    return await fn(schema, admin);
  } finally {
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`).catch(() => {});
    await admin.end().catch(() => {});
  }
}

function fakeK8s() {
  const pods = new Map();
  let n = 0;
  return {
    pods,
    async apply(spec) {
      const name = spec.metadata.name;
      n += 1;
      pods.set(name, { spec, endpoint: `http://10.42.1.${n}:8891` });
      return { name };
    },
    async waitReady({ name }) {
      const p = pods.get(name);
      if (!p) throw new Error(`unknown pod ${name}`);
      return { endpoint: p.endpoint };
    },
    async endpointOf({ name }) {
      return pods.get(name)?.endpoint ?? null;
    },
    async delete({ name }) {
      pods.delete(name);
    },
  };
}

async function waitFor(fn, { timeoutMs = 4000, intervalMs = 15, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

check("DDL：建表 + 链守卫触发器 + append-only 触发器 + 关截断触发器都真实存在于 pg_trigger", async () => {
  await withSchema(async (schema, admin) => {
    const ddl = sessionLogDdl({ schema, table: DEFAULT_SESSION_LOG_TABLE });
    assert.ok(ddl.statements.some((s) => /CREATE TABLE IF NOT EXISTS/.test(s)));
    const store = createPgSessionLogStore({ pool: admin, schema });
    await store.ensureSchema();
    const r = await admin.query(
      `SELECT tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2 AND NOT t.tgisinternal ORDER BY tgname`,
      [schema, DEFAULT_SESSION_LOG_TABLE],
    );
    const names = r.rows.map((x) => x.tgname);
    assert.ok(names.includes(`${DEFAULT_SESSION_LOG_TABLE}_chain_guard`), `缺链守卫触发器：${names}`);
    assert.ok(names.includes(`${DEFAULT_SESSION_LOG_TABLE}_append_only`), `缺 append-only 触发器：${names}`);
    assert.ok(names.includes(`${DEFAULT_SESSION_LOG_TABLE}_no_truncate`), `缺截断守卫触发器：${names}`);
    // 幂等：ensureSchema 可重复跑
    await store.ensureSchema();
  });
});

check("落表：sink 写入的 seq/hash 链与 session-log.js 内存内核逐条一致；load 读回同一形状", async () => {
  await withSchema(async (schema, admin) => {
    const store = createPgSessionLogStore({ pool: admin, schema });
    await store.ensureSchema();
    const sid = "s-chain";
    const mem = createSessionLog({ sessionId: sid });
    const entries = [
      appendLog(mem, { type: "session.started", payload: { slotId: "slot-1", harness: "claude-code", userId: "u1", coldStart: true }, at: 1000 }),
      appendLog(mem, { type: "turn.start", payload: { inputChars: 12 }, at: 1100 }),
      appendLog(mem, { type: "tool.call", payload: { name: "read_file" }, at: 1200 }),
      appendLog(mem, { type: "message", payload: { role: "assistant", text: "hi" }, at: 1300 }),
    ];
    for (const entry of entries) await store.sink({ sessionId: sid, entry });
    const loaded = await store.load(sid);
    assert.deepEqual(loaded, entries, "PG 读回的事件必须与内存哈希链逐字段一致");
    assert.equal(verify(createSessionLog({ sessionId: sid, entries: loaded })).ok, true);
    const h = await store.head(sid);
    assert.deepEqual(h, { seq: 3, at: 1300, hash: entries[3].hash });
    const sessions = await store.listSessions();
    assert.deepEqual(sessions.map((x) => x.sessionId), [sid]);
    assert.equal(sessions[0].entries, 4);
    const all = await store.loadAll();
    assert.equal(all.get(sid).length, 4);
    assert.equal((await store.verifySession(sid)).ok, true);
  });
});

check("append-only：UPDATE / DELETE / TRUNCATE 都被数据库触发器拒绝（不是靠调用方自觉）", async () => {
  await withSchema(async (schema, admin) => {
    const store = createPgSessionLogStore({ pool: admin, schema });
    await store.ensureSchema();
    const mem = createSessionLog({ sessionId: "s-ro" });
    const e0 = appendLog(mem, { type: "session.started", payload: { harness: "claude-code" }, at: 1 });
    await store.sink({ sessionId: "s-ro", entry: e0 });
    const table = `"${schema}"."${DEFAULT_SESSION_LOG_TABLE}"`;
    await assert.rejects(() => admin.query(`UPDATE ${table} SET payload = '{"tampered":true}'::jsonb WHERE session_id='s-ro' AND seq=0`), /append-only/);
    await assert.rejects(() => admin.query(`DELETE FROM ${table} WHERE session_id='s-ro' AND seq=0`), /append-only/);
    await assert.rejects(() => admin.query(`TRUNCATE ${table}`), /append-only/);
    const loaded = await store.load("s-ro");
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].payload.harness, "claude-code", "被拒的改写不能留下半截效果");
  });
});

check("链守卫：跳号 CHAIN_GAP / prev_hash 不衔接 CHAIN_MISMATCH / 重复 seq SEQ_CONFLICT / 坏 hash ENTRY_HASH_MISMATCH", async () => {
  await withSchema(async (schema, admin) => {
    const store = createPgSessionLogStore({ pool: admin, schema });
    await store.ensureSchema();
    const mem = createSessionLog({ sessionId: "s-gap" });
    const e0 = appendLog(mem, { type: "session.started", payload: { harness: "claude-code" }, at: 1 });
    await store.sink({ sessionId: "s-gap", entry: e0 });
    // 跳号：seq=2 没有 seq=1 前驱 → DB 链守卫拒绝（每个失败用例独立 session，避免失败条目留在重试队列里）
    const gapEntry = { seq: 2, at: 2, type: "turn.start", payload: null, prevHash: e0.hash, hash: entryHash(e0.hash, 2, "turn.start", null) };
    await assert.rejects(() => store.sink({ sessionId: "s-gap", entry: gapEntry }), (e) => e instanceof SessionLogPgError && e.code === "CHAIN_GAP");
    // prev_hash 不衔接：seq=1 但 prevHash 不是 seq=0 的 hash（先有 seq=0 前驱，触发的是衔接断言而不是跳号）
    await store.sink({ sessionId: "s-badprev", entry: e0 });
    const badPrev = { seq: 1, at: 2, type: "turn.start", payload: null, prevHash: "f".repeat(64), hash: entryHash("f".repeat(64), 1, "turn.start", null) };
    await assert.rejects(() => store.sink({ sessionId: "s-badprev", entry: badPrev }), (e) => e instanceof SessionLogPgError && e.code === "CHAIN_MISMATCH");
    // 重复 seq：同一条再写一次 → 主键冲突（不改写已有历史）
    await assert.rejects(() => store.sink({ sessionId: "s-gap", entry: e0 }), (e) => e instanceof SessionLogPgError && e.code === "SEQ_CONFLICT");
    // hash 与链公式不符：validateEntry 直接拒
    const forged = { ...e0, seq: 1, prevHash: e0.hash, hash: "0".repeat(64) };
    await assert.rejects(() => store.sink({ sessionId: "s-forged", entry: forged }), (e) => e instanceof SessionLogPgError && e.code === "ENTRY_HASH_MISMATCH");
  });
});

check("wake(sessionId)：读回整条链 → 验链 → replay 出 turns/toolCalls/messages/lastSeq；没有日志明确报 SESSION_NOT_FOUND", async () => {
  await withSchema(async (schema, admin) => {
    const store = createPgSessionLogStore({ pool: admin, schema });
    await store.ensureSchema();
    const sid = "s-wake-pg";
    const mem = createSessionLog({ sessionId: sid });
    const entries = [
      appendLog(mem, { type: "session.started", payload: { slotId: "slot-1", harness: "claude-code", userId: "u1" }, at: 10 }),
      appendLog(mem, { type: "turn.start", payload: {}, at: 20 }),
      appendLog(mem, { type: "tool.call", payload: { name: "bash" }, at: 30 }),
      appendLog(mem, { type: "message", payload: { role: "assistant", text: "done" }, at: 40 }),
      appendLog(mem, { type: "turn.start", payload: {}, at: 50 }),
      appendLog(mem, { type: "turn.end", payload: { ok: true }, at: 60 }),
    ];
    for (const entry of entries) await store.sink({ sessionId: sid, entry });
    const w = await store.wake(sid);
    assert.equal(w.ok, true);
    assert.equal(w.events, 6);
    assert.equal(w.lastSeq, 5);
    assert.equal(w.lastAt, 60);
    assert.equal(w.head, entries[5].hash);
    assert.equal(w.replay.turns, 2);
    assert.deepEqual(w.replay.toolCalls, ["bash"]);
    assert.deepEqual(w.replay.messages, [{ role: "assistant", text: "done" }]);
    await assert.rejects(() => store.wake("s-nope"), (e) => e instanceof SessionLogPgError && e.code === "SESSION_NOT_FOUND");
  });
});

check("篡改拒绝：临时关触发器改掉 payload 再打开 → wake 报 LOG_CORRUPT（brokenAt/reason 指到被改那条）", async () => {
  await withSchema(async (schema, admin) => {
    const store = createPgSessionLogStore({ pool: admin, schema });
    await store.ensureSchema();
    const sid = "s-tamper";
    const mem = createSessionLog({ sessionId: sid });
    const entries = [
      appendLog(mem, { type: "session.started", payload: { harness: "claude-code" }, at: 1 }),
      appendLog(mem, { type: "turn.start", payload: {}, at: 2 }),
    ];
    for (const entry of entries) await store.sink({ sessionId: sid, entry });
    const table = `"${schema}"."${DEFAULT_SESSION_LOG_TABLE}"`;
    await admin.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
    await admin.query(`UPDATE ${table} SET payload = '{"tampered":true}'::jsonb WHERE session_id = $1 AND seq = 1`, [sid]);
    await admin.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
    await assert.rejects(
      () => store.wake(sid),
      (e) => e instanceof SessionLogPgError && e.code === "LOG_CORRUPT" && e.detail?.brokenAt === 1 && e.detail?.reason === "content-tampered",
    );
  });
});

check("sink 失败不留洞：第 N 条失败后，下一条 sink 先补 N 再写 N+1，链条仍连续可验", async () => {
  await withSchema(async (schema, admin) => {
    let failSeq = 2;
    let failedOnce = false;
    const flaky = {
      query: async (sql, params) => {
        if (!failedOnce && /INSERT INTO/.test(String(sql)) && params?.[1] === failSeq) {
          failedOnce = true;
          const e = new Error("simulated pg outage");
          e.code = "08006";
          throw e;
        }
        return admin.query(sql, params);
      },
    };
    const store = createPgSessionLogStore({ pool: flaky, schema });
    await store.ensureSchema();
    const sid = "s-retry";
    const mem = createSessionLog({ sessionId: sid });
    const entries = [0, 1, 2, 3].map((i) => appendLog(mem, { type: "turn.start", payload: { i }, at: i + 1 }));
    await store.sink({ sessionId: sid, entry: entries[0] });
    await store.sink({ sessionId: sid, entry: entries[1] });
    await assert.rejects(() => store.sink({ sessionId: sid, entry: entries[2] }), /simulated pg outage/);
    // 第 4 条到来：队列里 pending 还有没落盘的第 3 条（seq=2），必须先把 seq=2 补上再写 seq=3。
    await store.sink({ sessionId: sid, entry: entries[3] });
    const loaded = await store.load(sid);
    assert.deepEqual(loaded.map((x) => x.seq), [0, 1, 2, 3], "失败的那条被下一条 sink 补回，seq 不能缺失");
    assert.equal(verify(createSessionLog({ sessionId: sid, entries: loaded })).ok, true);
    assert.deepEqual(loaded, entries);
  });
});

check("supervisor 接线：admit/release 每条事件进 PG；新进程只给 loadLog 也能 wake 重放恢复并续链", async () => {
  await withSchema(async (schema, admin) => {
    const store = createPgSessionLogStore({ pool: admin, schema });
    await store.ensureSchema();
    const k8s = fakeK8s();
    const sup = createSessionSupervisor({ image: IMG, k8s, logSink: store.sink, loadLog: store.load });
    const first = await sup.admit({ sessionId: "s-sup-pg", userId: "u8", harness: "claude-code" });
    await sup.release("s-sup-pg");
    const memEntries = [...sup.sessions.get("s-sup-pg").log.entries];
    await waitFor(async () => (await store.load("s-sup-pg")).length === memEntries.length, { label: "all supervisor events landed in PG" });
    const pgEntries = await store.load("s-sup-pg");
    assert.deepEqual(pgEntries, memEntries, "supervisor 的事件链与 PG 里的链逐字段一致");
    assert.equal(pgEntries[0].type, "session.started");
    assert.equal(pgEntries[0].payload.userId, "u8");

    // 新 supervisor（内存全空）只靠 PG 的 loadLog 做 wake：终态会话不复活、也不建 Pod
    const appliesBefore = k8s.pods.size;
    const freshForTerminal = createSessionSupervisor({ image: IMG, k8s, loadLog: store.load });
    const term = await freshForTerminal.wake("s-sup-pg");
    assert.equal(term.woken, false);
    assert.equal(term.released, true);
    assert.equal(k8s.pods.size, appliesBefore, "终态会话 wake 不建 Pod");

    // 活着的会话：admit -> 新 supervisor wake -> 新 Pod（-a2），续写的事件也落 PG 链上
    const sup2 = createSessionSupervisor({ image: IMG, k8s, logSink: store.sink, loadLog: store.load });
    await sup2.admit({ sessionId: "s-live-pg", userId: "u9", harness: "claude-code" });
    await waitFor(async () => (await store.load("s-live-pg")).length === sup2.sessions.get("s-live-pg").log.entries.length, { label: "live events in PG" });
    const beforeCount = (await store.load("s-live-pg")).length;
    const revived = createSessionSupervisor({ image: IMG, k8s, logSink: store.sink, loadLog: store.load });
    const w = await revived.wake("s-live-pg", { reason: "process-restart" });
    assert.equal(w.woken, true);
    assert.equal(w.replayed, true);
    assert.equal(w.leaseState, "running");
    assert.match(w.pod.name, /-a2$/);
    assert.equal(w.events, beforeCount);
    await waitFor(async () => (await store.load("s-live-pg")).length === revived.sessions.get("s-live-pg").log.entries.length, { label: "wake events landed in PG" });
    const after = await store.wake("s-live-pg");
    assert.ok(after.events > beforeCount, "wake 的 session.woken/sandbox.ready 也要落 PG（链在续）");
    assert.equal(after.replay.turns, 0);
    assert.equal((await store.verifySession("s-live-pg")).ok, true);
    assert.ok(first.pod.name);
  });
});

let pass = 0;
let fail = 0;
let skipped = 0;
for (const [name, fn] of checks) {
  try {
    await fn();
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (e) {
    if (e?.skip) {
      skipped += 1;
      console.log(`  skip ${name} — ${e.message}`);
    } else {
      fail += 1;
      console.error(`  NOT OK  ${name}\n        ${e?.stack ?? e}`);
    }
  }
}
console.log(`\n${pass}/${checks.length} checks passed${skipped ? `, ${skipped} skipped (${NO_PG})` : ""}${fail ? `, ${fail} failed` : ""}`);
process.exit(fail ? 1 : 0);
