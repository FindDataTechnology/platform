// pg-sync 桥：命名占位符 `@name` 必须去重映射到位置参数 `$n`。
//
// 线上现象：trimSeriesPointsToCap 的 SQL 里 `@id` 出现两次（外层 WHERE + 子查询），
// 旧实现 named 不去重 → bind 数组带重复项，SQL 又没有对应 `$k` 槽位，PG 报
// `could not determine data type of parameter $2`。去重后每个名字只占一个位置槽。
//
// 注：get/all/run 先把实参收进 rest 数组再交给 bind；bind 的单对象分支判定
// 输入是否为「长度 1、元素为普通对象」，因此这里按内部契约传入数组。

import { test } from "node:test";
import assert from "node:assert/strict";
import { PgSyncDatabase } from "../lib/pg-sync.js";

const db = new PgSyncDatabase("postgresql://u:p@127.0.0.1:5432/x");

test("重复出现的 @id 去重为一个位置槽，@max 顺延到 $2", () => {
  const stmt = db.prepare(
    `DELETE FROM chart_series_points WHERE binding_id = @id AND period NOT IN (
       SELECT period FROM chart_series_points WHERE binding_id = @id
       ORDER BY period DESC LIMIT @max
     )`,
  );
  assert.deepEqual(stmt.named, ["id", "max"]);
  // 两个 @id 都 → $1；@max → $2；不存在 $3
  assert.match(stmt.positionalSql, /\$1/g);
  assert.doesNotMatch(stmt.positionalSql, /\$3/);
  const idCount = (stmt.positionalSql.match(/\$1/g) || []).length;
  assert.equal(idCount, 2);
  const bound = stmt.bind([{ id: "b1", max: 5 }]);
  assert.deepEqual(bound, ["b1", 5]);
  assert.equal(bound.length, 2);
});

test("不同名字按首现顺序映射到 $1/$2", () => {
  const stmt = db.prepare("SELECT a, b FROM t WHERE a = @x AND b = @y");
  assert.deepEqual(stmt.named, ["x", "y"]);
  assert.equal(
    stmt.positionalSql,
    "SELECT a, b FROM t WHERE a = $1 AND b = $2",
  );
  assert.deepEqual(stmt.bind([{ x: 1, y: 2 }]), [1, 2]);
});

test("VALUES 里重复的 @now 去重为一个槽位", () => {
  const stmt = db.prepare(
    "INSERT INTO installed_packs (installed_at, updated_at) VALUES (@now, @now)",
  );
  assert.deepEqual(stmt.named, ["now"]);
  assert.equal(stmt.positionalSql, "INSERT INTO installed_packs (installed_at, updated_at) VALUES ($1, $1)");
  assert.deepEqual(stmt.bind([{ now: 1700000000 }]), [1700000000]);
});
