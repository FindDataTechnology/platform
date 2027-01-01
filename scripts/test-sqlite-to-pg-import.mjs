// test-timeout: 170000
// ── test-sqlite-to-pg-import.mjs ────────────────────────────────────────────
//
// 验收判据 `import-parity`（openspec: sqlite-to-postgres-migration 1.4）：
//   `node --test scripts/test-sqlite-to-pg-import.mjs`
//   临时 SQLite → PG 导入后行数与抽样字段一致。
//
// 判据分两层：
//   · 静态臂（恒跑，不依赖外部服务）：
//       - JSON_COLUMNS 与 scripts/tide-pg-migrate.sql 的全部 JSONB 列逐一对齐；
//       - toJsonbValue / rowValues：JSON 对象与数组的 JSON 语法、JSONB 空串落自然空值、
//         坏 JSON 包成字符串标量不丢行、BIGINT 列的 REAL 毫秒时间戳取整、
//         TEXT 列空串原样保留（非文本可空列才折 NULL）；
//       - filterOrphans：外键孤儿具名跳过、NULL/空串外键放行；
//       - resolveSqlite3：PATH 缺 /usr/bin 时仍能定位 sqlite3（实测沙箱 PATH 无 /usr/bin）。
//   · 活臂（本机有 postgres 二进制的 initdb/pg_ctl/psql 时跑，否则显式 skip）：
//       - 在临时目录 initdb 一座一次性 PG 集群（随机端口 127.0.0.1），不连任何生产库；
//       - 跑 scripts/tide-pg-migrate.sql 建 26 张 public 表；
//       - 造一个临时 SQLite 源库：覆盖全部 26 张表、120 行 task_events（含 JSONB
//         对象/数组/空串/坏 JSON、REAL 时间戳、130 字符 session_id、空串 TEXT）；
//       - 走真实 CLI 先 --dry-run 再 --truncate 导入；
//       - 对拍：每表行数一致 + 每表抽 ≤100 行逐字段一致（JSONB 按结构比对、
//         BIGINT 按取整后数值比对、TEXT 空串保留）；
//       - 幂等重跑（--truncate）行数不翻倍；
//       - 导入后不带 id 的新写入不撞主键（BIGSERIAL 序列已修复）；
//       - 源表最大 id=0 时导入不撞 PG 序列 MINVALUE，下一次 nextval 从 2 起；
//       - --verify 剔除孤儿时把日志点名的明细文件真的写出来；
//       - schema 预检：SQLite 多一列（真库 task_ledger.offered_at 形态）→ 阻断并点名，
//         **连 --truncate 都不执行**（PG 行数一行不变）；缺表同理（静态臂钉结构）；
//       - 选择性/全量 --truncate 的 CASCADE 预检：先在同事务里直接 TRUNCATE task_ledger
//         CASCADE 证危害真实（task_events/task_claims 归零后 ROLLBACK）；CLI
//         `--tables task_ledger --truncate` 必须阻断并点名，一行不动；子表一并列进
//         --tables 才放行且行数一致；全量 --truncate 遇 SQLite 缺 FK 子表的老库同样阻断
//         （不得 CASCADE 清空 PG 里清单外子表）；
//       - --tables 里 SQLite 源不存在的表 → missing_source_table 具名阻断（不误诊成
//         pg_not_null_without_default）；FK_DEPS 与迁移 SQL 外键逐一对齐（静态臂）；
//       - 全量导入单事务：前序表已灌、后续表撞 PG 数据层错误（varchar 超长）→
//         ROLLBACK 回到导入前（含 --truncate 的清表与前序表写入都不留痕）。
//
// 负例自证：静态臂对每个正例都钉住反例形态（数组不能落成 PG 数组语法、坏 JSON 不能丢行）。

import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import Database from "better-sqlite3";

import {
  FK_DEPS,
  INT_PG_TYPES,
  JSON_COLUMNS,
  TEXT_PG_TYPES,
  actualPgValue,
  cascadeTargets,
  compareTable,
  expectedPgValue,
  externalParentDeps,
  filterOrphans,
  formatCascadeHazard,
  formatMismatch,
  formatPreflightProblem,
  isTextType,
  jsonEmptyFor,
  parseTableList,
  preflightSchema,
  resolveSqlite3,
  rowValues,
  serialSetvalValue,
  toJsonbValue,
  truncateCascadeHazards,
} from "./sqlite-to-pg-import.mjs";

const require = createRequire(import.meta.url);
const { Client } = require("pg");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IMPORT_SCRIPT = path.join(ROOT, "scripts/sqlite-to-pg-import.mjs");
const MIGRATE_SQL_PATH = path.join(ROOT, "scripts/tide-pg-migrate.sql");
const MIGRATE_SQL = readFileSync(MIGRATE_SQL_PATH, "utf8");

// ── 迁移 SQL 解析 ───────────────────────────────────────────────────────────

/** 解析 `CREATE TABLE IF NOT EXISTS [schema.]name (...)` → Map<table, body>（只取 public / 无 schema 前缀的表）。 */
function parseTables(sql) {
  const out = new Map();
  const re = /CREATE TABLE IF NOT EXISTS\s+(?:"?([A-Za-z_]\w*)"?\.)?("?[A-Za-z_]\w*"?)\s*\(([\s\S]*?)\n\);/g;
  for (const m of sql.matchAll(re)) {
    const schema = m[1] || "public";
    if (schema !== "public") continue; // 1.3 扩的其余 6 库是别的 schema，由各自导入面负责
    const table = m[2].replaceAll('"', "");
    out.set(table, m[3]);
  }
  return out;
}

const TABLES = parseTables(MIGRATE_SQL);

/** 迁移 SQL 里声明的 JSONB 列：table → [col]。 */
function sqlJsonbColumns() {
  const out = {};
  for (const [table, body] of TABLES) {
    const cols = [...body.matchAll(/^\s*"?([A-Za-z_]\w*)"?\s+JSONB\b/gm)].map((m) => m[1]);
    if (cols.length) out[table] = cols;
  }
  return out;
}

/** 迁移 SQL 里声明的外键：child → [[col, parent, parentCol], …]。 */
function sqlForeignKeys() {
  const out = {};
  for (const [table, body] of TABLES) {
    const refs = [...body.matchAll(/^\s*"?([A-Za-z_]\w*)"?\s+[^,\n]*?\bREFERENCES\s+"?([A-Za-z_]\w*)"?\s*\(\s*"?([A-Za-z_]\w*)"?\s*\)/gm)]
      .map((m) => [m[1], m[2], m[3]]);
    if (refs.length) out[table] = refs;
  }
  return out;
}

function normalizeColumnMap(map) {
  const out = {};
  for (const k of Object.keys(map).sort()) out[k] = [...map[k]].sort();
  return out;
}

// 每张表的对拍主键（唯一且非空）。键集必须与迁移 SQL 的表集逐一相等——
// 夹具少一张表就会让「导入后逐表行数一致」漏掉一整张。
const PK_COLS = {
  changes: ["change_id"],
  flotilla_sessions: ["tenant_id", "cell_id", "task_address"],
  pool_drained_changes: ["change_id"],
  pool_paused_changes: ["change_id"],
  pool_pinned_tasks: ["task_id"],
  pool_promoted_tasks: ["task_id"],
  pool_task_priority: ["task_id"],
  pull_claim: ["plan_key"],
  pull_plan: ["plan_key"],
  role_sessions: ["session_id"],
  session_budget: ["session_id"],
  session_budget_refusals: ["id"],
  share_events: ["event_id"],
  share_packages: ["id"],
  share_page_marks: ["page_id"],
  share_receipts: ["receipt_id"],
  task_claims: ["id"],
  task_events: ["id"],
  task_ledger: ["task_id"],
  task_queue: ["id"],
  tide_metric_snapshots: ["bucket"],
  wave_claims: ["id"],
  wave_clusters: ["id"],
  wave_escalations: ["id"],
  wave_events: ["id"],
  wave_ledger: ["wave_id"],
  wave_reviews: ["id"],
  direction_residue_events: ["id"],
  tide_alert_acks: ["alert_id"],
  tide_alert_notifications: ["alert_id"],
};

// ── 静态臂 ──────────────────────────────────────────────────────────────────

test("静态：JSON_COLUMNS 与 tide-pg-migrate.sql 的全部 JSONB 列逐一对齐", () => {
  const sqlJson = sqlJsonbColumns();
  assert.deepEqual(normalizeColumnMap(JSON_COLUMNS), normalizeColumnMap(sqlJson));
  const jsonbTables = Object.keys(sqlJson).length;
  const jsonbCols = Object.values(sqlJson).reduce((n, cols) => n + cols.length, 0);
  assert.ok(jsonbTables >= 11, `JSONB 表数异常少：${jsonbTables}`);
  assert.ok(jsonbCols >= 18, `JSONB 列数异常少：${jsonbCols}`);
  // tide-change-db-first / pull-plan 后加的表也在列（漏登记 = 空串 JSON 落 NULL 撞 NOT NULL，
  // 或坏 JSON 文本裸送 PG 报 22P02）。
  assert.deepEqual([...(JSON_COLUMNS.changes ?? [])].sort(), ["acceptance", "files_union"]);
  assert.deepEqual(JSON_COLUMNS.pull_plan, ["payload"]);

  // 对拍的夹具主键表集 == 迁移 SQL 表集（一张不漏）。
  assert.deepEqual(Object.keys(PK_COLS).sort(), [...TABLES.keys()].sort());
  assert.equal(TABLES.size, 30, `迁移 SQL public 表数应为 30，实际 ${TABLES.size}`);
});

test("静态：toJsonbValue — 合法 JSON 解析 / 空串返回 null / 坏 JSON 原样保留", () => {
  assert.deepEqual(toJsonbValue('{"a":1,"b":[1,2]}'), { a: 1, b: [1, 2] });
  assert.deepEqual(toJsonbValue('["chg-a","chg-b"]'), ["chg-a", "chg-b"]);
  assert.equal(toJsonbValue("true"), true);
  assert.equal(toJsonbValue("3"), 3);
  assert.equal(toJsonbValue(""), null);
  assert.equal(toJsonbValue("   "), null);
  assert.equal(toJsonbValue(null), null);
  assert.equal(toJsonbValue(undefined), null);
  // 坏 JSON 原样返回字符串（不丢数据）；空串/空白才按 null 处理。
  assert.equal(toJsonbValue("{bad json"), "{bad json");
});

