#!/usr/bin/env node
// SQLite → PostgreSQL 数据导入器（sqlite-to-postgres-migration 1.4）
//
// 背景（2026-12-19 泵停摆）：`~/.facet/tide.db` 已经 367MB / 8.7 万条事件，SQLite
// 单写者在 20+ 并发写者下锁等待严重，`tide drive` 一轮从 2 分钟涨到 10 分钟，
// 计划写不出去，槽位无活可领。用户裁决：**台账不再用 SQLite，一律 Postgres**。
//
// 设计要点（为什么不是 schema.sqlite→pg 的粗暴逐列拷贝）：
//   · public 台账 schema 的 18 个列在 PG 侧是 JSONB（SQLite 存 TEXT）。JSON 必须**先
//     parse 再序列化回 JSON 文本**传入，否则 pg 会把 JS 数组按 PG 数组字面量 `{a,b}`
//     序列化（jsonb 解析报 22P02）。
//   · 空字符串在这些 JSONB 列上不是合法 JSON：SQLite 老行有 `''`（列默认值演化而来）。
//     这类空串按列的**自然空值**落库（JSONB 列 → '{}' 或 '[]'，见下）。
//   · 坏 JSON 不丢行：保留为 JSON 字符串标量（jsonb_typeof=string），行数对拍精确一致。
//   · 时间戳是 BIGINT 毫秒，逐列拷贝即可（不转 timestamptz，保持与 SQLite 同构）。
//   · 用批量 INSERT（按 60000 参数上限切片）+ BIGSERIAL setval 序列修复；幂等靠 `--truncate`。
//   · 导入前先做 schema 预检（preflightSchema）：SQLite 源表/列与 PG 目标 schema 的任何
//     错位（缺表、SQLite 多列、PG NOT NULL 无默认列缺源）都一次性具名阻断，**一行不写**
//     （连 --truncate 都不执行）；全量导入包在单个事务里，任何失败 ROLLBACK 回导入前状态。
//   · 截断预检（truncateCascadeHazards）：PG 的 TRUNCATE ... CASCADE 会递归清空外键
//     引用它的子表（实测 task_ledger → task_claims / task_events）。**任何** `--truncate`
//     （选择性 --tables 或全量）只要会把「不在本次导入清单」的子表清空且不再重灌 = 静默
//     丢数据 → 具名阻断、一行不写；全量 `--truncate` 遇到 SQLite 源缺 FK 子表（老库形
//     态）同样阻断而不是把 PG 里那张有数据的子表清掉。把受影响子表一并列进 --tables 才放行。
//   · 预检还把 `--tables` 里 SQLite 源不存在的表名（拼错/源库没这张表）单独判
//     `missing_source_table`——旧行为会把它误报成成串的 pg_not_null_without_default。
//   · 测试 scripts/test-sqlite-to-pg-import.mjs 在一次性 PG 集群上对拍行数与抽样字段。
//
// 用法：
//   node scripts/sqlite-to-pg-import.mjs --sqlite ~/.facet/tide.db --pg "$URL"
//   node scripts/sqlite-to-pg-import.mjs --sqlite ... --pg ... --dry-run
//   node scripts/sqlite-to-pg-import.mjs --sqlite ... --pg ... --verify [--sample 100]
//   node scripts/sqlite-to-pg-import.mjs ... --tables task_ledger,task_events

