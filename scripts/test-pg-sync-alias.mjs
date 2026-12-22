// pg-sync 桥：camelCase 列别名必须加双引号，避免 PG 折叠成小写后
// SQLite 风格读者拿不到 row.configJson（initCatalog JSON.parse 崩溃根因）。

import { test } from "node:test";
import assert from "node:assert/strict";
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