test("静态：rowValues — JSONB 走 JSON 语法 / 空串自然空值 / 时间戳取整 / TEXT 空串保留", () => {
  const pgTypes = new Map([
    ["wave_ledger.change_ids", "jsonb"],
    ["wave_ledger.fleet_id", "character varying"],
    ["task_ledger.card", "jsonb"],
    ["task_ledger.acceptance", "jsonb"],
    ["task_ledger.evidence_ref", "jsonb"],
    ["task_ledger.updated_at", "bigint"],
    ["task_ledger.task_id", "text"],
    ["task_ledger.waiting_reason", "text"],
    ["task_events.detail", "jsonb"],
    ["changes.files_union", "jsonb"],
    ["pull_plan.payload", "jsonb"],
    ["pull_plan.at", "bigint"],
  ]);
  const pgNullable = new Map([
    ["wave_ledger.fleet_id", true],
    ["task_ledger.task_id", false],
    ["task_ledger.updated_at", true],
    ["task_ledger.waiting_reason", true],
    ["pull_plan.at", false],
  ]);
  assert.equal(INT_PG_TYPES.has("bigint") && INT_PG_TYPES.has("integer") && INT_PG_TYPES.has("smallint"), true);
  assert.equal(isTextType("text") && isTextType("character varying") && isTextType("character"), true);
  assert.equal(isTextType("bigint") || isTextType(null), false);
  assert.equal(TEXT_PG_TYPES.has("text"), true);

  // JSONB 对象 → JSON 文本
  assert.deepEqual(
    rowValues("task_ledger", ["card"], { card: '{"title":"任务一","n":1}' }, pgTypes, pgNullable),
    ['{"title":"任务一","n":1}'],
  );
  // JSONB 数组 → JSON 语法 ["a","b"]，不是 node-postgres 的 PG 数组语法 {a,b}
  const arrVal = rowValues("wave_ledger", ["change_ids"], { change_ids: '["chg-a","chg-b"]' }, pgTypes, pgNullable);
  assert.deepEqual(arrVal, ['["chg-a","chg-b"]']);
  assert.notEqual(arrVal[0][0], "{", "绝不能落成 PG 数组字面量 {…}");

  // JSONB 空串 / NULL → 列的自然空值（card → {}；acceptance/change_ids/files_union → []）
  assert.deepEqual(rowValues("task_ledger", ["card"], { card: "" }, pgTypes, pgNullable), ["{}"]);
  assert.deepEqual(rowValues("task_ledger", ["acceptance"], { acceptance: "" }, null, null), ["[]"]);
  assert.deepEqual(rowValues("wave_ledger", ["change_ids"], { change_ids: null }, pgTypes, pgNullable), ["[]"]);
  assert.deepEqual(rowValues("changes", ["files_union"], { files_union: "" }, pgTypes, pgNullable), ["[]"]);
  assert.deepEqual(rowValues("pull_plan", ["payload"], { payload: "" }, pgTypes, pgNullable), ["{}"]);
  assert.equal(jsonEmptyFor("unknown", "table", "col"), "{}");

  // JSONB 坏值 → 包成 JSON 字符串标量（不丢行；PG 侧 jsonb_typeof = string）
  assert.deepEqual(
    rowValues("task_events", ["detail"], { detail: "{not-json" }, pgTypes, pgNullable),
    [JSON.stringify("{not-json")],
  );
  // JSONB 字面量 null 是合法 JSON 标量 → 落 JSONB null，不能被当成「空」折成 {}
  assert.deepEqual(
    rowValues("task_events", ["detail"], { detail: "null" }, pgTypes, pgNullable),
    ["null"],
  );
  assert.notEqual(
    rowValues("task_events", ["detail"], { detail: "null" }, pgTypes, pgNullable)[0],
    "{}",
    "显式 JSON null 不能静默改写成自然空值",
  );

  // REAL 毫秒时间戳（SQLite 动态类型）进 BIGINT 列 → 取整
  assert.deepEqual(
    rowValues("task_ledger", ["updated_at"], { updated_at: 1797455235143.6318 }, pgTypes, pgNullable),
    ["1797455235144"],
  );
  // 非数值整数列原样交给 PG 报错（不悄悄改坏数据）
  assert.deepEqual(
    rowValues("task_ledger", ["updated_at"], { updated_at: "not-a-number" }, pgTypes, pgNullable),
    ["not-a-number"],
  );

  // TEXT 空串是合法值 → 原样保留（逐字段对拍的前提）；非文本可空列空串才折 NULL
  assert.deepEqual(rowValues("wave_ledger", ["fleet_id"], { fleet_id: "" }, pgTypes, pgNullable), [""]);
  assert.deepEqual(rowValues("task_ledger", ["task_id"], { task_id: "" }, pgTypes, pgNullable), [""]);
  assert.deepEqual(rowValues("task_ledger", ["waiting_reason"], { waiting_reason: "" }, pgTypes, pgNullable), [""]);
  assert.deepEqual(rowValues("task_ledger", ["updated_at"], { updated_at: "" }, pgTypes, pgNullable), [null]);
  // NOT NULL 非文本列空串保留原样，交给 PG 报错（不转成违反 NOT NULL 的 NULL）
  assert.deepEqual(rowValues("pull_plan", ["at"], { at: "" }, pgTypes, pgNullable), [""]);
  // pgTypes 缺省（老调用形态）保持旧口径：空串 → NULL
  assert.deepEqual(rowValues("unknown", ["col"], { col: "" }, null, null), [null]);

  // 普通文本/数值原样
  assert.deepEqual(rowValues("task_ledger", ["task_id"], { task_id: "t1" }, pgTypes, pgNullable), ["t1"]);
  assert.deepEqual(rowValues("wave_ledger", ["capacity"], { capacity: 4 }, null, null), [4]);
});

test("静态：filterOrphans — 孤儿行具名跳过 / NULL 与空串外键放行 / 无依赖表原样返回", () => {
  // FK_DEPS 与迁移 SQL 的外键一致（至少覆盖 task_* / wave_* 子表）。
  assert.deepEqual(FK_DEPS.task_events, [["task_id", "task_ledger", "task_id"]]);
  assert.deepEqual(FK_DEPS.task_ledger, [["wave_id", "wave_ledger", "wave_id"]]);
  assert.deepEqual(FK_DEPS.wave_reviews, [["wave_id", "wave_ledger", "wave_id"]]);

  const cols = ["id", "task_id", "kind", "detail", "at"];
  const rows = [
    { id: 1, task_id: "t1" },
    { id: 2, task_id: "missing" },
    { id: 3, task_id: null },
    { id: 4, task_id: "" },
  ];
  const parentKeys = new Map([["task_ledger.task_id", new Set(["t1"])]]);
  const { kept, orphans } = filterOrphans("task_events", cols, rows, parentKeys);
  assert.deepEqual(kept.map((r) => r.id), [1, 3, 4], "NULL/空串外键合法放行，孤儿被筛掉");
  assert.deepEqual(orphans, [{ key: "missing", column: "task_id", parent: "task_ledger.task_id" }]);

  // 父表不在键表里（null）：不做判断，静默放行（交给 PG 自己报，别误杀）
  const unknownParent = filterOrphans("task_events", cols, rows, new Map());
  assert.equal(unknownParent.kept.length, rows.length);
  assert.equal(unknownParent.orphans.length, 0);

  // 无外键依赖的表：原样返回同一数组引用，零开销
  const plain = filterOrphans("session_budget", ["session_id"], [{ session_id: "s1" }], new Map());
  assert.equal(plain.orphans.length, 0);
  assert.equal(plain.kept.length, 1);
});

test("静态：FK_DEPS 与 tide-pg-migrate.sql 的全部外键逐一对齐（孤儿过滤 / CASCADE 预检同源）", () => {
  const sqlFks = sqlForeignKeys();
  assert.deepEqual(FK_DEPS, sqlFks);
  const fkTables = Object.keys(sqlFks).length;
  const fkEdges = Object.values(sqlFks).reduce((n, refs) => n + refs.length, 0);
  assert.equal(fkTables, 7, `迁移 SQL 外键子表数应为 7，实际 ${fkTables}`);
  assert.equal(fkEdges, 7, `迁移 SQL 外键边数应为 7，实际 ${fkEdges}`);
  // 漂移保护：若迁移 SQL 新加一条 FK 而 FK_DEPS 没跟，孤儿过滤会放过会撞 23503 的行、
  // truncateCascadeHazards 会漏掉被 CASCADE 清空的新子表（静默丢数据）——本断言先红。
});

test("静态：externalParentDeps — 清单外父表需从 PG 预读父键（--tables 只导子表）", () => {
  // 只导子表：父表不在清单里 → 必须预读 PG 侧父键
  assert.deepEqual(externalParentDeps("task_events", new Set(["task_events"])), [
    ["task_id", "task_ledger", "task_id"],
  ]);
  assert.deepEqual(externalParentDeps("task_ledger", ["task_ledger"]), [
    ["wave_id", "wave_ledger", "wave_id"],
  ]);
  // 父表一起导（全量）→ 由骨架/导入顺序负责预读，不需要额外查询
  assert.deepEqual(externalParentDeps("task_events", new Set(["task_ledger", "task_events"])), []);
  // 无外键依赖的表永远为空
  assert.deepEqual(externalParentDeps("session_budget", ["session_budget"]), []);
});

test("静态：cascadeTargets / truncateCascadeHazards — 选择性 --truncate 不得静默 CASCADE 清空清单外子表", () => {
  // 传递闭包：wave_ledger → 7 张子表；task_ledger → task_claims + task_events
  assert.deepEqual([...cascadeTargets("wave_ledger")].sort(), [
    "task_claims",
    "task_events",
    "task_ledger",
    "wave_claims",
    "wave_clusters",
    "wave_escalations",
    "wave_reviews",
  ]);
  assert.deepEqual([...cascadeTargets("task_ledger")].sort(), ["task_claims", "task_events"]);
  // 叶子表与无外键表：不会被 CASCADE 牵连
  assert.deepEqual([...cascadeTargets("task_events")], []);
  assert.deepEqual([...cascadeTargets("session_budget")], []);

  // 负例（先证判据点）：--tables task_ledger --truncate 会清空清单外的 task_claims / task_events
  const hazard = truncateCascadeHazards(["task_ledger"]);
  assert.deepEqual(hazard, [{ table: "task_ledger", cascades: ["task_claims", "task_events"] }]);
  assert.match(
    formatCascadeHazard(hazard[0]),
    /^--truncate task_ledger 会顺着外键 CASCADE 清空清单外的表: task_claims, task_events$/,
  );
  // 只导 wave_ledger：七张子表全在清单外
  assert.equal(truncateCascadeHazards(["wave_ledger"])[0].cascades.length, 7);

  // 正例：受影响子表一并列进 --tables → 无风险；叶子表 / 全量 23 表 → 无风险
  assert.deepEqual(truncateCascadeHazards(["task_ledger", "task_claims", "task_events"]), []);
  assert.deepEqual(truncateCascadeHazards(["task_events"]), []);
  assert.deepEqual(truncateCascadeHazards(Object.keys(PK_COLS)), []);
});

