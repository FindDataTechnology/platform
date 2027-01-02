// 目录缓存：慢机器上 /api/dashboards 不允许把构建放在请求路径里。
//
// 2027-01-02 本机实证：一次 /api/dashboards 要 6–30s（27 份 spec 全量投影），
// 页面卡在"加载看板 spec…"，卡住的页面又自己重试，把事件循环喂满。
// 这里锁四条契约：先给旧目录、后台重建、盘上快照能顶第一发、构建失败不毁旧目录。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDashboardCatalogCache, defaultSnapshotPath } from "../facet/dashboard-catalog-cache.js";

const payloadFor = (label) => ({ ok: true, dashboards: [{ key: `builtin:${label}` }], sources: [], sampledAt: 1 });

function tmpSnapshot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-catalog-cache-"));
  return path.join(dir, "catalog.json");
}

// defer 收集待执行任务，测试里手动 flush，才能证明「构建确实离开了请求路径」。
function harness({ build, ttlMs = 60000, snapshotPath = null } = {}) {
  const queued = [];
  const cache = createDashboardCatalogCache({
    build,
    ttlMs,
    snapshotPath,
    defer: (fn) => {
      queued.push(fn);
      return { unref() {} };
    },
  });
  return {
    cache,
    queued,
    flush() {
      while (queued.length > 0) queued.shift()();
    },
  };
}

test("有旧目录就先给旧目录：签名变了也不在请求里重建", () => {
  let builds = 0;
  const h = harness({ build: (key) => { builds += 1; return payloadFor(`v${builds}`); } });
  const first = h.cache.get({ key: "a@1", packs: [] });
  assert.equal(builds, 1, "第一次没有目录才同步构建");
  assert.equal(first.meta.stale, false);

  const second = h.cache.get({ key: "b@2", packs: [] });
  assert.equal(builds, 1, "签名变了也不阻塞：先给旧目录");
  assert.equal(second.meta.stale, true);
  assert.equal(second.payload.dashboards[0].key, "builtin:v1");
  assert.equal(h.queued.length, 1, "后台排了一次重建");

  h.flush();
  assert.equal(builds, 2);
  const third = h.cache.get({ key: "b@2", packs: [] });
  assert.equal(third.meta.stale, false);
  assert.equal(third.payload.dashboards[0].key, "builtin:v2");
});

test("同一签名在 TTL 内连发不重建，过了 TTL 也只排后台重建", () => {
  let builds = 0;
  let clock = 1000;
  const queued = [];
  const cache = createDashboardCatalogCache({
    build: () => { builds += 1; return payloadFor(`n${builds}`); },
    ttlMs: 5000,
    now: () => clock,
    defer: (fn) => { queued.push(fn); return { unref() {} }; },
  });
  cache.get({ key: "k", packs: [] });
  assert.equal(builds, 1);
  clock += 2000;
  cache.get({ key: "k", packs: [] });
  assert.equal(builds, 1, "TTL 内命中");
  assert.equal(queued.length, 0);
  clock += 10_000;
  const stale = cache.get({ key: "k", packs: [] });
  assert.equal(builds, 1, "过期也先回旧的");
  assert.equal(stale.meta.stale, true);
  assert.equal(queued.length, 1);
});

test("进程刚起来先读盘上快照，第一个请求不付构建钱", () => {
  const snapshotPath = tmpSnapshot();
  let builds = 0;
  const warm = harness({ build: () => { builds += 1; return payloadFor("snap"); }, snapshotPath });
  warm.cache.get({ key: "k", packs: [] });
  // 等落盘（写是异步的）
  fs.writeFileSync(snapshotPath, JSON.stringify({ key: "k", at: Date.now(), payload: payloadFor("from-disk") }));

  const cold = harness({ build: () => { builds += 1; return payloadFor("built-again"); }, snapshotPath });
  const got = cold.cache.get({ key: "k", packs: [] });
  assert.equal(got.payload.dashboards[0].key, "builtin:from-disk", "快照顶了第一发");
  assert.equal(builds, 1, "构建次数不变");
  assert.equal(cold.queued.length, 0, "快照还新鲜时不排重建");
});

test("构建失败不毁旧目录，也不把错误抛给请求方", () => {
  const queued = [];
  let fail = false;
  const cache = createDashboardCatalogCache({
    build: () => {
      if (fail) throw new Error("pack read exploded");
      return payloadFor("good");
    },
    ttlMs: 0,
    defer: (fn) => { queued.push(fn); return { unref() {} }; },
  });
  cache.get({ key: "k", packs: [] });
  fail = true;
  const stale = cache.get({ key: "k2", packs: [] });
  assert.equal(stale.meta.stale, true);
  while (queued.length > 0) queued.shift()();
  const after = cache.get({ key: "k2", packs: [] });
  assert.equal(after.payload.dashboards[0].key, "builtin:good", "旧目录还在");
});

test("默认快照路径落在 ~/.facet/cache 下，可用 env 覆盖", () => {
  assert.equal(defaultSnapshotPath({ HOME: "/tmp/h" }), "/tmp/h/.facet/cache/dashboard-catalog.json");
  assert.equal(defaultSnapshotPath({ HOME: "/tmp/h", FACET_DASHBOARD_CATALOG_SNAPSHOT: "/tmp/x.json" }), "/tmp/x.json");
  assert.equal(defaultSnapshotPath({}), null);
});