import { createRequire } from "node:module";
import { existsSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const require = createRequire(import.meta.url);

// 与 scripts/tide-pg-migrate.sql 的 JSONB 列清单逐一对齐（改一处必须改两处；
// 有测试 scripts/test-sqlite-to-pg-import.mjs 对着迁移 SQL 反查）。
export const JSON_COLUMNS = Object.freeze({
  changes: ["acceptance", "files_union"],
  pull_plan: ["payload"],
  task_events: ["detail"],
  task_ledger: ["acceptance", "card", "evidence_ref", "file_whitelist", "needs"],
  wave_events: ["detail"],
  wave_ledger: ["change_ids", "escalation_config"],
  wave_clusters: ["change_ids", "shared_files"],
  wave_escalations: ["payload"],
  wave_reviews: ["reasons"],
  task_queue: ["card_ids"],
  flotilla_sessions: ["record_json"],
  direction_residue_events: ["detail"],
});

/** JSONB 列的「自然空值」：按列语义给 {} 或 []，不用 null（NOT NULL 约束 + 下游读形状）。 */
const JSON_EMPTY = {
  task_ledger: { acceptance: "[]", card: "{}", evidence_ref: "{}", file_whitelist: "[]", needs: "[]" },
  wave_ledger: { change_ids: "[]", escalation_config: "{}" },
  wave_clusters: { change_ids: "[]", shared_files: "[]" },
  task_queue: { card_ids: "[]" },
  wave_reviews: { reasons: "[]" },
  changes: { acceptance: "[]", files_union: "[]" },
  pull_plan: { payload: "{}" },
  direction_residue_events: { detail: "{}" },
};

/** 定位 sqlite3 二进制：沙箱/桌面进程的 PATH 可能缺 /usr/bin（实测），不能只靠裸命令名。 */
export function resolveSqlite3({ env = process.env, exists = existsSync } = {}) {
  if (env.SQLITE3_BIN && exists(env.SQLITE3_BIN)) return env.SQLITE3_BIN;
  for (const dir of String(env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const cand = path.join(dir, "sqlite3");
    if (exists(cand)) return cand;
  }
  for (const cand of ["/usr/bin/sqlite3", "/opt/homebrew/bin/sqlite3", "/usr/local/bin/sqlite3", "/bin/sqlite3"]) {
    if (exists(cand)) return cand;
  }
  return "sqlite3";
}

/** `--tables a,b,a` → ["a","b"]：去空、去重、保序（重复表名会导致同一表被 TRUNCATE/灌两遍）。 */
export function parseTableList(raw) {
  const seen = new Set();
  const out = [];
  for (const part of String(raw ?? "").split(",")) {
    const t = part.trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

/** PG 文本类型：空串是合法值，必须原样保留（逐字段对拍的前提）。 */
export const TEXT_PG_TYPES = new Set(["text", "character varying", "character", "varchar"]);

export function isTextType(pgType) {
  return typeof pgType === "string" && TEXT_PG_TYPES.has(pgType);
}

export function jsonEmptyFor(table, column) {
  return JSON_EMPTY[table]?.[column] ?? "{}";
}

/**
 * 把一个 SQLite 文本值转成「要交给 pg 的 JSONB 值」。
 * - 空串 / null → null（由调用方决定是否替换成 JSON_EMPTY）
 * - 合法 JSON → 解析后的对象/数组/标量
 * - 非法 JSON → 原文包成 JSON 字符串（**不丢数据**：宁可留下一个字符串标量，
 *   也不静默丢掉一行——丢失不可见，格式错误可见）
 */
export function toJsonbValue(raw) {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

/** 列出某表的列（顺序即 COPY 列序）。 */
function sqliteColumns(sqliteFile, table, { exec = execFileSync } = {}) {
  const out = exec(resolveSqlite3(), ["-json", sqliteFile, `PRAGMA table_info(${table});`], { encoding: "utf8" });
  const rows = JSON.parse(out || "[]");
  return rows.map((r) => r.name);
}

/**
 * 以 `sqlite3 -json` 读出整表（对象数组）。
 *
 * 2026-12-19 实测：手写 CSV 解析在同一批数据上会让列错位——`task_ledger.file_whitelist`
 * 被 `json_valid()` 判定 0 行非法，但装进 PG 时 PG 报 `22P02 invalid input syntax for
 * type json`，说明送到 $8 的根本不是那一列。CSV 的引号/逗号逃逸边界是自己重实现的
 * 规范，易错且难测。`sqlite3 -json` 由 SQLite 自己序列化，字段边界不可能错位；
 * 9.5MB/1316 行、~40MB/8.7 万事件的规模完全在内存预算内。
 */
function dumpRowsJson(sqliteFile, table, { exec = execFileSync } = {}) {
  const out = exec(resolveSqlite3(), ["-json", sqliteFile, `SELECT * FROM ${table};`], {
    encoding: "utf8",
    maxBuffer: 1 << 30, // 1GB：task_events 全量 JSON 约 40MB，留足余量
  });
  const text = (out ?? "").trim();
  return text ? JSON.parse(text) : [];
}

/**
 * 构造一行的 pg 参数值（入参已是 sqlite3 -json 解析出的对象）。
 *
 * ⚠ JSONB 列 **必须传 JSON 字符串**，不能传 JS 对象/数组：
 * node-postgres 对 JS 数组用的是 PostgreSQL **数组**序列化（`{"a","b"}`），
 * 而 jsonb 列要求 JSON 语法（`["a","b"]`）——实测报
 * `22P02 invalid input syntax for type json ... {"a",...}`，且这个错误
 * 只在**数组**值上出现（对象 `{}` 的序列化恰好与 JSON 同形），所以极易误诊。
 * 统一 `JSON.stringify` 后交给 PG 解析，两种形状都正确。
 *
 * `pgTypes`（可选）：列名 → PG 侧 data_type（bigint/integer/…）。给了就按**真实
 * 列类型**把实数取整：SQLite 的动态类型把毫秒时间戳存成了 REAL
 * （实测 `task_ledger.updated_at = 1797455235143.6318`，浮点表示误差），
 * 进 BIGINT 会 `22P02`。取整对时间戳语义无影响（小数部分不是真数据）。
 */
export function rowValues(table, columns, obj, pgTypes = null, pgNullable = null) {
  const jsonCols = new Set(JSON_COLUMNS[table] ?? []);
  return columns.map((col) => {
    const raw = obj[col];
    const key = `${table}.${col}`;
    const pgType = pgTypes?.get?.(key) ?? null;
    const isJson = jsonCols.has(col) || pgType === "jsonb";
    if (isJson) {
      // 空串/缺列 → 列的自然空值；字面量 JSON `null`（raw === "null"）是合法
      // JSON 标量，必须原样落 JSONB null——不能和「空」混为一谈（toJsonbValue
      // 对两者都返回 null，直接用它会把显式 null 静默改写成 {} / []）。
      const text = raw === null || raw === undefined ? "" : String(raw).trim();
      if (!text) return JSON.stringify(JSON.parse(jsonEmptyFor(table, col)));
      let value;
      try { value = JSON.parse(text); } catch { value = String(raw); }
      return JSON.stringify(value);
    }
    if (raw === null || raw === undefined) return null;
    if (raw === "") {
      // TEXT 的空串是合法值（原样保留，否则逐字段对拍永远差一位）；非文本列才折 NULL，
      // NOT NULL 非文本列保留空串交给 PG 报错（不把坏数据悄悄改成 NULL 约束错）。
      if (isTextType(pgType)) return "";
      if (pgNullable && pgNullable.get(key) === false) return "";
      return null;
    }
    if (pgType === "boolean") {
      // SQLite 用 0/1 存布尔；PG 的 boolean 列只接受 true/false（或布尔字面量文本）。
      // 显式归一，坏值原样交给 PG 报错（不悄悄折 false）。
      if (raw === true || raw === false) return raw;
      const s = String(raw).trim().toLowerCase();
      if (s === "1" || s === "true" || s === "t" || s === "yes" || s === "on") return true;
      if (s === "0" || s === "false" || s === "f" || s === "no" || s === "off") return false;
      return raw;
    }
    if (pgType && INT_PG_TYPES.has(pgType)) {
      const n = Number(raw);
      // 非数值原样交给 PG 报错（别把真实坏数据悄悄改掉）；是数值就取整。
      if (Number.isFinite(n)) return String(Math.round(n));
    }
    return raw;
  });
}

/** PG 的整数类型：这些列不接受小数。 */
export const INT_PG_TYPES = new Set(["bigint", "integer", "smallint"]);

/**
 * BIGSERIAL 序列修复要落的值：**至少为 1**。
 *
 * PG 序列默认 MINVALUE=1，`setval(seq, 0, true)` 会直接报
 * `setval: value 0 is out of bounds for sequence ...`——而 SQLite 的
 * `INTEGER PRIMARY KEY` 允许显式 0/负数（动态类型没有序列概念）。
 * 空表（MAX(id) 为 NULL）与 max<1 一律落 1：下一次 nextval 从 2 起，
 * 不与已灌入的 0/负 id 撞 PK。
 */
export function serialSetvalValue(maxId) {
  if (maxId === null || maxId === undefined || maxId === "") return 1;
  const n = Number(maxId);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.floor(n);
}

// ── 对拍（--verify）：判据「每库迁移后行数一致 + 抽 100 行逐字段一致」 ──────────

/**
 * 一行一个 SQLite 源值在 PG 侧的**应有形态**。
 *
 * 故意走 `rowValues` 而不是另抄一份归一逻辑：对拍口径必须与导入口径同源，
 * 否则两边各自演化，「对拍绿」就变成验证自己（verification-chain 断在判事环前）。
 */
export function expectedPgValue(table, col, raw, pgType = null, pgNullable = true) {
  const key = `${table}.${col}`;
  const [param] = rowValues(
    table,
    [col],
    { [col]: raw },
    new Map([[key, pgType]]),
    new Map([[key, pgNullable]]),
  );
  if (param === null || param === undefined) return null;
  if (pgType === "jsonb" || (JSON_COLUMNS[table] ?? []).includes(col)) {
    return typeof param === "string" ? JSON.parse(param) : param;
  }
  if (pgType && INT_PG_TYPES.has(pgType)) {
    // 空串在导入侧交给 PG 报错（非文本 NOT NULL）；这里原样返回，不假装是 0。
    if (String(param).trim() === "") return param;
    const n = Number(param);
    return Number.isFinite(n) ? n : param;
  }
  return param;
}

/** PG 驱动返回的值 → 可比较形态（BIGINT 是字符串；JSONB 已解析为 JS 值）。 */
export function actualPgValue(val, pgType = null) {
  if (pgType && INT_PG_TYPES.has(pgType)) {
    return val === null || val === undefined ? null : Number(val);
  }
  return val === undefined ? null : val;
}

/**
 * 单表对拍（纯函数，不连库）：SQLite 源行 vs PG 落库行。
 *
 * 返回 `{ table, expectedRows, actualRows, compared, mismatches }`：
 *   · 行数不一致 → kind=row_count（即使抽样行都对，行数差也必须判红）
 *   · PG 没有主键元数据 → kind=missing_pk（有源行却 compared=0 不能算绿：
 *     无主键就无法按主键对齐抽样字段，静默返回 0 mismatch 会让 --verify 假绿）
 *   · 主键在 PG 缺失 → kind=missing_row
 *   · 字段不一致 → kind=field（column / key / expected / actual，具名到行与列）
 * 抽样按主键排序取前 sampleSize（默认 100，与 proposal 的「抽 100 行」一致）。
 */
export function compareTable(
  table,
  columns,
  srcRows,
  dstRows,
  pkCols,
  columnInfo,
  { sampleSize = 100 } = {},
) {
  const types = columnInfo?.types ?? new Map();
  const nullable = columnInfo?.nullable ?? new Map();
  const mismatches = [];
  if (srcRows.length !== dstRows.length) {
    mismatches.push({
      kind: "row_count",
      column: null,
      key: null,
      expected: srcRows.length,
      actual: dstRows.length,
    });
  }
  const pk = (pkCols ?? []).filter(Boolean);
  let compared = 0;
  if (!pk.length && srcRows.length > 0) {
    // PG 侧读不到主键（表漏建 PK / information_schema 查询失效）：不抽样就报绿
    // 等于「验证链走不到判事的一环」——必须判红并点名。
    mismatches.push({ kind: "missing_pk", column: null, key: null, expected: "primary key", actual: "none" });
  }
  if (pk.length) {
    const keyOf = (r) => JSON.stringify(pk.map((c) => String(r[c])));
    const dstByKey = new Map(dstRows.map((r) => [keyOf(r), r]));
    const sorted = [...srcRows].sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0));
    const sample = sorted.slice(0, sampleSize);
    for (const src of sample) {
      const key = keyOf(src);
      const got = dstByKey.get(key);
      if (!got) {
        mismatches.push({ kind: "missing_row", column: null, key, expected: "present", actual: "missing" });
        continue;
      }
      for (const col of columns) {
        const pgType = types.get(`${table}.${col}`) ?? null;
        const pgNull = nullable.get(`${table}.${col}`) ?? true;
        const expected = expectedPgValue(table, col, src[col], pgType, pgNull);
        const actual = actualPgValue(got[col], pgType);
        if (!isDeepStrictEqual(actual, expected)) {
          mismatches.push({ kind: "field", column: col, key, expected, actual });
        }
      }
      compared += 1;
    }
  }
  return { table, expectedRows: srcRows.length, actualRows: dstRows.length, compared, mismatches };
}

/** 一条不一致的可读判词（table.column @ 主键）。 */
export function formatMismatch(table, m) {
  if (m.kind === "row_count") return `${table}: 行数不一致（sqlite=${m.expected} pg=${m.actual}）`;
  if (m.kind === "missing_row") return `${table}: 缺主键 ${m.key} 的行`;
  if (m.kind === "missing_table") return `${table}: PG 无此表`;
  if (m.kind === "missing_pk") return `${table}: PG 无主键，无法按主键对拍（抽样字段未比对）`;
  return `${table}.${m.column} @ ${m.key}: expected ${JSON.stringify(m.expected)}，actual ${JSON.stringify(m.actual)}`;
}

// 外键依赖（与 tide-pg-migrate.sql 的 FK 一一对应）：子表的这些列必须指向父表。
// 2026-12-19 实测：SQLite 侧本来就有孤儿行（track_claims.task_id 指向不存在的
// task_ledger 行——历史残留，SQLite 未开 foreign_keys 时写进来的）。导入前用
// 反连接把它们筛出来、具名上报、跳过，而不是靠捕获外键异常逐行重试：
// 逐行重试在 8.7 万行上会把内存打爆（实测 node 崩溃）。
export const FK_DEPS = Object.freeze({
  task_claims: [["task_id", "task_ledger", "task_id"]],
  task_events: [["task_id", "task_ledger", "task_id"]],
  task_ledger: [["wave_id", "wave_ledger", "wave_id"]],
  wave_claims: [["wave_id", "wave_ledger", "wave_id"]],
  wave_clusters: [["wave_id", "wave_ledger", "wave_id"]],
  wave_escalations: [["wave_id", "wave_ledger", "wave_id"]],
  wave_reviews: [["wave_id", "wave_ledger", "wave_id"]],
});

/**
 * 外键反查：`TRUNCATE TABLE <table> RESTART IDENTITY CASCADE` 会连带清空的表
 * （不含 table 自己；按 FK_DEPS 的反向边做传递闭包）。
 *
 * 2026-12-25 实测（真 PG 集群）：`TRUNCATE task_ledger RESTART IDENTITY CASCADE`
 * 会把 task_claims / task_events 一并清空——PG 的 CASCADE 递归截断所有外键引用
 * 被截断表的子表。选择性 `--tables task_ledger --truncate` 若放行，清单外的
 * task_events 会被静默清空且不再重灌：这是丢数据，不是「只重导一张表」。
 */
export function cascadeTargets(table, deps = FK_DEPS) {
  const children = new Map();
  for (const [child, refs] of Object.entries(deps)) {
    for (const [, parent] of refs) {
      if (!children.has(parent)) children.set(parent, new Set());
      children.get(parent).add(child);
    }
  }
  const out = new Set();
  const stack = [...(children.get(table) ?? [])];
  while (stack.length) {
    const t = stack.pop();
    if (out.has(t) || t === table) continue;
    out.add(t);
    for (const c of children.get(t) ?? []) if (!out.has(c) && c !== table) stack.push(c);
  }
  return out;
}

/**
 * 选择性导入（--tables）下 `--truncate` 的 CASCADE 风险清单：
 * 返回 `[{ table, cascades: [清单外的子表…] }]`（按表名排序）；无风险返回 []。
 */
export function truncateCascadeHazards(importedTables, deps = FK_DEPS) {
  const set = new Set(importedTables ?? []);
  const hazards = [];
  for (const table of [...set].sort()) {
    const outside = [...cascadeTargets(table, deps)].filter((t) => !set.has(t)).sort();
    if (outside.length) hazards.push({ table, cascades: outside });
  }
  return hazards;
}

/** 一条 CASCADE 风险判词。 */
export function formatCascadeHazard(h) {
  return `--truncate ${h.table} 会顺着外键 CASCADE 清空清单外的表: ${h.cascades.join(", ")}`;
}

/**
 * 父表里已有的键集合（从已灌入的 PG 侧读，确保是「真的进去了」。
 */
async function existingKeys(pg, table, column) {
  const r = await pg.query(`SELECT ${column} FROM ${table}`);
  return new Set(r.rows.map((x) => String(x[column])));
}

/**
 * 本表的外键依赖里，父表**不在本次导入清单**中的那些。
 *
 * `--tables task_events` 单独导子表时，task_ledger 不在清单里；孤儿过滤仍必须
 * 从 PG 侧预读父键——否则 `filterOrphans` 拿到 keys=null 会把孤儿全部放行，
 * 撞上 PG 外键 23503 让整批导入失败（源 SQLite 本来就允许孤儿行存在）。
 */
export function externalParentDeps(table, importedTables) {
  const set = importedTables instanceof Set ? importedTables : new Set(importedTables ?? []);
  return (FK_DEPS[table] ?? []).filter(([, parent]) => !set.has(parent));
}

/** 按外键依赖过滤：返回 {kept, orphans}（orphans 具名，含缺的父键）。入参是对象行。 */
export function filterOrphans(table, columns, rows, parentKeys) {
  const deps = FK_DEPS[table] ?? [];
  if (deps.length === 0) return { kept: rows, orphans: [] };
  const checks = deps.map(([col, parent, parentCol]) => ({
    col,
    parent,
    parentCol,
    keys: parentKeys.get(`${parent}.${parentCol}`) ?? null,
  })).filter((c) => columns.includes(c.col));
  const kept = [];
  const orphans = [];
  for (const r of rows) {
    const missing = checks.find((c) => {
      const v = r[c.col];
      // NULL 外键是合法（可空列）；空串在 PG 里落 NULL，同样放行。
      if (v === null || v === undefined || v === "") return false;
      // 父表没导入过（keys=null）：不做判断，交给数据库自己报——静默放行比误杀好。
      if (!c.keys) return false;
      return !c.keys.has(String(v));
    });
    if (missing) {
      orphans.push({ key: r[missing.col], column: missing.col, parent: `${missing.parent}.${missing.parentCol}` });
    } else kept.push(r);
  }
  return { kept, orphans };
}

/**
 * `--verify` / 导入前的 PG 列元数据：
 *   · types / nullable：`table.column` → data_type / is_nullable（rowValues 与对拍用）
 *   · columns：table → Map<col, { nullable, hasDefault }>（preflightSchema 用）
 */
async function pgColumnInfo(pg) {
  const r = await pg.query(
    `SELECT table_name, column_name, data_type, is_nullable, column_default
       FROM information_schema.columns WHERE table_schema='public'`,
  );
  const types = new Map();
  const nullable = new Map();
  const columns = new Map();
  for (const row of r.rows) {
    const key = `${row.table_name}.${row.column_name}`;
    const isNullable = row.is_nullable === "YES";
    const hasDefault = row.column_default !== null && row.column_default !== undefined;
    types.set(key, row.data_type);
    nullable.set(key, isNullable);
    if (!columns.has(row.table_name)) columns.set(row.table_name, new Map());
    columns.get(row.table_name).set(row.column_name, { nullable: isNullable, hasDefault });
  }
  return { types, nullable, columns };
}

/**
 * 导入前全量 schema 预检（纯函数）：在写第一行、乃至 `--truncate` 清表**之前**，
 * 把 SQLite 源表与 PG 目标 schema 的错位一次性具名报出来。
 *
 * 为什么必须前置（2026-12-24 真实库 `~/.facet/tide.db` 实测）：
 *   · `task_ledger` 多一列 `offered_at`（PG 迁移 SQL 还没有这一列）；
 *   · `tide_eval_v2_snapshots` / `tide_retro_snapshots` / `tide_session_closings`
 *     三张表在 PG 迁移 SQL 里还没建。
 * 旧流程会先把 `wave_ledger` 灌完（2.2 万行）再在 `task_ledger` 上撞 42703 报错退出——
 * PG 停在半灌状态，且 `--truncate` 已经先清了表，既不原子也看不出完整缺口。
 * 预检把这类错位变成「一行不写、一次性点名全部缺口」。
 *
 * 判据：
 *   · missing_table：SQLite 有表、PG 没有 → 阻断（INSERT 必撞 42P01）。
 *   · sqlite_only_column：SQLite 有列、PG 没有 → 阻断（INSERT 必撞 42703；
 *     不许在导入器里静默丢列——丢列就是丢数据，要么迁移 SQL 补列，要么显式决策）。
 *   · pg_not_null_without_default：PG 有列、SQLite 没有，且 NOT NULL 无默认值 → 阻断
 *     （INSERT 不写它必撞 23502）。
 *   · pg_only_column：PG 有列、SQLite 没有，可空或有默认值 → 仅告警（PG 自行填值）。
 *
 * 入参：tables（要导入的表清单）、sqliteColumns（Map<table, string[]>）、
 * pgColumns（Map<table, Map<col, {nullable, hasDefault}>>，来自 pgColumnInfo）。
 */
export function preflightSchema(tables, sqliteColumns, pgColumns) {
  const problems = [];
  const warnings = [];
  for (const table of tables) {
    const src = sqliteColumns.get(table);
    // SQLite 源无表（键缺失或 PRAGMA table_info 零列）：单独判 missing_source_table。
    // 旧行为把空列集当「SQLite 没有这些列」逐列刷 pg_not_null_without_default（误诊），
    // 若 PG 列全可空/有默认还会放行到 dumpRowsJson 才抛 no such table。
    if (!Array.isArray(src) || src.length === 0) {
      problems.push({
        kind: "missing_source_table",
        table,
        column: null,
        detail: `SQLite 源无表 ${table}（源库没有这张表，或 --tables 表名拼错）`,
      });
      continue;
    }
    const dst = pgColumns?.get?.(table);
    if (!dst) {
      problems.push({
        kind: "missing_table",
        table,
        column: null,
        detail: `PG 无表 ${table}（迁移 SQL 缺这张表）`,
      });
      continue;
    }
    const srcSet = new Set(src);
    for (const col of src) {
      if (!dst.has(col)) {
        problems.push({
          kind: "sqlite_only_column",
          table,
          column: col,
          detail: `PG 表 ${table} 无列 ${col}（SQLite 有；迁移 SQL 缺这一列，或在导入器外显式决策丢弃）`,
        });
      }
    }
    for (const [col, meta] of dst) {
      if (srcSet.has(col)) continue;
      if (meta.nullable === false && !meta.hasDefault) {
        problems.push({
          kind: "pg_not_null_without_default",
          table,
          column: col,
          detail: `PG 列 ${table}.${col} NOT NULL 且无默认值，SQLite 源没有这一列（INSERT 会撞 23502）`,
        });
      } else {
        warnings.push({
          kind: "pg_only_column",
          table,
          column: col,
          detail: `PG 列 ${table}.${col} 在 SQLite 源不存在（PG 用${meta.hasDefault ? "默认值" : "NULL"}填充）`,
        });
      }
    }
  }
  return { ok: problems.length === 0, problems, warnings };
}

/** 一条预检判词（table[.column]: kind — detail）。 */
export function formatPreflightProblem(p) {
  return `${p.table}${p.column ? `.${p.column}` : ""}: ${p.kind} — ${p.detail}`;
}

/**
 * PG 侧每张表的主键列（按 ordinal_position 排序）——对拍样本按主键对齐，
 * 从 PG 的约束里读而不是在脚本里硬编码 23 张表的主键（硬编码会漏新表）。
 */
async function pgPrimaryKeys(pg) {
  const r = await pg.query(
    `SELECT tc.table_name, kcu.column_name
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON tc.constraint_name = kcu.constraint_name
        AND tc.table_schema = kcu.table_schema
      WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = 'public'
      ORDER BY tc.table_name, kcu.ordinal_position`,
  );
  const out = new Map();
  for (const row of r.rows) {
    if (!out.has(row.table_name)) out.set(row.table_name, []);
    out.get(row.table_name).push(row.column_name);
  }
  return out;
}

/**
 * 对拍用的外键父键集合：从 **PG 侧**读全部 FK 父表键（与导入同源——孤儿判断
 * 必须以「父表真的落进去了什么」为准，不是 SQLite 源里的形状）。
 * 父表不存在时记 null：filterOrphans 对 null 放行，不把整表误判成孤儿。
 */
async function pgParentKeySets(client) {
  const sets = new Map();
  for (const deps of Object.values(FK_DEPS)) {
    for (const [, parent, parentCol] of deps) {
      const key = `${parent}.${parentCol}`;
      if (sets.has(key)) continue;
      try {
        sets.set(key, await existingKeys(client, parent, parentCol));
      } catch {
        sets.set(key, null);
      }
    }
  }
  return sets;
}

/**
 * `--verify`：逐表对拍 SQLite 源库与 PG 落库（行数 + 抽样 ≤sampleSize 行逐字段）。
 * 只读两边库（不写 SQLite / PG）；被剔除的孤儿明细落 /tmp 供核对。返回退出码：0 全一致 / 1 有不一致。
 */
async function verifyAll({ client, sqliteFile, tables, pgTypes, pgNullable, sampleSize }) {
  const pks = await pgPrimaryKeys(client);
  const parentKeys = await pgParentKeySets(client);
  const knownTables = new Set([...pgTypes.keys()].map((k) => k.slice(0, k.indexOf("."))));
  let compared = 0;
  let mismatchTotal = 0;
  for (const table of tables) {
    if (!knownTables.has(table)) {
      mismatchTotal += 1;
      console.log(formatMismatch(table, { kind: "missing_table" }));
      continue;
    }
    const columns = sqliteColumns(sqliteFile, table);
    const srcRows = dumpRowsJson(sqliteFile, table);
    // 与 import 同口径：外键孤儿在导入时被具名跳过，对拍必须剔除同一批孤儿，
    // 否则真实库（SQLite 未开 foreign_keys，本就允许孤儿行）的 --verify 恒红：
    // 行数永远差 orphan 数。剔除数量具名打印，不静默。
    const { kept, orphans } = filterOrphans(table, columns, srcRows, parentKeys);
    if (orphans.length) {
      // 日志里点名了明细路径就必须真的写出来（verify 单独跑时 /tmp 里未必有 import 留下的文件）。
      writeFileSync(`/tmp/pg-import-orphans-${table}.json`, JSON.stringify(orphans, null, 1));
      console.log(`[verify] ${table}: ${orphans.length} orphan row(s) excluded (import skips them; detail /tmp/pg-import-orphans-${table}.json)`);
    }
    const dstRows = (await client.query(`SELECT * FROM "${table}"`)).rows;
    const res = compareTable(
      table,
      columns,
      kept,
      dstRows,
      pks.get(table) ?? null,
      { types: pgTypes, nullable: pgNullable },
      { sampleSize },
    );
    compared += res.compared;
    mismatchTotal += res.mismatches.length;
    console.log(`[verify] ${table}: ${res.compared} row(s) compared, ${res.mismatches.length} mismatch(es)`);
    for (const m of res.mismatches.slice(0, 20)) console.log(`  ${formatMismatch(table, m)}`);
    if (res.mismatches.length > 20) console.log(`  … 还有 ${res.mismatches.length - 20} 条不一致`);
  }
  console.log(
    `[verify] ${mismatchTotal ? "FAILED" : "OK"}: ${tables.length} table(s), ${compared} row(s) compared, ${mismatchTotal} mismatch(es)`,
  );
  return mismatchTotal ? 1 : 0;
}

async function importTable({ pg, sqliteFile, table, truncate, parentKeys, pgTypes, pgNullable, columns: givenColumns = null }) {
  const columns = givenColumns ?? sqliteColumns(sqliteFile, table);
  const allRows = dumpRowsJson(sqliteFile, table);
  if (truncate) await pg.query(`TRUNCATE TABLE ${table} RESTART IDENTITY CASCADE`);
  if (allRows.length === 0) return { table, rows: 0, orphans: 0 };

  const { kept: rows, orphans } = filterOrphans(table, columns, allRows, parentKeys ?? new Map());
  if (orphans.length) {
    writeFileSync(`/tmp/pg-import-orphans-${table}.json`, JSON.stringify(orphans, null, 1));
    console.warn(`sqlite-to-pg-import: ⚠ ${table}: ${orphans.length} 行外键孤儿（源数据本就如此，已跳过；明细 /tmp/pg-import-orphans-${table}.json）`);
    console.warn(`  例: ${orphans.slice(0, 3).map((o) => `${o.column}=${o.key} 缺 ${o.parent}`).join(" | ")}`);
  }
  if (rows.length === 0) return { table, rows: 0, orphans: orphans.length };

  // JSONB 列前置体检：把坏值具名报出来（哪一行、哪一列、值长什么样），但**不丢行**——
  // rowValues 会把它包成 JSON 字符串标量（jsonb_typeof=string）落库；丢一行不可见，
  // 留一个字符串标量可见。行数对拍因此保持精确一致。
  const jsonCols = JSON_COLUMNS[table] ?? [];
  const jsonBad = [];
  if (jsonCols.length) {
    for (const r of rows) {
      const hit = jsonCols.find((c) => {
        const raw = r[c];
        if (raw === null || raw === undefined) return false;
        const s = String(raw).trim();
        if (!s) return false;
        try { JSON.parse(s); return false; } catch { return true; }
      });
      if (hit) {
        const keyCol = ["task_id", "wave_id", "id", "change_id"].find((c) => c in r) ?? columns[0];
        jsonBad.push({ key: r[keyCol], column: hit, value: String(r[hit]).slice(0, 200) });
      }
    }
  }
  if (jsonBad.length) {
    writeFileSync(`/tmp/pg-import-badjson-${table}.json`, JSON.stringify(jsonBad, null, 1));
    console.warn(`sqlite-to-pg-import: ⚠ ${table}: ${jsonBad.length} 行 JSON 列不是合法 JSON（保留为 JSON 字符串标量，明细 /tmp/pg-import-badjson-${table}.json）`);
    for (const b of jsonBad.slice(0, 5)) console.warn(`  ${b.key}  ${b.column}=${b.value}`);
  }

  const insertRows = rows;

  // 批量 INSERT（每批按参数上限 60000 切）。
  const batchSize = Math.max(1, Math.floor(60000 / columns.length));
  const colList = columns.map((c) => `"${c}"`).join(",");
  let inserted = 0;
  for (let start = 0; start < insertRows.length; start += batchSize) {
    const chunk = insertRows.slice(start, start + batchSize);
    const params = [];
    const tuples = chunk.map((r) => {
      const vals = rowValues(table, columns, r, pgTypes, pgNullable);
      const holders = vals.map((v) => { params.push(v); return `$${params.length}`; });
      return `(${holders.join(",")})`;
    });
    await pg.query(`INSERT INTO ${table} (${colList}) VALUES ${tuples.join(",")}`, params);
    inserted += chunk.length;
  }
  // BIGSERIAL 序列对齐（id 是显式灌入的，序列还停在 1 —— 不修则下一次 INSERT 撞 PK）。
  // MAX(id) 先在 JS 侧归一（serialSetvalValue）再作为参数交给 setval：SQLite 允许 id=0，
  // 直接 setval(seq, 0, true) 会被 PG 的 MINVALUE=1 拒掉。
  const hasSerial = columns.includes("id");
  if (hasSerial) {
    const maxRes = await pg.query(`SELECT MAX(id) AS max_id FROM ${table}`);
    await pg.query(`SELECT setval(pg_get_serial_sequence('${table}','id'), $1, true)`, [
      serialSetvalValue(maxRes.rows?.[0]?.max_id),
    ]);
  }
  return { table, rows: inserted, orphans: orphans.length };
}

export async function main(argv = process.argv.slice(2)) {
  // 两种写法都收：`--pg=url` 与 `--pg url`。PG URL 里常带 `=`（query 参数），
  // 所以 `--pg=` 分支必须只切第一个 `=`。
  const argOf = (name, dflt = null) => {
    const eq = argv.find((a) => a.startsWith(`--${name}=`));
    if (eq) return eq.slice(name.length + 3);
    const idx = argv.indexOf(`--${name}`);
    if (idx !== -1 && argv[idx + 1] && !argv[idx + 1].startsWith("--")) return argv[idx + 1];
    return dflt;
  };
  const sqliteFile = argOf("sqlite", path.join(os.homedir(), ".facet", "tide.db"));
  const pgUrl = argOf("pg") || process.env.DAAS_DATABASE_URL || process.env.PG_DATABASE_URL;
  const dryRun = argv.includes("--dry-run");
  const truncate = argv.includes("--truncate");
  const verify = argv.includes("--verify");
  const sampleSize = Math.max(1, Number(argOf("sample", "100")) || 100);
  const only = argOf("tables");
  if (!pgUrl && !dryRun) {
    console.error("sqlite-to-pg-import: 缺 --pg <url>（或 DAAS_DATABASE_URL）");
    return 2;
  }
  if (verify && dryRun) {
    console.error("sqlite-to-pg-import: --verify 与 --dry-run 互斥（前者要连 PG 对拍，后者不连 PG）");
    return 2;
  }
  // 外键拓扑序（PG schema 的 FK 关系，见 tide-pg-migrate.sql）：
  //   wave_ledger → task_ledger → {task_claims, task_events}
  //   wave_ledger → {wave_claims, wave_clusters, wave_escalations, wave_reviews}
  // 父表必须先灌完，否则子表全撞 23503。不在图里的表（session_budget /
  // role_sessions / pool_* / flotilla_sessions）无外键，追加在末尾。
  const FK_ORDER = [
    "wave_ledger",
    "task_ledger",
    "task_claims",
    "task_events",
    "wave_claims",
    "wave_clusters",
    "wave_escalations",
    "wave_reviews",
  ];
  // 表清单：默认取 SQLite 里真实存在的表（排除 sqlite_ 内部表），不再硬编码——
  // 硬编码清单会漏掉 task_claims / session_budget / role_sessions / pool_* 这些
  // 后加的表（实测首次 dry-run 就漏了 5 张，共 1.5 万行）。
  const discovered = only
    ? parseTableList(only)
    : execFileSync(resolveSqlite3(), [sqliteFile,
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;"],
    { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  const allTables = [
    ...FK_ORDER.filter((t) => discovered.includes(t)),
    ...discovered.filter((t) => !FK_ORDER.includes(t)),
  ];

  const pg = require("pg");
  const results = [];
  // 父表键缓存：导入子表前先从 **PG 侧**读父表已有键（不是从 SQLite 读——必须
  // 反映「真的进去了」的那一组），用于反连接过滤孤儿。
  const parentKeys = new Map();
  let client = null;
  let pgTypes = null;
  let pgNullable = null;
  let pgColumns = null;
  try {
    // --dry-run 只统计 SQLite 行数：不连 PG、不要求 --pg（PG 不可达也能先看清单）。
    if (!dryRun) {
      client = new pg.Client({ connectionString: pgUrl });
      await client.connect();
      ({ types: pgTypes, nullable: pgNullable, columns: pgColumns } = await pgColumnInfo(client));
    }
    // --verify 只读对拍：不写 PG（不看 --truncate），返回 0/1 作为判词。
    if (verify) {
      return await verifyAll({ client, sqliteFile, tables: allTables, pgTypes, pgNullable, sampleSize });
    }
    if (dryRun) {
      for (const table of allTables) {
        const n = execFileSync(resolveSqlite3(), [sqliteFile, `SELECT COUNT(*) FROM ${table};`], { encoding: "utf8" }).trim();
        results.push({ table, rows: Number(n), dryRun: true });
      }
    } else {
      // ① schema 预检（写第一行 / TRUNCATE 之前）：错位一次性点名，一行不写就失败。
      //    真库实测（2026-12-24）：task_ledger 多 offered_at、三张 tide_* 表 PG 未建——
      //    不预检的话会先灌完 wave_ledger 2.2 万行才撞 42703，且 TRUNCATE 已先清表。
      const sqliteColsByTable = new Map();
      for (const table of allTables) sqliteColsByTable.set(table, sqliteColumns(sqliteFile, table));
      const preflight = preflightSchema(allTables, sqliteColsByTable, pgColumns);
      for (const w of preflight.warnings) {
        console.warn(`sqlite-to-pg-import: ⚠ ${formatPreflightProblem(w)}`);
      }
      if (!preflight.ok) {
        for (const p of preflight.problems) {
          console.error(`sqlite-to-pg-import: ✗ ${formatPreflightProblem(p)}`);
        }
        console.error(
          `sqlite-to-pg-import: schema 预检失败（${preflight.problems.length} 项）——未写 PG（不 TRUNCATE、不 INSERT）；先补迁移 SQL 再导`,
        );
        return 1;
      }
      // ② --truncate 的 CASCADE 预检（同样一行不写）：PG 的 TRUNCATE ... CASCADE
      //    会递归清空外键引用父表的子表；`--tables task_ledger --truncate` 若放行，
      //    清单外的 task_events 会被清空且不再重灌（静默丢数据）。全量 --truncate 同样要查：
      //    SQLite 源可能是缺 FK 子表的老库（如没 task_claims），清父表会连带清掉 PG 里
      //    清单外那张有数据的子表且不再重灌。
      if (truncate) {
        const hazards = truncateCascadeHazards(allTables);
        if (hazards.length) {
          for (const h of hazards) {
            console.error(`sqlite-to-pg-import: ✗ ${formatCascadeHazard(h)}`);
          }
          console.error(
            `sqlite-to-pg-import: ${only ? "选择性" : "全量"} --truncate 已阻断（${hazards.length} 项）——未写 PG；把受影响子表一并写进 --tables，或去掉 --truncate`,
          );
          return 1;
        }
      }
      // ③ 全量导入包在单个事务里：任何一张表失败 → ROLLBACK，PG 回到导入前状态
      //    （含 --truncate 的清表与已灌入的前序表；序列 setval 不回滚，但只前进不撞 PK）。
      await client.query("BEGIN");
      try {
        for (const table of allTables) {
          const cols = sqliteColsByTable.get(table);
          // 父表不在本次清单里（--tables 只导子表）→ 先从 PG 侧读父键，孤儿过滤才有依据。
          for (const [col, parent, parentCol] of externalParentDeps(table, allTables)) {
            if (!cols.includes(col)) continue;
            const key = `${parent}.${parentCol}`;
            if (!parentKeys.has(key)) parentKeys.set(key, await existingKeys(client, parent, parentCol));
          }
          results.push(await importTable({ pg: client, sqliteFile, table, truncate, parentKeys, pgTypes, pgNullable, columns: cols }));
          // 灌完就读出该表的主键候选，供子表使用
          for (const pkCol of ["wave_id", "task_id"]) {
            if (cols.includes(pkCol)) {
              const key = `${table}.${pkCol}`;
              if (!parentKeys.has(key)) parentKeys.set(key, await existingKeys(client, table, pkCol));
            }
          }
        }
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      }
    }
  } finally {
    if (client) await client.end().catch(() => {});
  }
  for (const r of results) {
    console.log(`${r.dryRun ? "[dry-run] " : ""}${r.table}: ${r.rows} row(s)${r.orphans ? `  (${r.orphans} orphan(s) skipped)` : ""}`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then((rc) => process.exit(rc)).catch((e) => { console.error(e); process.exit(1); });
}
