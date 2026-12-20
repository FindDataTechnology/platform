// lib/tide-sync-db.test.mjs —— 直连 SQLite 面迁 PG 的同步兼容层单测。
// 只测纯函数（方言改写 / 语句拆分 / 行→"|" 行），真实 PG 连通性由端到端冒烟覆盖。
import test from "node:test";
import assert from "node:assert/strict";
import { pgSql, rowToLine, splitSqlStatements, isPgBackend } from "./tide-sync-db.js";

test("pgSql: char(9) → chr(9)", () => {
  assert.equal(
    pgSql("SELECT task_id || char(9) || kind FROM task_ledger"),
    "SELECT task_id || chr(9) || kind FROM task_ledger",
  );
  // 大小写/空格变体
  assert.equal(pgSql("SELECT CHAR( 9 )"), "SELECT chr(9)");
});

test("pgSql: json_extract → ->>（列引用）/ CAST（根）", () => {
  assert.equal(
    pgSql("SELECT detail FROM task_events WHERE json_extract(detail,'$.to')='failed'"),
    "SELECT detail FROM task_events WHERE (detail ->> 'to')='failed'",
  );
  assert.equal(
    pgSql("SELECT json_extract(e.detail, '$.verdict') FROM task_events e"),
    "SELECT (e.detail ->> 'verdict') FROM task_events e",
  );
  assert.equal(
    pgSql("SELECT * FROM wave_clusters WHERE json_extract(change_ids, '$') LIKE ?"),
    "SELECT * FROM wave_clusters WHERE CAST(change_ids AS TEXT) LIKE ?",
  );
});

test("pgSql: hex(expr) 含嵌套调用与字符串 → upper(encode(convert_to(CAST(expr AS TEXT),'UTF8'),'hex'))", () => {
  assert.equal(
    pgSql("SELECT hex(COALESCE(reasons,'[]')) FROM wave_reviews"),
    "SELECT upper(encode(convert_to(CAST(COALESCE(reasons,'[]') AS TEXT), 'UTF8'), 'hex')) FROM wave_reviews",
  );
  assert.equal(
    pgSql("SELECT hex(e.detail), e.id FROM task_events e"),
    "SELECT upper(encode(convert_to(CAST(e.detail AS TEXT), 'UTF8'), 'hex')), e.id FROM task_events e",
  );
  // 别的标识符里的 hex 子串（如 toHex）不误伤
  assert.equal(pgSql("SELECT toHex(x)"), "SELECT toHex(x)");
});

test("pgSql: 可移植 SQL（CAST）原样保留；无方言写法不动", () => {
  const q = "SELECT task_id || chr(9) || COALESCE(CAST(attempt AS TEXT),'') FROM task_ledger WHERE x = ?";
  assert.equal(pgSql(q), q);
});

test("splitSqlStatements: 尊重单引号、'' 转义与 -- 注释", () => {
  const script = [
    "UPDATE a SET s='x;y' WHERE id=1;",
    "INSERT INTO b (d) VALUES ('it''s;fine');",
    "-- comment; with semicolon",
    "UPDATE c SET z=1;",
  ].join("\n");
  const stmts = splitSqlStatements(script);
  assert.equal(stmts.length, 3);
  assert.match(stmts[0], /SET s='x;y'/);
  assert.match(stmts[1], /'it''s;fine'/);
  assert.match(stmts[2], /-- comment; with semicolon/);
});

test("splitSqlStatements: 空串/仅分号 → 空数组", () => {
  assert.deepEqual(splitSqlStatements("  ;;  "), []);
  assert.deepEqual(splitSqlStatements(""), []);
});

test("rowToLine: 与 sqlite3 CLI 同形（NULL→空、对象→JSON、数字→String）", () => {
  assert.equal(rowToLine({ a: 1, b: null, c: "x" }), "1||x");
  assert.equal(rowToLine({ a: "k", b: { x: 1 } }), 'k|{"x":1}');
  assert.equal(rowToLine({ n: 0 }), "0");
});

test("isPgBackend: 未配置 PG 时 false（SQLite 默认不变）", () => {
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) {
    if (/^(TIDE_PG_|PG_|DAAS_DATABASE_URL|FD_OPEN_DATA_MCP_DATABASE_URL)/.test(k)) delete process.env[k];
  }
  try {
    // node --test 下 NODE_TEST_CONTEXT 会让 pgUrl() 默认强制 sqlite（防测试写生产库）；
    // 这条用例只验证环境变量解析，不连库，显式 opt-in 后再断言 PG 配置被识别。
    assert.equal(isPgBackend(), false);
    process.env.TIDE_ALLOW_PG_IN_TESTS = "1";
    process.env.TIDE_PG_HOST = "127.0.0.1";
    process.env.TIDE_PG_PORT = "5432";
    process.env.TIDE_PG_DATABASE = "tide";
    process.env.TIDE_PG_USER = "chengsishi";
    assert.equal(isPgBackend(), true);
  } finally {
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});