test("静态：compareTable / expectedPgValue — 对拍判据会红（行数/缺行/字段）且与 importer 同源", () => {
  const columnInfo = {
    types: new Map([
      ["task_ledger.task_id", "text"],
      ["task_ledger.status", "text"],
      ["task_ledger.updated_at", "bigint"],
      ["task_ledger.card", "jsonb"],
      ["task_ledger.waiting_reason", "text"],
      ["task_ledger.needs", "jsonb"],
      ["task_events.detail", "jsonb"],
    ]),
    nullable: new Map([
      ["task_ledger.task_id", false],
      ["task_ledger.status", false],
      ["task_ledger.updated_at", true],
      ["task_ledger.card", false],
      ["task_ledger.waiting_reason", true],
      ["task_ledger.needs", false],
      ["task_events.detail", false],
    ]),
  };
  const cols = ["task_id", "status", "updated_at", "card", "waiting_reason", "needs"];
  const src = [
    { task_id: "t1", status: "ready", updated_at: 1797455235143.6318, card: '{"title":"a","n":1}', waiting_reason: "", needs: "" },
    { task_id: "t2", status: "queued", updated_at: null, card: "{bad", waiting_reason: null, needs: '["1.1"]' },
  ];
  const dst = [
    { task_id: "t1", status: "ready", updated_at: "1797455235144", card: { n: 1, title: "a" }, waiting_reason: "", needs: [] },
    { task_id: "t2", status: "queued", updated_at: null, card: "{bad", waiting_reason: null, needs: ["1.1"] },
  ];

  // 正例：JSONB 结构比对（对象键序无关）、REAL 时间戳取整、空串 JSONB 落自然空值、TEXT 空串保留、坏 JSON 字符串标量
  const ok = compareTable("task_ledger", cols, src, dst, ["task_id"], columnInfo);
  assert.equal(ok.mismatches.length, 0, JSON.stringify(ok.mismatches));
  assert.equal(ok.compared, 2);
  assert.equal(ok.expectedRows, 2);
  assert.equal(ok.actualRows, 2);

  // 负例：改一个 PG 字段 → 必须判红并点名 table.column @ 主键（判据得能在真实形状上触发）
  const tampered = dst.map((r) => ({ ...r }));
  tampered[0].status = "tampered";
  const bad = compareTable("task_ledger", cols, src, tampered, ["task_id"], columnInfo);
  assert.equal(bad.mismatches.length, 1);
  assert.equal(bad.mismatches[0].kind, "field");
  assert.equal(bad.mismatches[0].column, "status");
  assert.equal(bad.mismatches[0].key, '["t1"]');
  assert.match(formatMismatch("task_ledger", bad.mismatches[0]), /task_ledger\.status @ \["t1"\]/);

  // 负例：PG 少一行 → 行数差 + 缺行（两者都要报，不能只看抽样）
  const short = compareTable("task_ledger", cols, src, dst.slice(0, 1), ["task_id"], columnInfo);
  assert.ok(short.mismatches.some((m) => m.kind === "row_count" && m.expected === 2 && m.actual === 1));
  assert.ok(short.mismatches.some((m) => m.kind === "missing_row" && m.key === '["t2"]'));

  // 负例：PG 多一行 → 行数差
  const extra = compareTable("task_ledger", cols, src, [...dst, { ...dst[1], task_id: "t3" }], ["task_id"], columnInfo);
  assert.ok(extra.mismatches.some((m) => m.kind === "row_count" && m.expected === 2 && m.actual === 3));

  // 负例：PG 侧读不到主键（pkCols 为空 / 表漏建 PK）且有源行 → 必须判红 missing_pk，
  // 不能 compared=0、mismatches=[] 假绿（那样 --verify 会宣称 0 mismatch 通过却一行都没比）
  const noPk = compareTable("task_ledger", cols, src, dst, null, columnInfo);
  assert.equal(noPk.compared, 0);
  const pkMiss = noPk.mismatches.find((m) => m.kind === "missing_pk");
  assert.ok(pkMiss, `无主键时须报 missing_pk：${JSON.stringify(noPk.mismatches)}`);
  assert.match(formatMismatch("task_ledger", pkMiss), /^task_ledger: PG 无主键/);
  // 反证：空表（无源行）无主键不误报——没有可比对的行就没错可报
  const emptyNoPk = compareTable("task_ledger", cols, [], [], null, columnInfo);
  assert.equal(emptyNoPk.mismatches.length, 0);
  assert.equal(emptyNoPk.compared, 0);

  // 抽样上限：120 行只对拍 100 行（proposal「抽 100 行」）
  const many = Array.from({ length: 120 }, (_, i) => ({
    task_id: `k${String(i).padStart(3, "0")}`, status: "s", updated_at: 1, card: "{}", waiting_reason: null, needs: "[]",
  }));
  const manyDst = many.map((r) => ({ ...r, updated_at: "1", card: {}, needs: [] }));
  const capped = compareTable("task_ledger", cols, many, manyDst, ["task_id"], columnInfo);
  assert.equal(capped.compared, 100);
  assert.equal(capped.mismatches.length, 0);

  // expectedPgValue 与 rowValues 同源：坏 JSON 字符串标量 / 空 JSONB 自然空值 / BIGINT 取整 / TEXT 空串 / 非文本空串折 NULL
  assert.equal(expectedPgValue("task_events", "detail", "{bad", "jsonb", false), "{bad");
  assert.deepEqual(expectedPgValue("task_events", "detail", "", "jsonb", false), {});
  assert.deepEqual(expectedPgValue("task_events", "detail", "null", "jsonb", false), null);
  assert.equal(expectedPgValue("task_ledger", "updated_at", 1797455235143.6318, "bigint", true), 1797455235144);
  assert.equal(expectedPgValue("task_ledger", "waiting_reason", "", "text", true), "");
  assert.equal(expectedPgValue("task_ledger", "updated_at", "", "bigint", true), null);
  assert.equal(actualPgValue("1797455235144", "bigint"), 1797455235144);
  assert.equal(actualPgValue(null, "bigint"), null);
});

test("静态：serialSetvalValue — id=0/负数/空表至少落 1，正常 max 原样保留", () => {
  // 负例（先证判据点）：SQLite INTEGER PRIMARY KEY 允许 id=0，直接 setval(seq,0,true)
  // 会撞 PG 序列 MINVALUE=1 报 out of bounds；归一后必须 >= 1。
  assert.equal(serialSetvalValue(0), 1);
  assert.equal(serialSetvalValue(-7), 1);
  assert.equal(serialSetvalValue(null), 1);
  assert.equal(serialSetvalValue(undefined), 1);
  assert.equal(serialSetvalValue(""), 1);
  assert.equal(serialSetvalValue("not-a-number"), 1);
  // 正例：正常 max 原样保留（pg 驱动的 bigint 是字符串）
  assert.equal(serialSetvalValue("1120"), 1120);
  assert.equal(serialSetvalValue(21), 21);
  assert.equal(serialSetvalValue(21.9), 21);
});

test("静态：resolveSqlite3 — PATH 缺 /usr/bin 时仍能定位 sqlite3（SQLITE3_BIN / PATH / 标准路径）", () => {
  assert.equal(
    resolveSqlite3({ env: { SQLITE3_BIN: "/custom/sqlite3", PATH: "/usr/bin" }, exists: () => true }),
    "/custom/sqlite3",
  );
  assert.equal(
    resolveSqlite3({ env: { PATH: "/opt/x:/opt/y" }, exists: (p) => p === "/opt/y/sqlite3" }),
    "/opt/y/sqlite3",
  );
  // 沙箱/桌面进程 PATH 只有 runtime shim（没有 /usr/bin）→ 回落标准绝对路径
  assert.equal(
    resolveSqlite3({ env: { PATH: "/runtime/shims" }, exists: (p) => p === "/usr/bin/sqlite3" }),
    "/usr/bin/sqlite3",
  );
  // 哪都没有 → 返回裸命令名，让 execFileSync 抛清晰的 ENOENT（不静默用错路径）
  assert.equal(resolveSqlite3({ env: { PATH: "" }, exists: () => false }), "sqlite3");
});

test("静态：preflightSchema — 缺表/SQLite 多列/PG NOT NULL 无默认缺源阻断，可空或有默认仅告警", () => {
  const pgTaskEvents = new Map([
    ["id", { nullable: false, hasDefault: true }],
    ["task_id", { nullable: false, hasDefault: false }],
    ["kind", { nullable: false, hasDefault: false }],
    ["detail", { nullable: false, hasDefault: true }],
    ["at", { nullable: false, hasDefault: false }],
    ["extra_optional", { nullable: true, hasDefault: false }],
    ["extra_defaulted", { nullable: false, hasDefault: true }],
  ]);
  const pg = new Map([
    ["task_events", pgTaskEvents],
    ["only_in_pg", new Map([["x", { nullable: true, hasDefault: false }]])],
  ]);
  const sqlite = new Map([
    ["task_events", ["id", "task_id", "kind", "detail", "at"]],
    ["tide_session_closings", ["task_id", "settled_at", "kind"]],
  ]);

  // 正例（匹配表）：ok，PG 侧多出的可空/有默认列只告警不阻断（PG 自行填值）
  const ok = preflightSchema(["task_events"], sqlite, pg);
  assert.equal(ok.ok, true, JSON.stringify(ok.problems));
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(
    ok.warnings.map((w) => `${w.kind}:${w.table}.${w.column}`),
    ["pg_only_column:task_events.extra_optional", "pg_only_column:task_events.extra_defaulted"],
  );

  // 负例 1：SQLite 有表、PG 没有（真实库 tide_session_closings / tide_retro_snapshots /
  //         tide_eval_v2_snapshots 即此形态）→ 阻断并点名表（不逐列刷屏）
  const missingTable = preflightSchema(["task_events", "tide_session_closings"], sqlite, pg);
  assert.equal(missingTable.ok, false);
  assert.deepEqual(
    missingTable.problems.map((p) => `${p.kind}:${p.table}`),
    ["missing_table:tide_session_closings"],
  );

  // 负例 2：SQLite 多一列（真实库 task_ledger.offered_at 即此形态）→ 阻断并点名
  //         table.column（不许在导入器里静默丢列）
  const driftedSqlite = new Map([["task_events", ["id", "task_id", "kind", "detail", "at", "offered_at"]]]);
  const drifted = preflightSchema(["task_events"], driftedSqlite, pg);
  assert.equal(drifted.ok, false);
  const colProb = drifted.problems.find((p) => p.kind === "sqlite_only_column");
  assert.ok(colProb, JSON.stringify(drifted.problems));
  assert.equal(colProb.table, "task_events");
  assert.equal(colProb.column, "offered_at");
  assert.match(formatPreflightProblem(colProb), /^task_events\.offered_at: sqlite_only_column — /);

  // 负例 3：PG 新加 NOT NULL 无默认列、SQLite 源没有 → 阻断（否则 INSERT 撞 23502）
  const pgExtra = new Map([
    ["task_events", new Map([...pgTaskEvents, ["must_fill", { nullable: false, hasDefault: false }]])],
  ]);
  const notNull = preflightSchema(["task_events"], new Map([["task_events", ["id", "task_id", "kind", "detail", "at"]]]), pgExtra);
  assert.equal(notNull.ok, false);
  assert.deepEqual(
    notNull.problems.map((p) => `${p.kind}:${p.table}.${p.column}`),
    ["pg_not_null_without_default:task_events.must_fill"],
  );
  assert.match(formatPreflightProblem(notNull.problems[0]), /^task_events\.must_fill: pg_not_null_without_default — /);

  // 负例 4：--tables 里 SQLite 源不存在的表（拼错或源库没这张表）→ 单独判
  //         missing_source_table，不刷成串的 pg_not_null_without_default（旧行为误诊）
  const ghostFromPg = preflightSchema(["ghost_table"], new Map([["ghost_table", []]]), new Map([
    ["ghost_table", new Map([["id", { nullable: false, hasDefault: true }], ["name", { nullable: false, hasDefault: false }]])],
  ]));
  assert.equal(ghostFromPg.ok, false);
  assert.deepEqual(
    ghostFromPg.problems.map((p) => `${p.kind}:${p.table}`),
    ["missing_source_table:ghost_table"],
    JSON.stringify(ghostFromPg.problems),
  );
  assert.match(formatPreflightProblem(ghostFromPg.problems[0]), /^ghost_table: missing_source_table — /);
  // 键缺失（Map 里根本没有这张表）同判 missing_source_table
  const ghostMissingKey = preflightSchema(["ghost_table"], new Map(), pg);
  assert.deepEqual(ghostMissingKey.problems.map((p) => p.kind), ["missing_source_table"]);

  // 正例：全量 26 表夹具与迁移 SQL 的列集一致时零阻断、零告警（--tables 过滤出的空清单也 ok）
  assert.deepEqual(preflightSchema([], sqlite, pg), { ok: true, problems: [], warnings: [] });
});

test("静态：parseTableList — --tables 去空/去重/保序（重复表名不得被 TRUNCATE+灌两遍）", () => {
  assert.deepEqual(parseTableList("task_events, task_ledger ,task_events,, wave_ledger "), [
    "task_events", "task_ledger", "wave_ledger",
  ]);
  assert.deepEqual(parseTableList(""), []);
  assert.deepEqual(parseTableList(null), []);
  assert.deepEqual(parseTableList(" , , "), []);
});

