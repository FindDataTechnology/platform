import test from "node:test";
import assert from "node:assert/strict";
import {
  assertReadOnlySql,
  bindViewParams,
  describeDatasets,
  hostProfileOf,
  resolveDatasetQuery,
} from "../lib/ability-dataset-catalog.js";

const DATASETS = {
  "local-only": {
    kind: "sqlite",
    file: "/tmp/x.db",
    views: { rows: { sql: "SELECT a FROM t LIMIT ?", params: ["limit"], columns: ["a"] } },
  },
  "big-db": {
    kind: "postgres",
    dsnEnv: "ABILITY_PG_RO_URI",
    hostProfile: "cloud",
    auth: "cloud-ability",
    views: {
      index: {
        sql: "SELECT a, b FROM ability_ro.page_index WHERE ($1::text IS NULL OR a = $1) LIMIT $2",
        params: ["project", "limit"],
        columns: ["a", "b"],
      },
    },
  },
};

test("hostProfileOf：只有显式声明 cloud 才算云端，其余一律按本机", () => {
  assert.equal(hostProfileOf({}), "local");
  assert.equal(hostProfileOf({ FACET_HOST_PROFILE: "cloud" }), "cloud");
  assert.equal(hostProfileOf({ FACET_HOST_PROFILE: "CLOUD " }), "cloud");
  assert.equal(hostProfileOf({ FACET_HOST_PROFILE: "whatever" }), "local");
});

test("describeDatasets：云端专有数据集在本机是 blocked，而不是消失", () => {
  const local = describeDatasets(DATASETS, { hostProfile: "local" });
  const ids = local.entries.map((e) => e.id).sort();
  assert.deepEqual(ids, ["big-db", "local-only"], "本机也要看得见 cloud-only 的条目");
  const blocked = local.entries.find((e) => e.id === "big-db");
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.reason, "dataset_requires_cloud");
  assert.equal(blocked.auth, "cloud-ability");

  const cloud = describeDatasets(DATASETS, { hostProfile: "cloud" });
  assert.equal(cloud.entries.find((e) => e.id === "big-db").status, "available");
  assert.equal(cloud.invalid.length, 0);
});

test("describeDatasets：坏声明被剔掉并记账，不半残上线", () => {
  const { entries, invalid } = describeDatasets(
    {
      "bad-kind": { kind: "mysql", views: { v: { sql: "SELECT 1" } } },
      "bad-profile": { kind: "sqlite", hostProfile: "edge", file: "/tmp/a", views: { v: { sql: "SELECT 1" } } },
      "no-views": { kind: "sqlite", file: "/tmp/a", views: {} },
      ok: { kind: "sqlite", file: "/tmp/a", views: { v: { sql: "SELECT 1 LIMIT ?", params: ["limit"] } } },
    },
    { hostProfile: "local" },
  );
  assert.deepEqual(entries.map((e) => e.id), ["ok"]);
  assert.deepEqual(invalid.map((i) => i.id).sort(), ["bad-kind", "bad-profile", "no-views"]);
});

test("resolveDatasetQuery：本机调云端专有数据集给 dataset_requires_cloud（不是 not_found）", () => {
  const local = resolveDatasetQuery({ datasets: DATASETS, hostProfile: "local", datasetId: "big-db", viewName: "index" });
  assert.equal(local.ok, false);
  assert.equal(local.code, "dataset_requires_cloud", "要告诉 agent 去调云端，而不是让它以为没有这个能力");
  assert.match(local.message, /云端/);

  const cloud = resolveDatasetQuery({ datasets: DATASETS, hostProfile: "cloud", datasetId: "big-db", viewName: "index" });
  assert.equal(cloud.ok, true);
  assert.equal(cloud.dataset.kind, "postgres");
  assert.equal(cloud.dataset.dsnEnv, "ABILITY_PG_RO_URI");
  assert.equal(cloud.view.params.length, 2);
});

test("resolveDatasetQuery：未知数据集/未知视图/声明 SQL 不合规 各有各的码", () => {
  const noDs = resolveDatasetQuery({ datasets: DATASETS, hostProfile: "cloud", datasetId: "nope", viewName: "x" });
  assert.equal(noDs.code, "dataset_not_found");
  const noView = resolveDatasetQuery({ datasets: DATASETS, hostProfile: "cloud", datasetId: "big-db", viewName: "nope" });
  assert.equal(noView.code, "dataset_view_not_found");

  const unsafe = resolveDatasetQuery({
    datasets: { evil: { kind: "sqlite", file: "/tmp/a", views: { v: { sql: "DELETE FROM t" } } } },
    hostProfile: "local",
    datasetId: "evil",
    viewName: "v",
  });
  assert.equal(unsafe.code, "dataset_declaration_invalid");
});

test("assertReadOnlySql：只放 SELECT/WITH，写操作与多语句一律拒", () => {
  assert.equal(assertReadOnlySql("SELECT 1"), null);
  assert.equal(assertReadOnlySql("with x as (select 1) select * from x"), null);
  assert.equal(assertReadOnlySql("SELECT * FROM t WHERE name = 'delete me'"), null, "字符串字面量里的关键字不算写");
  assert.equal(assertReadOnlySql("SELECT 1; "), null, "结尾分号可以");
  assert.match(assertReadOnlySql("INSERT INTO t VALUES (1)"), /只允许/);
  assert.match(assertReadOnlySql("SELECT 1; DROP TABLE t"), /多条语句|不允许出现/);
  assert.match(assertReadOnlySql("select * from t for update"), /UPDATE/);
  assert.match(assertReadOnlySql("  "), /为空/);
});

test("bindViewParams：limit 由服务端算，缺省参数给 null（= 不过滤）", () => {
  const view = { params: ["project", "limit"] };
  assert.deepEqual(bindViewParams(view, { limit: 50 }), [null, 50]);
  assert.deepEqual(bindViewParams(view, { limit: 50, params: { project: "q" } }), ["q", 50]);
});
