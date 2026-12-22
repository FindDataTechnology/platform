// Platform PG 方言归一化契约：SQLite 隐式 rowid → PG ctid；instr → position。
//
// 线上现象：db.js 的 ORDER BY ..., rowid DESC / EXISTS later.rowid 比较在 PG 报
// `column later.rowid does not exist`。归一化层把裸/别名 rowid 翻成物理 ctid，
// 供 ORDER BY 并列打破与只读比较使用（不作为业务主键）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeSqlForPg } from "../lib/platform-store.js";

test("裸 rowid 与别名 rowid 都改写为 ctid", () => {
  const sql =
    "SELECT id FROM resources WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?";
  assert.equal(
    normalizeSqlForPg(sql),
    "SELECT id FROM resources WHERE session_id = ? ORDER BY created_at DESC, ctid DESC LIMIT ?",
  );

  const aliased =
    "DELETE FROM chart_point_revisions WHERE EXISTS (SELECT 1 FROM chart_point_revisions later " +
    "WHERE later.binding_id = chart_point_revisions.binding_id AND later.rowid > chart_point_revisions.rowid)";
  assert.equal(
    normalizeSqlForPg(aliased),
    "DELETE FROM chart_point_revisions WHERE EXISTS (SELECT 1 FROM chart_point_revisions later " +
      "WHERE later.binding_id = chart_point_revisions.binding_id AND later.ctid > chart_point_revisions.ctid)",
  );
});

test("instr(needle, haystack) 改写为 position(needle in haystack)", () => {
  const sql = "SELECT id FROM t WHERE instr(title, 'x') > 0";
  assert.equal(
    normalizeSqlForPg(sql),
    "SELECT id FROM t WHERE position('x' in title) > 0",
  );
});

test("instr 的 needle 是 CAST 表达式时仍翻成 position(CAST(...) in haystack)", () => {
  const sql =
    "SELECT id FROM t WHERE instr(audience, CAST(@subject AS TEXT)) > 0";
  assert.equal(
    normalizeSqlForPg(sql),
    "SELECT id FROM t WHERE position(CAST(@subject AS TEXT) in audience) > 0",
  );
});

test("整份基线 migrate.sql 归一化后字节不变（DDL 无 rowid/instr）", () => {
  const sql = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "platform-pg-migrate.sql"),
    "utf8",
  );
  assert.equal(normalizeSqlForPg(sql), sql);
});
