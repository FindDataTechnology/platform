// ── test-db-pg-select.mjs ───────────────────────────────────────────────────
//
// 验收判据 `db-prefers-pg`（openspec: sqlite-to-postgres-migration 1.1）：
//
//   PG URL 设置时 open 走 PgSyncDatabase；未设置时回退 SQLite 且日志具名。
//
// 为什么这条判据要在「选择函数」上判，而不是在 `initDb()` 上判：
// `initDb()` 会真的开一个 3GB 的 app.db 并跑 100+ 条迁移——那既慢又要求
// better-sqlite3 原生模块（CI 的公开快照树上不一定装得上）。而 1.1 要钉的
// 契约只有一条：**谁是判据、判据错了没有**。所以把「选哪种后端」抽成纯函数
// `resolveDbBackend(env)`，测试直接喂 env 对象。
//
// 三态判据（与 chain-electrification 同一口径：判不出不是通过）：
//   · 有 PG URL        → backend="pg"，且 URL 原样带出（不截断、不改写）
//   · 无 PG URL        → backend="sqlite" + 具名理由（不能静默回退）
//   · 空白/无效值      → 按「未设置」处理，理由里点名是哪个变量为空
//
// 负例自证：每个正例都配一条「改了判据就会红」的反例（见文件末尾）。

import assert from "node:assert/strict";
import test from "node:test";

import { resolveDbBackend } from "../db.js";

const PG_URL = "postgresql://fd@db.example:5432/fd_open_data";

// ── 1. 有 PG URL → 走 PG ────────────────────────────────────────────────────

test("PG URL set (DAAS_DATABASE_URL) → backend=pg, url preserved verbatim", () => {
  const r = resolveDbBackend({ DAAS_DATABASE_URL: PG_URL });
  assert.equal(r.backend, "pg");
  assert.equal(r.url, PG_URL, "URL 必须原样带出（不脱敏、不截断）——脱敏在日志侧做");
  assert.equal(r.reason, null, "选了 PG 就没有「回退理由」");
});

test("all three PG env names are honoured (DAAS_ / FD_OPEN_DATA_MCP_ / PG_DATABASE_URL)", () => {
  for (const name of ["DAAS_DATABASE_URL", "FD_OPEN_DATA_MCP_DATABASE_URL", "PG_DATABASE_URL"]) {
    const r = resolveDbBackend({ [name]: PG_URL });
    assert.equal(r.backend, "pg", `${name} 必须被认成 PG 开关`);
    assert.equal(r.url, PG_URL);
  }
});

test("explicit DB_BACKEND=pg without a URL is a配置错误, not a silent SQLite fallback", () => {
  const r = resolveDbBackend({ DB_BACKEND: "pg" });
  assert.equal(r.backend, "error", "声称要用 PG 却没给 URL ⇒ 判不出，不许静默回退");
  assert.match(r.reason, /DB_BACKEND=pg/);
  assert.match(r.reason, /URL/);
});

// ── 2. 无 PG URL → SQLite 且理由具名 ────────────────────────────────────────

test("no PG URL → backend=sqlite with a named reason (never a silent fallback)", () => {
  const r = resolveDbBackend({});
  assert.equal(r.backend, "sqlite");
  assert.equal(r.url, null);
  assert.ok(r.reason, "回退必须带理由，否则「为什么还在用 SQLite」没人答得出来");
  assert.match(r.reason, /SQLite/, "理由必须点名回退目标");
  assert.match(r.reason, /PG_URL|DAAS_DATABASE_URL/, "理由必须点名缺的是哪个变量");
});

test("blank / whitespace PG URL counts as unset, and the reason names the empty var", () => {
  for (const blank of ["", "   ", "\n\t"]) {
    const r = resolveDbBackend({ DAAS_DATABASE_URL: blank });
    assert.equal(r.backend, "sqlite", `空白值 ${JSON.stringify(blank)} 必须当成未设置`);
    assert.match(r.reason, /DAAS_DATABASE_URL/);
  }
});

test("explicit DB_BACKEND=sqlite wins over a present PG URL (deliberate rollback switch)", () => {
  const r = resolveDbBackend({ DB_BACKEND: "sqlite", DAAS_DATABASE_URL: PG_URL });
  assert.equal(r.backend, "sqlite", "回退开关必须能压过 URL——迁移出问题时这是唯一止血阀");
  assert.match(r.reason, /DB_BACKEND=sqlite/);
});

// ── 3. 反例自证：判据被改坏时这几条必须红 ───────────────────────────────────

test("negative arms — these fail the moment the predicate is weakened", () => {
  // ① 把「有 URL 就走 PG」改成永远 SQLite ⇒ 这里红
  assert.notEqual(resolveDbBackend({ DAAS_DATABASE_URL: PG_URL }).backend, "sqlite");
  // ② 把「没 URL」静默当 pg（或当 ok）⇒ 这里红
  assert.notEqual(resolveDbBackend({}).backend, "pg");
  assert.ok(resolveDbBackend({}).reason, "回退理由不能为空串");
  // ③ 把空白值当成有效 URL ⇒ 这里红
  assert.notEqual(resolveDbBackend({ PG_DATABASE_URL: "  " }).backend, "pg");
});