test("CLI：--dry-run 只数 SQLite 行数，不连 PG（缺 --pg 或 PG 不可达都成功）", (t) => {
  const sqliteBin = resolveSqlite3();
  const probe = spawnSync(sqliteBin, ["-version"], { encoding: "utf8" });
  if (probe.status !== 0) {
    t.skip(`sqlite3 CLI 不可用（${sqliteBin}）: ${(probe.stderr || probe.error?.message || "").slice(0, 200)}`);
    return;
  }
  const tmp = mkdtempSync(path.join(os.tmpdir(), "sq2pg-dry-"));
  try {
    const file = path.join(tmp, "dry.db");
    const db = new Database(file);
    db.exec(`
      CREATE TABLE changes (change_id TEXT PRIMARY KEY, phase TEXT NOT NULL, files_union TEXT NOT NULL);
      CREATE TABLE task_ledger (task_id TEXT PRIMARY KEY, wave_id TEXT NOT NULL);
    `);
    db.prepare("INSERT INTO changes VALUES (?,?,?)").run("c1", "draft", "[]");
    db.prepare("INSERT INTO changes VALUES (?,?,?)").run("c2", "draft", "[]");
    db.prepare("INSERT INTO task_ledger VALUES (?,?)").run("t1", "w1");
    db.close();

    // 负例对照：没有 --pg 的 --dry-run 过去被参数闸门拦成 rc=2；它只读 SQLite，不该要求 PG。
    const noPg = spawnSync(process.execPath, [IMPORT_SCRIPT, "--sqlite", file, "--dry-run"], {
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(noPg.status, 0, `缺 --pg 的 dry-run 应成功: ${noPg.stderr || noPg.stdout}`);
    assert.match(noPg.stdout, /^\[dry-run\] changes: 2 row\(s\)$/m);
    assert.match(noPg.stdout, /^\[dry-run\] task_ledger: 1 row\(s\)$/m);

    // PG 地址不可达也必须成功（dry-run 不建立连接；连了会几秒后 ECONNREFUSED）。
    const badPg = spawnSync(
      process.execPath,
      [IMPORT_SCRIPT, "--sqlite", file, "--pg", "postgresql://postgres@127.0.0.1:1/never", "--dry-run"],
      { encoding: "utf8", timeout: 30_000 },
    );
    assert.equal(badPg.status, 0, `PG 不可达时 dry-run 不应尝试连接: ${badPg.stderr || badPg.stdout}`);
    assert.match(badPg.stdout, /^\[dry-run\] changes: 2 row\(s\)$/m);
    assert.match(badPg.stdout, /^\[dry-run\] task_ledger: 1 row\(s\)$/m);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ── 活臂：一次性 PG 集群 + 临时 SQLite 源库对拍 ─────────────────────────────

function isPgBinDir(dir) {
  return (
    Boolean(dir) &&
    existsSync(path.join(dir, "initdb")) &&
    existsSync(path.join(dir, "pg_ctl")) &&
    existsSync(path.join(dir, "psql"))
  );
}

function pgBinCandidates() {
  const out = [];
  if (process.env.PG_BIN) out.push(process.env.PG_BIN);
  if (process.env.PGHOME) out.push(path.join(process.env.PGHOME, "bin"));
  try {
    const bindir = execFileSync("pg_config", ["--bindir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (bindir) out.push(bindir);
  } catch {}
  for (const d of String(process.env.PATH || "").split(path.delimiter)) if (d) out.push(d);
  for (const base of ["/opt/homebrew/opt", "/usr/local/opt"]) {
    try {
      for (const name of readdirSync(base).filter((n) => /^postgresql(@\d+)?$/.test(n)).sort().reverse()) {
        out.push(path.join(base, name, "bin"));
      }
    } catch {}
  }
  try {
    const cellar = "/opt/homebrew/Cellar";
    for (const name of readdirSync(cellar).filter((n) => /^postgresql(@\d+)?$/.test(n))) {
      try {
        for (const ver of readdirSync(path.join(cellar, name)).sort().reverse()) {
          out.push(path.join(cellar, name, ver, "bin"));
        }
      } catch {}
    }
  } catch {}
  try {
    const base = "/usr/lib/postgresql";
    for (const ver of readdirSync(base).sort().reverse()) out.push(path.join(base, ver, "bin"));
  } catch {}
  for (const p of ["/usr/local/pgsql/bin", "/usr/pgsql-17/bin", "/usr/pgsql-16/bin", "/usr/pgsql-15/bin"]) out.push(p);
  return [...new Set(out)];
}

function findPgBin() {
  return pgBinCandidates().find(isPgBinDir) ?? null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function insertAll(db, sql, rows) {
  const stmt = db.prepare(sql);
  for (const row of rows) stmt.run(...row);
}

/** 造临时 SQLite 源库：覆盖 tide-pg-migrate.sql 的全部 26 张表与关键边界值。 */
function seedFixture(db) {
  db.exec(`
    CREATE TABLE wave_ledger (
      wave_id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, capacity INTEGER NOT NULL,
      wip_limit INTEGER NOT NULL, status TEXT NOT NULL, escalation_config TEXT NOT NULL,
      closed_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      fleet_id TEXT, change_id TEXT, change_ids TEXT NOT NULL
    );
    CREATE TABLE wave_clusters (
      id INTEGER PRIMARY KEY, wave_id TEXT NOT NULL, cluster_id TEXT NOT NULL,
      change_ids TEXT NOT NULL, target_repo TEXT, shared_files TEXT NOT NULL,
      width INTEGER NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE wave_claims (
      id INTEGER PRIMARY KEY, wave_id TEXT NOT NULL, cluster_id TEXT NOT NULL,
      agent TEXT NOT NULL, role TEXT NOT NULL, branch TEXT, started_at INTEGER NOT NULL,
      status TEXT NOT NULL, released_at INTEGER
    );
    CREATE TABLE wave_escalations (
      id INTEGER PRIMARY KEY, wave_id TEXT NOT NULL, cluster_id TEXT, change_id TEXT,
      category TEXT NOT NULL, severity TEXT NOT NULL, payload TEXT NOT NULL,
      on_escalation TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL,
      resolved_at INTEGER, resolution TEXT
    );
    CREATE TABLE wave_reviews (
      id INTEGER PRIMARY KEY, wave_id TEXT NOT NULL, cluster_id TEXT, change_id TEXT NOT NULL,
      reviewer TEXT NOT NULL, verdict TEXT NOT NULL, reasons TEXT NOT NULL,
      round INTEGER NOT NULL, at INTEGER NOT NULL, task_id TEXT
    );
    CREATE TABLE task_ledger (
      task_id TEXT PRIMARY KEY, wave_id TEXT NOT NULL, cluster_id TEXT, change_id TEXT,
      repo TEXT NOT NULL, base_sha TEXT NOT NULL, branch TEXT NOT NULL,
      file_whitelist TEXT NOT NULL, acceptance TEXT NOT NULL, deliverable TEXT NOT NULL,
      status TEXT NOT NULL, attempt INTEGER NOT NULL, priority INTEGER NOT NULL,
      evidence_ref TEXT, lease_owner TEXT, lease_expires_at INTEGER, heartbeat_at INTEGER,
      assign_to TEXT, assign_reason TEXT, card TEXT NOT NULL, created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, kind TEXT NOT NULL, needs TEXT NOT NULL,
      waiting_reason TEXT, waiting_since INTEGER
    );
    CREATE TABLE task_claims (
      id INTEGER PRIMARY KEY, task_id TEXT NOT NULL, attempt INTEGER NOT NULL,
      agent TEXT NOT NULL, role TEXT NOT NULL, workbench_ref TEXT, workbench_holder TEXT,
      turn_ref TEXT, status TEXT NOT NULL, started_at INTEGER NOT NULL,
      heartbeat_at INTEGER, lease_expires_at INTEGER NOT NULL, closed_at INTEGER,
      close_reason TEXT, flotilla_session TEXT, flotilla_acp_session TEXT
    );
    CREATE TABLE task_events (
      id INTEGER PRIMARY KEY, task_id TEXT NOT NULL, attempt INTEGER, kind TEXT NOT NULL,
      detail TEXT NOT NULL, at INTEGER NOT NULL
    );
    CREATE TABLE session_budget (
      session_id TEXT PRIMARY KEY, task_id TEXT, parent_id TEXT, agent TEXT,
      opened_at INTEGER NOT NULL, closed_at INTEGER, pack TEXT, close_reason TEXT,
      slot_class TEXT
    );
    CREATE TABLE session_budget_refusals (
      id INTEGER PRIMARY KEY, wave_id TEXT, session_id TEXT, task_id TEXT, parent_id TEXT,
      reason TEXT NOT NULL, live INTEGER NOT NULL, opened_in_window INTEGER NOT NULL,
      children INTEGER NOT NULL, at INTEGER NOT NULL, pack TEXT, slot_class TEXT
    );
    CREATE TABLE flotilla_sessions (
      tenant_id TEXT NOT NULL, cell_id TEXT NOT NULL, task_address TEXT NOT NULL,
      flotilla_session_id TEXT NOT NULL, acpx_record_id TEXT, acp_session_id TEXT,
      lease_id TEXT, lease_version INTEGER NOT NULL, heartbeat_ts INTEGER,
      status TEXT NOT NULL, event_log_ptr TEXT, record_json TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, close_reason TEXT,
      PRIMARY KEY (tenant_id, cell_id, task_address)
    );
    CREATE TABLE wave_events (
      id INTEGER PRIMARY KEY, wave_id TEXT NOT NULL, kind TEXT NOT NULL,
      detail TEXT NOT NULL, at INTEGER NOT NULL
    );
    CREATE TABLE pool_paused_changes (change_id TEXT PRIMARY KEY, paused_at INTEGER NOT NULL);
    CREATE TABLE pool_pinned_tasks (task_id TEXT PRIMARY KEY, slot_id INTEGER NOT NULL, pinned_at INTEGER NOT NULL);
    CREATE TABLE pool_promoted_tasks (task_id TEXT PRIMARY KEY, promoted_at INTEGER NOT NULL);
    CREATE TABLE pool_task_priority (task_id TEXT PRIMARY KEY, priority INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE pool_drained_changes (change_id TEXT PRIMARY KEY, drained_at INTEGER NOT NULL);
    CREATE TABLE task_queue (
      id INTEGER PRIMARY KEY, task_id TEXT NOT NULL UNIQUE, batch_task_id TEXT,
      card_ids TEXT NOT NULL, role_family TEXT NOT NULL, change_id TEXT NOT NULL,
      priority INTEGER, created_at INTEGER NOT NULL, status TEXT NOT NULL, slot_id INTEGER,
      started_at INTEGER, updated_at INTEGER NOT NULL
    );
    CREATE TABLE role_sessions (
      session_id TEXT PRIMARY KEY, role TEXT NOT NULL, change_id TEXT, pack TEXT,
      harness TEXT, model TEXT, cwd TEXT, turns INTEGER NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE pull_plan (
      plan_key TEXT PRIMARY KEY, mode TEXT NOT NULL, change_id TEXT NOT NULL,
      priority INTEGER NOT NULL, payload TEXT NOT NULL, at INTEGER NOT NULL, expires_at INTEGER
    );
    CREATE TABLE pull_claim (
      plan_key TEXT PRIMARY KEY, node_id TEXT, slot_id TEXT, claimed_at INTEGER,
      heartbeat_at INTEGER, lease_expires_at INTEGER
    );
    CREATE TABLE tide_metric_snapshots (
      bucket TEXT PRIMARY KEY, taken_at INTEGER NOT NULL, schema TEXT NOT NULL, payload TEXT NOT NULL
    );
    CREATE TABLE changes (
      change_id TEXT PRIMARY KEY, phase TEXT NOT NULL, blueprint_id TEXT,
      intent TEXT NOT NULL, acceptance TEXT NOT NULL, files_union TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, landed_sha TEXT
    );
    CREATE TABLE direction_residue_events (
      id INTEGER PRIMARY KEY, change_id TEXT NOT NULL, action TEXT NOT NULL, status TEXT NOT NULL,
      worktree_path TEXT NOT NULL, branch TEXT, head_sha TEXT, dirty INTEGER NOT NULL DEFAULT 0,
      dirty_files INTEGER NOT NULL DEFAULT 0, archive_ref TEXT, snapshot_path TEXT,
      snapshot_sha256 TEXT, plan_file TEXT, reason TEXT, detail TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    );
    CREATE TABLE tide_alert_acks (
      alert_id TEXT PRIMARY KEY, acknowledged_at INTEGER NOT NULL, expires_at INTEGER,
      note TEXT NOT NULL DEFAULT '', actor TEXT NOT NULL DEFAULT 'operator', updated_at INTEGER NOT NULL
    );
    CREATE TABLE tide_alert_notifications (
      alert_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, notified_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL, channel TEXT NOT NULL DEFAULT 'webhook',
      success INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL
    );
    CREATE TABLE share_packages (
      id TEXT PRIMARY KEY, schema TEXT NOT NULL DEFAULT 'share-package/1', page_id TEXT NOT NULL,
      audience TEXT NOT NULL DEFAULT 'internal', shared_by TEXT NOT NULL, source TEXT NOT NULL,
      snapshot_title TEXT, snapshot_body TEXT NOT NULL, snapshot_hash TEXT NOT NULL,
      snapshot_page_generated_at TEXT, snapshot_page_updated_at TEXT, expires_at TEXT,
      revoked_at TEXT, created_at TEXT NOT NULL, metadata_json TEXT
    );
    CREATE TABLE share_receipts (
      receipt_id TEXT PRIMARY KEY, package_id TEXT NOT NULL, kind TEXT NOT NULL,
      recipient TEXT NOT NULL, first_viewed_at TEXT, at TEXT NOT NULL, metadata_json TEXT
    );
    CREATE TABLE share_events (
      event_id TEXT PRIMARY KEY, package_id TEXT NOT NULL, seq INTEGER NOT NULL,
      type TEXT NOT NULL, actor TEXT, recipient TEXT, details_json TEXT, at TEXT NOT NULL
    );
    CREATE TABLE share_page_marks (
      page_id TEXT PRIMARY KEY, external_ok INTEGER NOT NULL DEFAULT 0, marked_by TEXT,
      marked_at TEXT, revoked_at TEXT, revoked_by TEXT, note TEXT
    );
  `);

  const longSid = `sess-${"x".repeat(125)}`; // 130 字符：session_budget.session_id 是 TEXT 不是 VARCHAR(128)

  db.transaction(() => {
    insertAll(db, "INSERT INTO wave_ledger VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", [
      ["w1", 1797455235000, 4, 2, "open", '{"max_concurrent":3,"auto":true}', null, 1797455235001, 1797455235002, "fleet-a", "chg-a", '["chg-a","chg-b"]'],
      // 空 JSON 列 + REAL 毫秒时间戳（SQLite 动态类型）
      ["w2", 1797455236000, 2, 1, "closed", "", 1797455236999.6, 1797455236001.2, 1797455236002.8, "", null, ""],
    ]);
    insertAll(db, "INSERT INTO wave_clusters VALUES (?,?,?,?,?,?,?,?,?)", [
      [10, "w1", "c1", '["chg-a"]', "repo-a", '["a.js","b.js"]', 2, "ready", 1797455235100],
      [11, "w2", "c2", "", "", "", 1, "done", 1797455236100],
    ]);
    insertAll(db, "INSERT INTO wave_claims VALUES (?,?,?,?,?,?,?,?,?)", [
      [20, "w1", "c1", "agent-1", "implementer", "drive/x", 1797455235200, "released", 1797455235300],
      [21, "w1", "c1", "agent-2", "reviewer", "", 1797455235400, "active", null],
    ]);
    insertAll(db, "INSERT INTO wave_escalations VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", [
      [30, "w1", "c1", "chg-a", "blocked", "high", '{"reason":"needs-human","refs":[1,2]}', "record-and-continue", "open", 1797455235500, null, null],
      [31, "w1", null, null, "timeout", "low", "", "record-and-continue", "resolved", 1797455235600.4, 1797455235999.2, ""],
    ]);
    insertAll(db, "INSERT INTO wave_reviews VALUES (?,?,?,?,?,?,?,?,?,?)", [
      [40, "w1", "c1", "chg-a", "reviewer-1", "pass", '["ok","fast"]', 1, 1797455235700, "t1"],
      [41, "w1", null, "chg-b", "reviewer-2", "block", "", 2, 1797455235800.6, null],
    ]);
    insertAll(db, `INSERT INTO task_ledger VALUES (${Array(26).fill("?").join(",")})`, [
      [
        "t1", "w1", "c1", "chg-a", "repo-a", "abc123", "drive/a",
        '["a.js","b.js"]', '[{"id":"a1","kind":"command-succeeds","command":"node --test x"}]',
        "required", "ready", 1, 5, '{"missing":[],"checks":{"unit":"pass"}}',
        "agent-1", 1797455240000, 1797455235900, null, "", '{"title":"任务一","needs":["1.1"]}',
        1797455235100, 1797455235200, "implement", '["1.1"]', null, null,
      ],
      [
        "t2", "w2", null, null, "repo-b", "def456", "drive/b",
        "", "", "required", "queued", 0, 0, null,
        null, null, null, null, null, "",
        1797455235143.4, 1797455235143.6318, "implement", "", "", null,
      ],
      [
        "t3", "w1", "c1", "chg-b", "repo-a", "abc123", "drive/c",
        "[]", "[]", "required", "done", 2, 1, '{"x":1}',
        "agent-3", null, 1797455236000, "agent-3", null, '{"a":[1,2]}',
        1797455235300, 1797455235400, "review", "[]", "waiting", 1797455235500,
      ],
    ]);
    insertAll(db, "INSERT INTO task_claims VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [
      [50, "t1", 1, "agent-1", "implementer", "wb-1", "holder-1", "turn-1", "closed", 1797455235100, 1797455235200, 1797455239000, 1797455235300, "done", "fs-1", "acp-1"],
      [51, "t2", 1, "agent-2", "reviewer", "", null, null, "active", 1797455236100, null, 1797455240000, null, null, null, null],
    ]);

    // 120 行 task_events：抽 100 行对拍；前 4 行是 JSONB 边界（对象/空串/坏 JSON/数组）
    const eventStmt = db.prepare("INSERT INTO task_events VALUES (?,?,?,?,?,?)");
    for (let i = 0; i < 120; i += 1) {
      let detail;
      if (i === 0) detail = '{"kind":"claim","attempt":1,"tags":["a","b"]}';
      else if (i === 1) detail = "";
      else if (i === 2) detail = "{not-json";
      else if (i === 3) detail = '["evt","array"]';
      else detail = JSON.stringify({ n: i, text: `event-${i}`, nested: i % 2 ? { ok: true } : null });
      const taskId = i % 2 === 0 ? "t1" : "t2";
      const attempt = i % 3 === 0 ? null : 1;
      const at = i === 0 ? 1797455235100.7 : 1797455235100 + i;
      eventStmt.run(1001 + i, taskId, attempt, "event.kind", detail, at);
    }

    insertAll(db, "INSERT INTO session_budget VALUES (?,?,?,?,?,?,?,?,?)", [
      [longSid, "t1", null, "agent-1", 1797455235000, null, "pack-a", null, "heavy"],
      ["sess-2", "t2", null, "", 1797455235000.5, 1797455236000.5, "", "", null],
    ]);
    insertAll(db, "INSERT INTO session_budget_refusals VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", [
      [60, "w1", longSid, "t1", null, "cap", 3, 2, 1, 1797455235100, "pack-a", "heavy"],
      [61, "w2", "sess-2", "t2", "sess-1", "window", 0, 1, 0, 1797455236100.8, "pack-b", null],
    ]);
    insertAll(db, "INSERT INTO flotilla_sessions VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [
      ["tenant-1", "cell-1", "addr-1", "fs-1", "rec-1", "acp-1", "lease-1", 3, 1797455235200, "active", "ptr", '{"steps":[{"k":1}],"ok":true}', 1797455235000, 1797455235100, null],
      ["tenant-2", "cell-2", "addr-2", "fs-2", null, null, null, 0, null, "closed", "", "", 1797455236000.4, 1797455236100.4, ""],
    ]);
    insertAll(db, "INSERT INTO wave_events VALUES (?,?,?,?,?)", [
      [70, "w1", "wave.opened", '{"capacity":4}', 1797455235000],
      [71, "w1", "wave.closed", "", 1797455236000.2],
      [72, "w2", "wave.event", '["a","b"]', 1797455237000],
    ]);
    insertAll(db, "INSERT INTO pool_paused_changes VALUES (?,?)", [["chg-p", 1797455235100]]);
    insertAll(db, "INSERT INTO pool_pinned_tasks VALUES (?,?,?)", [["t1", 0, 1797455235200]]);
    insertAll(db, "INSERT INTO pool_promoted_tasks VALUES (?,?)", [["t1", 1797455235300]]);
    insertAll(db, "INSERT INTO pool_task_priority VALUES (?,?,?)", [["t1", 7, 1797455235400.6]]);
    insertAll(db, "INSERT INTO pool_drained_changes VALUES (?,?)", [["chg-d", 1797455235500]]);
    insertAll(db, "INSERT INTO task_queue VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", [
      [80, "tq-1", "batch-1", '["card-1","card-2"]', "implementer", "chg-a", 2, 1797455235000, "queued", null, null, 1797455235000],
      [81, "tq-2", null, "", "reviewer", "chg-b", 0, 1797455236000.5, "done", 3, 1797455236100, 1797455236200],
    ]);
    insertAll(db, "INSERT INTO role_sessions VALUES (?,?,?,?,?,?,?,?,?,?)", [
      ["rs-1", "implementer", "chg-a", "pack-a", "claude-code", "model-x", "/repo", 4, 1797455235000, 1797455236000],
      ["rs-2", "reviewer", null, null, null, null, null, 0, 1797455237000.2, 1797455237000.2],
    ]);
    insertAll(db, "INSERT INTO pull_plan VALUES (?,?,?,?,?,?,?)", [
      ["plan-1", "pool", "chg-a", 3, '{"slots":[1,2],"note":"x"}', 1797455235000, 1797455239000],
      ["plan-2", "direct", "chg-b", 0, "", 1797455236000, null],
    ]);
    insertAll(db, "INSERT INTO pull_claim VALUES (?,?,?,?,?,?)", [
      ["plan-1", "node-1", "0", 1797455235100, 1797455235200, 1797455239200],
      ["plan-2", null, null, null, null, null],
    ]);
    insertAll(db, 'INSERT INTO tide_metric_snapshots VALUES (?,?,?,?)', [
      ["2026-12-24T00:00", 1797456000000, "tide", "plain text payload { not json }"],
      ["2026-12-24T01:00", 1797459600000, "tide", '{"looks":"like json"}'],
    ]);
    insertAll(db, "INSERT INTO direction_residue_events VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [
      [1, "chg-a", "preserve", "archived", "/tmp/wt-a", "drive/chg-a", "abc123", 1, 3, null, "/tmp/snap-a", "sha-a", null, "user cancelled", '{"reason":"cancel","items":[1,2]}', 1797455235500],
      [2, "chg-b", "skip", "skipped", "/tmp/wt-b", null, null, 0, 0, null, null, null, null, "", "", 1797455235600.4],
    ]);
    insertAll(db, "INSERT INTO changes VALUES (?,?,?,?,?,?,?,?,?)", [
      ["chg-a", "landed", "bp-1", "ship it", '[{"id":"a1","kind":"command-succeeds","command":"node --test x"}]', '["scripts/a.mjs","scripts/b.mjs"]', 1797455235000, 1797455236000, "abc123"],
      ["chg-b", "draft", null, "", "", "", 1797455237000.4, 1797455237000.6, null],
    ]);
    insertAll(db, "INSERT INTO tide_alert_acks VALUES (?,?,?,?,?,?)", [
      ["alert-1", 1797455235000, 1797455295000, "ack", "operator", 1797455235100],
      ["alert-2", 1797455236000, null, "", "ops", 1797455236100],
    ]);
    insertAll(db, "INSERT INTO tide_alert_notifications VALUES (?,?,?,?,?,?,?,?)", [
      ["alert-1", "fp-1", 1797455235000, 1797455295000, "webhook", 1, "", 1797455235200],
      ["alert-2", "fp-2", 1797455236000, 1797455296000, "webhook", 0, "timeout", 1797455236200],
    ]);
    insertAll(db, "INSERT INTO share_packages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [
      ["pkg-1", "share-package/1", "page-1", "internal", "owner@local", "facet", "标题", "正文", "hash-1",
        "2026-12-31T00:00:00Z", "2026-12-31T00:00:00Z", null, null, "2026-12-31T00:00:01Z", '{"note":"快照"}'],
      ["pkg-2", "share-package/1", "page-2", "external", "owner@local", "facet", null, "正文2", "hash-2",
        null, null, "2027-01-01T00:00:00Z", "2026-12-31T01:00:00Z", "2026-12-31T00:30:00Z", ""],
    ]);
    insertAll(db, "INSERT INTO share_receipts VALUES (?,?,?,?,?,?,?)", [
      ["rcpt-1", "pkg-1", "sent", "a@example.com", null, "2026-12-31T00:00:02Z", '{"channel":"mail"}'],
      ["rcpt-2", "pkg-1", "viewed", "", "2026-12-31T00:01:00Z", "2026-12-31T00:01:00Z", ""],
    ]);
    insertAll(db, "INSERT INTO share_events VALUES (?,?,?,?,?,?,?,?)", [
      ["evt-1", "pkg-1", 1, "created", "owner@local", null, '{"audience":"internal"}', "2026-12-31T00:00:01Z"],
      ["evt-2", "pkg-1", 2, "viewed", null, "", "", "2026-12-31T00:01:00Z"],
    ]);
    insertAll(db, "INSERT INTO share_page_marks VALUES (?,?,?,?,?,?,?)", [
      ["page-1", 1, "owner@local", "2026-12-31T00:00:00Z", null, null, "外发已核"],
      ["page-2", 0, "", "", "", "", null],
    ]);
  })();

  const counts = {};
  for (const table of Object.keys(PK_COLS)) {
    counts[table] = Number(db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get().n);
  }
  return counts;
}

async function loadColumnInfo(client) {
  const r = await client.query(
    "SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema='public'",
  );
  const out = new Map();
  for (const row of r.rows) {
    if (!out.has(row.table_name)) out.set(row.table_name, new Map());
    out.get(row.table_name).set(row.column_name, {
      type: row.data_type,
      nullable: row.is_nullable === "YES",
    });
  }
  return out;
}

/** SQLite 源值 → 导入后 PG 应呈现的值（与 importer 的 `--verify` 同源，不另抄一份）。 */
function expectedFieldValue(table, col, raw, type, nullable) {
  return expectedPgValue(table, col, raw, type, nullable);
}

/** pg 驱动返回的值 → 可比较形态（BIGINT 是字符串；JSONB 已解析为 JS 值）。 */
function actualFieldValue(val, type) {
  return actualPgValue(val, type);
}

/** 对拍：每表行数一致 + 每表按主键排序抽 ≤100 行逐字段一致。返回对拍行数。 */
async function verifyParity(client, sqliteDb, columnInfo) {
  let comparedRows = 0;
  for (const table of Object.keys(PK_COLS)) {
    const srcRows = sqliteDb.prepare(`SELECT * FROM "${table}"`).all().map((r) => ({ ...r }));
    const dst = await client.query(`SELECT * FROM "${table}"`);
    assert.equal(dst.rows.length, srcRows.length, `${table} 行数不一致（sqlite=${srcRows.length} pg=${dst.rows.length}）`);

    const info = columnInfo.get(table);
    assert.ok(info, `PG schema 里没有表 ${table}`);

    const pkCols = PK_COLS[table];
    const keyOf = (r) => JSON.stringify(pkCols.map((c) => String(r[c])));
    const dstByKey = new Map(dst.rows.map((r) => [keyOf(r), r]));
    const sorted = [...srcRows].sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0));
    const sample = sorted.slice(0, 100);
    assert.ok(sample.length <= 100);

    for (const src of sample) {
      const key = keyOf(src);
      const got = dstByKey.get(key);
      assert.ok(got, `${table} 缺主键 ${key} 的行`);
      for (const col of Object.keys(src)) {
        const meta = info.get(col);
        assert.ok(meta, `${table}.${col} 在 PG 无此列`);
        const expected = expectedFieldValue(table, col, src[col], meta.type, meta.nullable);
        const actual = actualFieldValue(got[col], meta.type);
        assert.deepEqual(actual, expected, `${table}.${col} @ ${key}`);
      }
      comparedRows += 1;
    }
  }
  return comparedRows;
}

test("活臂：临时 SQLite → PG 导入后行数与抽样字段一致", async (t) => {
  const bin = findPgBin();
  if (!bin) {
    t.skip("本机无 postgres 二进制（initdb/pg_ctl/psql；可用 PG_BIN 指定）");
    return;
  }
  if (typeof process.getuid === "function" && process.getuid() === 0) {
    t.skip("root 用户无法 initdb（postgres 拒绝以 root 启动）");
    return;
  }
  const sqliteBin = resolveSqlite3();
  const sqliteProbe = spawnSync(sqliteBin, ["-version"], { encoding: "utf8" });
  if (sqliteProbe.status !== 0) {
    t.skip(`sqlite3 CLI 不可用（${sqliteBin}）: ${(sqliteProbe.stderr || sqliteProbe.error?.message || "").slice(0, 200)}`);
    return;
  }

  const tmp = mkdtempSync(path.join(os.tmpdir(), "sq2pg-"));
  const dataDir = path.join(tmp, "pgdata");
  const logFile = path.join(tmp, "pg.log");
  const dbName = "sq2pg_test";
  const port = await freePort();
  const url = `postgresql://postgres@127.0.0.1:${port}/${dbName}`;
  let started = false;
  let sqliteDb = null;
  let client = null;
  try {
    const init = spawnSync(
      path.join(bin, "initdb"),
      ["-D", dataDir, "-U", "postgres", "--auth=trust", "--no-sync", "--no-locale", "-E", "UTF8"],
      { encoding: "utf8", timeout: 240_000 },
    );
    if (init.status !== 0) {
      t.skip(`initdb 失败: ${(init.stderr || init.stdout || "").slice(-400)}`);
      return;
    }
    const start = spawnSync(
      path.join(bin, "pg_ctl"),
      [
        "-D", dataDir, "-l", logFile,
        "-o", `-k ${tmp} -p ${port} -c listen_addresses=127.0.0.1 -c fsync=off -c synchronous_commit=off -c full_page_writes=off`,
        "-w", "start",
      ],
      { encoding: "utf8", timeout: 120_000 },
    );
    if (start.status !== 0) {
      t.skip(`pg_ctl start 失败: ${(start.stderr || start.stdout || "").slice(-400)}`);
      return;
    }
    started = true;

    const psql = path.join(bin, "psql");
    const common = ["-h", "127.0.0.1", "-p", String(port), "-U", "postgres"];
    const createdb = spawnSync(
      psql,
      [...common, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-c", `CREATE DATABASE ${dbName}`],
      { encoding: "utf8", timeout: 60_000 },
    );
    assert.equal(createdb.status, 0, `CREATE DATABASE 失败: ${createdb.stderr || createdb.stdout}`);

    const migrate = spawnSync(
      psql,
      [...common, "-d", dbName, "-v", "ON_ERROR_STOP=1", "-q", "-f", MIGRATE_SQL_PATH],
      { encoding: "utf8", timeout: 120_000 },
    );
    assert.equal(migrate.status, 0, `tide-pg-migrate.sql 失败: ${(migrate.stderr || migrate.stdout || "").slice(-1000)}`);

    // 造临时 SQLite 源库
    const fixtureFile = path.join(tmp, "fixture.db");
    sqliteDb = new Database(fixtureFile);
    const expectedCounts = seedFixture(sqliteDb);

    // 1) dry-run：逐表行数必须等于源库实数（不写 PG）
    const dry = spawnSync(process.execPath, [IMPORT_SCRIPT, "--sqlite", fixtureFile, "--pg", url, "--dry-run"], {
      encoding: "utf8",
      timeout: 120_000,
    });
    assert.equal(dry.status, 0, `dry-run 失败: ${dry.stderr || dry.stdout}`);
    for (const [table, n] of Object.entries(expectedCounts)) {
      assert.match(
        dry.stdout,
        new RegExp(`^\\[dry-run\\] ${table}: ${n} row\\(s\\)$`, "m"),
        `${table} dry-run 行数应为 ${n}；实际输出:\n${dry.stdout}`,
      );
    }

    // 2) 真实 CLI 导入（--truncate 幂等重灌）
    const runImport = () =>
      spawnSync(process.execPath, [IMPORT_SCRIPT, "--sqlite", fixtureFile, "--pg", url, "--truncate"], {
        encoding: "utf8",
        timeout: 120_000,
      });
    const first = runImport();
    assert.equal(first.status, 0, `导入失败: ${first.stderr || first.stdout}`);
    for (const [table, n] of Object.entries(expectedCounts)) {
      assert.match(
        first.stdout,
        new RegExp(`^${table}: ${n} row\\(s\\)$`, "m"),
        `${table} 导入行数应为 ${n}；实际输出:\n${first.stdout}`,
      );
    }

    // 3) 逐表行数 + 抽样逐字段对拍
    client = new Client({ connectionString: url });
    await client.connect();
    const columnInfo = await loadColumnInfo(client);
    const compared = await verifyParity(client, sqliteDb, columnInfo);
    assert.ok(compared >= 24, `对拍行数异常少：${compared}`);

    // 显式钉住几个最容易错形的字段（对拍循环已覆盖，这里让判词更直白）
    const ev = await client.query("SELECT id, detail FROM task_events WHERE id IN (1001,1002,1003,1004) ORDER BY id");
    assert.deepEqual(ev.rows[0].detail, { kind: "claim", attempt: 1, tags: ["a", "b"] });
    assert.deepEqual(ev.rows[1].detail, {}, "空串 JSONB 落自然空值 {}");
    assert.equal(ev.rows[2].detail, "{not-json", "坏 JSON 不丢行，按 JSON 字符串标量保留");
    assert.deepEqual(ev.rows[3].detail, ["evt", "array"], "JSONB 数组保持数组（不是 PG 数组字符串）");
    const ts = await client.query("SELECT updated_at FROM task_ledger WHERE task_id = 't2'");
    assert.equal(Number(ts.rows[0].updated_at), 1797455235144, "REAL 毫秒时间戳取整进 BIGINT");
    const arr = await client.query("SELECT change_ids FROM wave_ledger WHERE wave_id = 'w2'");
    assert.deepEqual(arr.rows[0].change_ids, [], "空串 JSONB 数组落自然空值 []");
    const txt = await client.query("SELECT fleet_id FROM wave_ledger WHERE wave_id = 'w2'");
    assert.equal(txt.rows[0].fleet_id, "", "TEXT 空串原样保留为 ''（不折 NULL）");

    // 4) 序列修复：显式灌 id 后，不带 id 的新写入必须拿到 max(id)+1 而不是撞 PK
    const probe = await client.query(
      "INSERT INTO task_events (task_id, kind, detail, at) VALUES ($1,$2,$3,$4) RETURNING id",
      ["t1", "probe", "{}", 1797600000000],
    );
    assert.equal(Number(probe.rows[0].id), 1121, "task_events 序列应推到 1120 之后（1121）");
    await client.query("DELETE FROM task_events WHERE id = $1", [probe.rows[0].id]);

    // 5) 幂等重跑：--truncate 再导一次，行数与字段仍一致（不翻倍）
    const second = runImport();
    assert.equal(second.status, 0, `二次导入失败: ${second.stderr || second.stdout}`);
    const comparedAgain = await verifyParity(client, sqliteDb, columnInfo);
    assert.equal(comparedAgain, compared, "二次导入后的对拍行数应与首次一致");

    // 5b) `--verify`：导入器自带的对拍模式（tasks.md：导入器 + 对拍脚本），真实 CLI 走 PG
    //     逐表行数 + 抽样 ≤100 行逐字段比对，绿 → 退出码 0。
    const runVerify = () =>
      spawnSync(process.execPath, [IMPORT_SCRIPT, "--sqlite", fixtureFile, "--pg", url, "--verify"], {
        encoding: "utf8",
        timeout: 120_000,
      });
    const verifyOk = runVerify();
    assert.equal(verifyOk.status, 0, `--verify 应通过: ${verifyOk.stderr || verifyOk.stdout}`);
    assert.match(
      verifyOk.stdout,
      /^\[verify\] OK: 30 table\(s\), \d+ row\(s\) compared, 0 mismatch\(es\)$/m,
      `--verify 汇总行不符:\n${verifyOk.stdout}`,
    );

    // 负例（先证判据会红）：改一个 PG 字段，--verify 必须非零退出并点名 table.column @ 主键。
    await client.query("UPDATE task_ledger SET status = 'tampered' WHERE task_id = 't1'");
    const verifyBad = runVerify();
    assert.equal(verifyBad.status, 1, `PG 字段被改过时 --verify 必须失败: ${verifyBad.stderr || verifyBad.stdout}`);
    assert.match(
      verifyBad.stdout,
      /^\[verify\] FAILED: 30 table\(s\), \d+ row\(s\) compared, 1 mismatch\(es\)$/m,
      `--verify 失败汇总行不符:\n${verifyBad.stdout}`,
    );
    assert.match(verifyBad.stdout, /task_ledger\.status @ \["t1"\]/, `应点名被改的列与主键:\n${verifyBad.stdout}`);

    // 还原后 --verify 必须重新变绿（不是恒红）
    await client.query("UPDATE task_ledger SET status = 'ready' WHERE task_id = 't1'");
    const verifyRestored = runVerify();
    assert.equal(verifyRestored.status, 0, `还原后 --verify 应重新通过: ${verifyRestored.stderr || verifyRestored.stdout}`);

    // 5c) 选择性 --truncate 的 CASCADE 保护：`--tables task_ledger --truncate` 在 PG 侧
    //     会顺着外键把清单外的 task_claims / task_events 一起清空且不再重灌（静默丢数据）。
    //     先做负例对照（真实 PG 上证危害存在）：同事务里直接 TRUNCATE ... CASCADE 确实把
    //     task_events / task_claims 清成 0，再 ROLLBACK 复原。CLI 必须在写第一行前阻断。
    const countOf = async (t) => (await client.query(`SELECT COUNT(*)::int AS n FROM ${t}`)).rows[0].n;
    const hazardBefore = {
      task_ledger: await countOf("task_ledger"),
      task_claims: await countOf("task_claims"),
      task_events: await countOf("task_events"),
    };
    assert.equal(hazardBefore.task_events, 120, "前置：task_events 有 120 行夹具数据");
    await client.query("BEGIN");
    await client.query("TRUNCATE TABLE task_ledger RESTART IDENTITY CASCADE");
    assert.equal(await countOf("task_events"), 0, "负例对照：TRUNCATE task_ledger CASCADE 确实会连带清空 task_events");
    assert.equal(await countOf("task_claims"), 0, "负例对照：TRUNCATE task_ledger CASCADE 确实会连带清空 task_claims");
    await client.query("ROLLBACK");
    assert.deepEqual(
      { task_ledger: await countOf("task_ledger"), task_claims: await countOf("task_claims"), task_events: await countOf("task_events") },
      hazardBefore,
      "负例对照回滚后数据复原",
    );

    const selectiveHazard = spawnSync(
      process.execPath,
      [IMPORT_SCRIPT, "--sqlite", fixtureFile, "--pg", url, "--tables", "task_ledger", "--truncate"],
      { encoding: "utf8", timeout: 120_000 },
    );
    assert.equal(selectiveHazard.status, 1, `选择性 --truncate 必须阻断: ${selectiveHazard.stderr || selectiveHazard.stdout}`);
    assert.match(
      selectiveHazard.stderr,
      /--truncate task_ledger 会顺着外键 CASCADE 清空清单外的表: task_claims, task_events/,
      selectiveHazard.stderr,
    );
    assert.match(selectiveHazard.stderr, /选择性 --truncate 已阻断（1 项）——未写 PG/, selectiveHazard.stderr);
    assert.deepEqual(
      { task_ledger: await countOf("task_ledger"), task_claims: await countOf("task_claims"), task_events: await countOf("task_events") },
      hazardBefore,
      "阻断后一行不动：连 --truncate 都不能执行（旧行为这里 task_events 已被清成 0）",
    );

    // 正例：受影响子表一并列进 --tables → 放行，三张表重灌后行数与首灌一致
    const selectiveOk = spawnSync(
      process.execPath,
      [IMPORT_SCRIPT, "--sqlite", fixtureFile, "--pg", url, "--tables", "task_ledger,task_claims,task_events", "--truncate"],
      { encoding: "utf8", timeout: 120_000 },
    );
    assert.equal(selectiveOk.status, 0, `受影响子表一并列进 --tables 应放行: ${selectiveOk.stderr || selectiveOk.stdout}`);
    assert.match(selectiveOk.stdout, /^task_ledger: 3 row\(s\)$/m, selectiveOk.stdout);
    assert.match(selectiveOk.stdout, /^task_claims: 2 row\(s\)$/m, selectiveOk.stdout);
    assert.match(selectiveOk.stdout, /^task_events: 120 row\(s\)$/m, selectiveOk.stdout);
    assert.deepEqual(
      { task_ledger: await countOf("task_ledger"), task_claims: await countOf("task_claims"), task_events: await countOf("task_events") },
      hazardBefore,
      "放行的选择性重灌后行数与首灌一致",
    );

    // 6) --tables 只导子表：父表 task_ledger 不在本次清单里，孤儿过滤必须从 PG 侧
    //    预读父键。负例：ghost-task 不在 task_ledger 里，若放行会撞 PG 外键 23503。
    const orphanFile = path.join(tmp, "orphan.db");
    const orphanDb = new Database(orphanFile);
    try {
      orphanDb.exec(`
        CREATE TABLE task_events (
          id INTEGER PRIMARY KEY, task_id TEXT NOT NULL, attempt INTEGER,
          kind TEXT NOT NULL, detail TEXT NOT NULL, at INTEGER NOT NULL
        );
      `);
      orphanDb.prepare("INSERT INTO task_events VALUES (?,?,?,?,?,?)").run(1, "t1", 1, "event.kind", "{}", 1797455235000);
      orphanDb.prepare("INSERT INTO task_events VALUES (?,?,?,?,?,?)").run(2, "ghost-task", 1, "event.kind", "{}", 1797455235001);
    } finally {
      orphanDb.close();
    }
    const childOnly = spawnSync(
      process.execPath,
      [IMPORT_SCRIPT, "--sqlite", orphanFile, "--pg", url, "--tables", "task_events", "--truncate"],
      { encoding: "utf8", timeout: 120_000 },
    );
    assert.equal(childOnly.status, 0, `--tables 只导子表失败: ${childOnly.stderr || childOnly.stdout}`);
    assert.match(
      childOnly.stdout,
      /^task_events: 1 row\(s\)  \(1 orphan\(s\) skipped\)$/m,
      `应跳过孤儿并落合法行；实际输出:\n${childOnly.stdout}`,
    );
    const childRows = await client.query("SELECT id FROM task_events WHERE id IN (1, 2)");
    assert.deepEqual(childRows.rows.map((r) => Number(r.id)), [1], "孤儿 ghost-task 被跳过，合法行落库");

    // 6b) 孤儿口径对拍：导入时被具名跳过的外键孤儿，--verify 也必须按同一口径剔除，
    //     否则真实库（SQLite 未开 foreign_keys，本来就带孤儿）的 --verify 恒红：行数永远差孤儿数。
    //     orphan.db 有 2 行，PG 只落了 1 行——旧口径这里必红（row_count 1 vs 2）。
    //     先删掉 import 留下的明细文件：--verify 日志点名了该路径就必须自己写出来，
    //     不能靠 /tmp 里的陈旧文件蒙混。
    const orphanDetailPath = "/tmp/pg-import-orphans-task_events.json";
    rmSync(orphanDetailPath, { force: true });
    const verifyOrphans = spawnSync(
      process.execPath,
      [IMPORT_SCRIPT, "--sqlite", orphanFile, "--pg", url, "--tables", "task_events", "--verify"],
      { encoding: "utf8", timeout: 120_000 },
    );
    assert.equal(verifyOrphans.status, 0, `带外键孤儿的源库 --verify 应按导入同口径通过: ${verifyOrphans.stderr || verifyOrphans.stdout}`);
    assert.match(verifyOrphans.stdout, /^\[verify\] task_events: 1 orphan row\(s\) excluded/m, verifyOrphans.stdout);
    assert.match(verifyOrphans.stdout, /^\[verify\] OK: 1 table\(s\), 1 row\(s\) compared, 0 mismatch\(es\)$/m, verifyOrphans.stdout);
    assert.equal(existsSync(orphanDetailPath), true, "--verify 应把日志点名的孤儿明细写到 /tmp");
    const orphanDetail = JSON.parse(readFileSync(orphanDetailPath, "utf8"));
    assert.deepEqual(orphanDetail, [{ key: "ghost-task", column: "task_id", parent: "task_ledger.task_id" }]);

    // 负例（同一路径仍会红）：PG 少一行合法数据 → --verify 必须失败并点名行数差。
    await client.query("DELETE FROM task_events WHERE id = 1");
    const verifyMissing = spawnSync(
      process.execPath,
      [IMPORT_SCRIPT, "--sqlite", orphanFile, "--pg", url, "--tables", "task_events", "--verify"],
      { encoding: "utf8", timeout: 120_000 },
    );
    assert.equal(verifyMissing.status, 1, `PG 缺合法行时 --verify 必须失败: ${verifyMissing.stderr || verifyMissing.stdout}`);
    assert.match(verifyMissing.stdout, /task_events: 行数不一致（sqlite=1 pg=0）/, verifyMissing.stdout);

    // 6c) BIGSERIAL 序列修复负例：源库最大 id=0（SQLite 允许显式 0）时，
    //     旧写法 setval(seq, 0, true) 会撞 PG MINVALUE=1 让整次导入失败；
    //     归一后导入成功且下一次不带 id 的 INSERT 不撞 PK。
    const zeroIdFile = path.join(tmp, "zero-id.db");
    const zeroIdDb = new Database(zeroIdFile);
    try {
      zeroIdDb.exec(`
        CREATE TABLE task_events (
          id INTEGER PRIMARY KEY, task_id TEXT NOT NULL, attempt INTEGER,
          kind TEXT NOT NULL, detail TEXT NOT NULL, at INTEGER NOT NULL
        );
      `);
      zeroIdDb.prepare("INSERT INTO task_events VALUES (?,?,?,?,?,?)").run(0, "t1", 1, "event.zero", "{}", 1797455235000);
    } finally {
      zeroIdDb.close();
    }
    const zeroImport = spawnSync(
      process.execPath,
      [IMPORT_SCRIPT, "--sqlite", zeroIdFile, "--pg", url, "--tables", "task_events", "--truncate"],
      { encoding: "utf8", timeout: 120_000 },
    );
    assert.equal(zeroImport.status, 0, `id=0 的源表应能导入（序列至少落 1）: ${zeroImport.stderr || zeroImport.stdout}`);
    assert.match(zeroImport.stdout, /^task_events: 1 row\(s\)$/m, zeroImport.stdout);
    const zeroRow = await client.query("SELECT id FROM task_events");
    assert.deepEqual(zeroRow.rows.map((r) => Number(r.id)), [0], "id=0 原样落库");
    const nextAfterZero = await client.query(
      "INSERT INTO task_events (task_id, kind, detail, at) VALUES ($1,$2,$3,$4) RETURNING id",
      ["t1", "probe-zero", "{}", 1797600000001],
    );
    assert.equal(Number(nextAfterZero.rows[0].id), 2, "序列落 1 后下一次 nextval 应为 2（不撞已灌入的 0）");

    // 6d) schema 预检负例（真实库形态：task_ledger 多一列 offered_at）：
    //     SQLite 比 PG 多一列时，必须**在写第一行/TRUNCATE 之前**就阻断并点名
    //     table.column——旧流程会先 --truncate 清表再撞 42703，PG 停在被清空的坏状态。
    const driftFile = path.join(tmp, "drift.db");
    const driftDb = new Database(driftFile);
    try {
      driftDb.exec(`
        CREATE TABLE task_events (
          id INTEGER PRIMARY KEY, task_id TEXT NOT NULL, attempt INTEGER,
          kind TEXT NOT NULL, detail TEXT NOT NULL, at INTEGER NOT NULL, offered_at INTEGER
        );
      `);
      driftDb.prepare("INSERT INTO task_events VALUES (?,?,?,?,?,?,?)").run(1, "t1", 1, "event.drift", "{}", 1797455235000, null);
    } finally {
      driftDb.close();
    }
    const countEvents = async () => (await client.query("SELECT COUNT(*)::int AS n FROM task_events")).rows[0].n;
    const eventsBeforeDrift = await countEvents();
    const driftImport = spawnSync(
      process.execPath,
      [IMPORT_SCRIPT, "--sqlite", driftFile, "--pg", url, "--tables", "task_events", "--truncate"],
      { encoding: "utf8", timeout: 120_000 },
    );
    assert.equal(driftImport.status, 1, `SQLite 多列时预检必须阻断: ${driftImport.stderr || driftImport.stdout}`);
    assert.match(driftImport.stderr, /task_events\.offered_at: sqlite_only_column/, driftImport.stderr);
    assert.match(driftImport.stderr, /schema 预检失败（1 项）——未写 PG（不 TRUNCATE、不 INSERT）/, driftImport.stderr);
    assert.equal(await countEvents(), eventsBeforeDrift, "预检失败必须一行不写：连 --truncate 都不能执行（旧流程这里会变 0 行）");

    // 6e) 全量导入单事务：前序表已灌完、后续表撞 PG 数据层错误（cluster_id 200 字符 >
    //     VARCHAR(128)）→ ROLLBACK，导入前状态原样恢复（含 --truncate 清掉的表与已灌的前序表）。
    const txFile = path.join(tmp, "txfail.db");
    const txDb = new Database(txFile);
    try {
      txDb.exec(`
        CREATE TABLE wave_ledger (
          wave_id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, capacity INTEGER NOT NULL,
          wip_limit INTEGER NOT NULL, status TEXT NOT NULL, escalation_config TEXT NOT NULL,
          closed_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
          fleet_id TEXT, change_id TEXT, change_ids TEXT NOT NULL
        );
        CREATE TABLE wave_clusters (
          id INTEGER PRIMARY KEY, wave_id TEXT NOT NULL, cluster_id TEXT NOT NULL,
          change_ids TEXT NOT NULL, target_repo TEXT, shared_files TEXT NOT NULL,
          width INTEGER NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL
        );
        -- wave_ledger 的 CASCADE 闭包全部在清单里（全量 --truncate 预检才会放行到事务层）：
        CREATE TABLE task_ledger (
          task_id TEXT PRIMARY KEY, wave_id TEXT NOT NULL, cluster_id TEXT, change_id TEXT,
          repo TEXT NOT NULL, base_sha TEXT NOT NULL, branch TEXT NOT NULL,
          file_whitelist TEXT NOT NULL, acceptance TEXT NOT NULL, deliverable TEXT NOT NULL,
          status TEXT NOT NULL, attempt INTEGER NOT NULL, priority INTEGER NOT NULL,
          evidence_ref TEXT, lease_owner TEXT, lease_expires_at INTEGER, heartbeat_at INTEGER,
          assign_to TEXT, assign_reason TEXT, card TEXT NOT NULL, created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL, kind TEXT NOT NULL, needs TEXT NOT NULL,
          waiting_reason TEXT, waiting_since INTEGER
        );
        CREATE TABLE task_claims (
          id INTEGER PRIMARY KEY, task_id TEXT NOT NULL, attempt INTEGER NOT NULL,
          agent TEXT NOT NULL, role TEXT NOT NULL, workbench_ref TEXT, workbench_holder TEXT,
          turn_ref TEXT, status TEXT NOT NULL, started_at INTEGER NOT NULL,
          heartbeat_at INTEGER, lease_expires_at INTEGER NOT NULL, closed_at INTEGER,
          close_reason TEXT, flotilla_session TEXT, flotilla_acp_session TEXT
        );
        CREATE TABLE task_events (
          id INTEGER PRIMARY KEY, task_id TEXT NOT NULL, attempt INTEGER,
          kind TEXT NOT NULL, detail TEXT NOT NULL, at INTEGER NOT NULL
        );
        CREATE TABLE wave_claims (
          id INTEGER PRIMARY KEY, wave_id TEXT NOT NULL, cluster_id TEXT NOT NULL,
          agent TEXT NOT NULL, role TEXT NOT NULL, branch TEXT, started_at INTEGER NOT NULL,
          status TEXT NOT NULL, released_at INTEGER
        );
        CREATE TABLE wave_escalations (
          id INTEGER PRIMARY KEY, wave_id TEXT NOT NULL, cluster_id TEXT, change_id TEXT,
          category TEXT NOT NULL, severity TEXT NOT NULL, payload TEXT NOT NULL,
          on_escalation TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL,
          resolved_at INTEGER, resolution TEXT
        );
        CREATE TABLE wave_reviews (
          id INTEGER PRIMARY KEY, wave_id TEXT NOT NULL, cluster_id TEXT, change_id TEXT NOT NULL,
          reviewer TEXT NOT NULL, verdict TEXT NOT NULL, reasons TEXT NOT NULL,
          round INTEGER NOT NULL, at INTEGER NOT NULL, task_id TEXT
        );
      `);
      txDb.prepare("INSERT INTO wave_ledger VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .run("w9", 1797455235000, 4, 2, "open", "{}", null, 1797455235001, 1797455235002, "fleet-a", "chg-a", "[]");
      txDb.prepare("INSERT INTO wave_clusters VALUES (?,?,?,?,?,?,?,?,?)")
        .run(90, "w9", "c".repeat(200), "[]", "repo-a", "[]", 2, "ready", 1797455235100);
    } finally {
      txDb.close();
    }
    const snapshotTables = async () => {
      const out = {};
      for (const t of ["wave_ledger", "wave_clusters", "task_ledger", "task_events"]) {
        out[t] = (await client.query(`SELECT COUNT(*)::int AS n FROM ${t}`)).rows[0].n;
      }
      return out;
    };
    const beforeTx = await snapshotTables();
    const txImport = spawnSync(
      process.execPath,
      [IMPORT_SCRIPT, "--sqlite", txFile, "--pg", url, "--truncate"],
      { encoding: "utf8", timeout: 120_000 },
    );
    assert.notEqual(txImport.status, 0, `PG 数据层失败（varchar 超长）必须非零退出: ${txImport.stderr || txImport.stdout}`);
    assert.match(txImport.stderr, /too long|varying\(128\)|22001/i, txImport.stderr);
    assert.deepEqual(await snapshotTables(), beforeTx, "失败必须 ROLLBACK：--truncate 清掉的表与前序表 w9 写入都不得留痕");
    const wlAfterTx = await client.query("SELECT wave_id FROM wave_ledger ORDER BY wave_id");
    assert.deepEqual(wlAfterTx.rows.map((r) => r.wave_id), ["w1", "w2"], "失败回滚后 wave_ledger 仍是导入前的两组");
    const wcAfterTx = await client.query("SELECT id FROM wave_clusters WHERE id = 90");
    assert.equal(wcAfterTx.rows.length, 0, "失败批次的 wave_clusters 行不落库");

    // 6f) 全量 --truncate 的 CASCADE 预检：SQLite 源是缺 FK 子表的老库（这里只有 wave_ledger，
    //     没有 task_ledger/task_claims/...）时，TRUNCATE wave_ledger CASCADE 会把 PG 里
    //     清单外那 7 张子表清空且不再重灌（静默丢数据）。旧行为只在 `only && truncate`
    //     时检查，全量路径放行 → 直接丢数据。必须先拟真危害再证阻断且一行不动。
    const partialFile = path.join(tmp, "partial.db");
    const partialDb = new Database(partialFile);
    try {
      partialDb.exec(`
        CREATE TABLE wave_ledger (
          wave_id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, capacity INTEGER NOT NULL,
          wip_limit INTEGER NOT NULL, status TEXT NOT NULL, escalation_config TEXT NOT NULL,
          closed_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
          fleet_id TEXT, change_id TEXT, change_ids TEXT NOT NULL
        );
      `);
      partialDb.prepare("INSERT INTO wave_ledger VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .run("w8", 1797455235000, 4, 2, "open", "{}", null, 1797455235001, 1797455235002, "fleet-a", "chg-a", "[]");
    } finally {
      partialDb.close();
    }
    const countsBeforePartial = await snapshotTables();
    assert.ok(countsBeforePartial.task_events > 0, "前置：PG task_events 有数据（全量截断若放行会被 CASCADE 清空）");
    const partialImport = spawnSync(
      process.execPath,
      [IMPORT_SCRIPT, "--sqlite", partialFile, "--pg", url, "--truncate"],
      { encoding: "utf8", timeout: 120_000 },
    );
    assert.equal(partialImport.status, 1, `全量 --truncate 遇缺 FK 子表的源库必须阻断: ${partialImport.stderr || partialImport.stdout}`);
    assert.match(
      partialImport.stderr,
      /--truncate wave_ledger 会顺着外键 CASCADE 清空清单外的表: /,
      partialImport.stderr,
    );
    assert.match(partialImport.stderr, /全量 --truncate 已阻断（1 项）——未写 PG/, partialImport.stderr);
    assert.deepEqual(await snapshotTables(), countsBeforePartial, "阻断后一行不动：PG 子表数据不得被 CASCADE 清空");

    // 6g) --tables 写了一张 SQLite 源没有的表（拼错/源库没建）：预检在写第一行前判
    //     missing_source_table 并点名，而不是刷成串的 pg_not_null_without_default 误诊。
    const ghostImport = spawnSync(
      process.execPath,
      [IMPORT_SCRIPT, "--sqlite", fixtureFile, "--pg", url, "--tables", "ghost_table", "--truncate"],
      { encoding: "utf8", timeout: 120_000 },
    );
    assert.equal(ghostImport.status, 1, `源库不存在的 --tables 表必须预检阻断: ${ghostImport.stderr || ghostImport.stdout}`);
    assert.match(ghostImport.stderr, /ghost_table: missing_source_table — /, ghostImport.stderr);
    assert.doesNotMatch(ghostImport.stderr, /pg_not_null_without_default/, "不得再误报成 PG 列缺源");
    assert.deepEqual(await snapshotTables(), countsBeforePartial, "missing_source_table 阻断同样一行不写");
  } finally {
    if (client) await client.end().catch(() => {});
    if (sqliteDb) sqliteDb.close();
    if (started) {
      spawnSync(path.join(bin, "pg_ctl"), ["-D", dataDir, "-m", "immediate", "-w", "stop"], {
        encoding: "utf8",
        timeout: 30_000,
      });
    }
    rmSync(tmp, { recursive: true, force: true });
  }
});