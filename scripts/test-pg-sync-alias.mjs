// pg-sync 桥：camelCase 列别名必须加双引号，避免 PG 折叠成小写后
// SQLite 风格读者拿不到 row.configJson（initCatalog JSON.parse 崩溃根因）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { quoteCamelAliases } from "../lib/pg-sync.js";

test("camelCase 别名加双引号，snake/lower 别名不动", () => {
  const sql =
    "SELECT config_json AS configJson, created_at AS createdAt, name AS foo FROM t WHERE id = ?";
  assert.equal(
    quoteCamelAliases(sql),
    'SELECT config_json AS "configJson", created_at AS "createdAt", name AS foo FROM t WHERE id = ?',
  );
});

test("CAST(... AS <type>) 的类型关键字不被加引号", () => {
  const sql = "SELECT CAST(x AS INTEGER) AS count, CAST(0 AS BIGINT) AS pk FROM t";
  assert.equal(
    quoteCamelAliases(sql),
    "SELECT CAST(x AS INTEGER) AS count, CAST(0 AS BIGINT) AS pk FROM t",
  );
});

test("字符串字面量、引号标识符、注释内的 AS 不被改写", () => {
  const sql =
    "SELECT 'AS configJson' AS a, \"b AS c\" AS b -- AS inside comment\nFROM t";
  const out = quoteCamelAliases(sql);
  assert.match(out, /'AS configJson'/);
  assert.match(out, /"b AS c"/);
  assert.match(out, /-- AS inside comment/);
});

test("别名出现在子查询/ORDER BY 同样加引号", () => {
  const sql =
    "SELECT t.x AS myCol FROM t ORDER BY myCol DESC";
  assert.equal(
    quoteCamelAliases(sql),
    'SELECT t.x AS "myCol" FROM t ORDER BY myCol DESC',
  );
});

test("美元引用体函数 body 原样保留（触发器/DO 块不被删）", () => {
  const sql =
    "CREATE OR REPLACE FUNCTION fleets.fleets_audit_after_update_fn() RETURNS TRIGGER AS $fleets_audit_fn$ " +
    "BEGIN INSERT INTO audit_log SELECT NEW.*; RETURN NEW; END; " +
    "$fleets_audit_fn$ LANGUAGE plpgsql;";
  assert.equal(quoteCamelAliases(sql), sql);
});

test("嵌套块注释原样保留，注释后的别名仍加引号", () => {
  const sql = "SELECT x /* nested /* a */ tail */ AS myCol FROM t";
  assert.equal(
    quoteCamelAliases(sql),
    'SELECT x /* nested /* a */ tail */ AS "myCol" FROM t',
  );
});

test("整份基线 migrate.sql 经过别名改写后字节不变（DDL 无未加引号 camel 别名）", () => {
  const sql = readFileSync(
    new URL("../scripts/platform-pg-migrate.sql", import.meta.url),
    "utf8",
  );
  assert.equal(quoteCamelAliases(sql), sql);
});
