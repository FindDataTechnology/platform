// Platform PG URL 构造契约（search_path 末位保留 public）。
//
// pg_trgm 等扩展只装在 public（每库一次，无法按 schema 各装一份），其函数/操作类
// （gin_trgm_ops、%、similarity 等）必须在 search_path 内可解析。连接选项必须
// 形如 `-c search_path=<schema>,public`；public 里 0 张业务表，不破坏 role+schema 隔离。

import { test } from "node:test";
import assert from "node:assert/strict";
import { pgUrlWithSchema, resolvePlatformBackend, schemaFor } from "../lib/platform-pg-url.js";

const BASE = "postgresql://platform:pw@127.0.0.1:5432/platform";

test("pgUrlWithSchema 把 public 追加到 search_path 末位", () => {
  const full = pgUrlWithSchema(BASE, "fleets");
  const opts = new URL(full).searchParams.get("options");
  assert.match(opts, /-c search_path=fleets,public/);
  // 业务 schema 在前、public 在后
  const sp = opts.split("search_path=")[1];
  assert.deepEqual(sp.split(","), ["fleets", "public"]);
});

test("pgUrlWithSchema 保留既有 options 并追加 schema 段", () => {
  const withPrev = `${BASE}?options=-c statement_timeout=30000`;
  const full = pgUrlWithSchema(withPrev, "trace");
  const opts = new URL(full).searchParams.get("options");
  assert.match(opts, /-c statement_timeout=30000/);
  assert.match(opts, /-c search_path=trace,public/);
});

test("resolvePlatformBackend 在 PG URL 下返回 pg 与 schema", () => {
  const env = { PLATFORM_PG_URI: BASE };
  const be = resolvePlatformBackend(env, { kind: "main", cellId: "abc123" });
  assert.equal(be.backend, "pg");
  assert.equal(be.schema, "cell_abc123");
  const full = pgUrlWithSchema(be.url, be.schema);
  assert.match(new URL(full).searchParams.get("options"), /-c search_path=cell_abc123,public/);
});

test("schemaFor 按数据域推 cell schema 名", () => {
  assert.equal(schemaFor("main", "abc123"), "cell_abc123");
  assert.equal(schemaFor("trace", "abc123"), "cell_abc123_trace");
  assert.equal(schemaFor("fleets", "abc123"), "cell_abc123_fleets");
  assert.equal(schemaFor("task_flows", "abc123"), "cell_abc123_taskflows");
  assert.equal(schemaFor("main", ""), "main");
});

test("runtime without PG URL fails closed (no SQLite fallback)", () => {
  const be = resolvePlatformBackend({}, { kind: "main" });
  assert.equal(be.backend, "error");
  assert.equal(be.url, null);
  assert.match(be.reason, /PostgreSQL 必需/);
  assert.match(be.reason, /不再回退 SQLite/);
  assert.match(be.reason, /PLATFORM_PG_URI/);
});

test("runtime DB_BACKEND=sqlite is rejected (SQLite removed from runtime)", () => {
  const be = resolvePlatformBackend({ DB_BACKEND: "sqlite" }, { kind: "main" });
  assert.equal(be.backend, "error");
  assert.match(be.reason, /SQLite 后端已从运行时移除/);
});

test("test fixture mode still allows SQLite (explicit flag or node --test)", () => {
  for (const env of [
    { NODE_TEST_CONTEXT: "child-v8" },
    { PLATFORM_ALLOW_SQLITE_TESTS: "1" },
  ]) {
    const be = resolvePlatformBackend(env, { kind: "main" });
    assert.equal(be.backend, "sqlite");
    assert.match(be.reason, /仅测试/);
  }
  const forced = resolvePlatformBackend({ NODE_TEST_CONTEXT: "1", DB_BACKEND: "sqlite" });
  assert.equal(forced.backend, "sqlite");
  assert.match(forced.reason, /测试夹具模式/);
});

test("FACET-only runtime resolves facet DB for Facet db.js main schema", () => {
  const facet = "postgresql://facet:pw@127.0.0.1:5432/facet";
  const be = resolvePlatformBackend({ FACET_PG_URI: facet }, { kind: "main" });
  assert.equal(be.backend, "pg");
  assert.equal(be.url, facet);
  assert.equal(be.schema, "main");
  // facet 进程的其它域存储（blueprints/trace）也走同一 facet 库
  const other = resolvePlatformBackend({ FACET_PG_URI: facet }, { kind: "trace" });
  assert.equal(other.backend, "pg");
  assert.equal(other.url, facet);
  assert.equal(other.schema, "trace");
});
