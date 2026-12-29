// Boot-time built-in pack refresh (openspec refresh-builtin-pack-manifests-on-boot).
//
// 红绿对照：第一个用例把被替换掉的旧循环逐字复写出来（"装过即跳过"），断言它在镜像
// 升级后**看不到**新 surface —— 那就是改前的红；其余用例跑新实现拿绿。这样的对照
// 才证明「红」出自被替换的那段逻辑，而不是测试写松了。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { refreshBuiltinPacks, stableStringify } from "../server/builtin-pack-bootstrap.js";

/** In-memory stand-in for db.js: same three calls the bootstrap touches. */
function fakeDb(seed = {}, prefs = {}) {
  const rows = new Map(Object.entries(seed));
  const prefsMap = new Map(Object.entries(prefs));
  const calls = [];
  return {
    rows,
    calls,
    getPreference: (k) => prefsMap.get(k),
    getInstalledPack: (id) => rows.get(id) ?? null,
    upsertInstalledPack: (row) => {
      calls.push(row);
      rows.set(row.packId, { ...(rows.get(row.packId) ?? {}), ...row, updatedAt: `t${calls.length}` });
      return rows.get(row.packId);
    },
  };
}

/** Write packs/<id>/manifest.json under a throwaway app dir. */
function appDir(manifests) {
  const dir = mkdtempSync(path.join(tmpdir(), "builtin-packs-"));
  for (const [id, manifest] of Object.entries(manifests)) {
    mkdirSync(path.join(dir, "packs", id), { recursive: true });
    writeFileSync(path.join(dir, "packs", id, "manifest.json"), JSON.stringify(manifest, null, 2));
  }
  return dir;
}

const SURFACE_A = { slug: "knowledge", container: "nav", route: "/knowledge" };
const SURFACE_B = { slug: "knowledge-graph", container: "nav", route: "/knowledge/graph" };
const ONLY_KNOWLEDGE = ["knowledge"];

const storedV1 = {
  packId: "knowledge",
  name: "Knowledge",
  version: 1,
  manifest: { name: "Knowledge", surfaces: [SURFACE_A] },
  report: { installedBy: "bootstrap" },
  source: "bundle",
  updatedAt: "t0",
};

test("改前行为（旧循环复写）：镜像加了新 surface，装过的行永远看不到", () => {
  // 逐字复写 server.js 被替换前的循环体 —— 这就是 3.6 要求先确认的那个红。
  const db = fakeDb({ knowledge: { ...storedV1 } });
  for (const packId of ["knowledge"]) {
    if (db.getInstalledPack(packId)) continue;
    if (db.getPreference(`bootstrap.removed.${packId}`)) continue;
    db.upsertInstalledPack({ packId, name: "Knowledge", version: 1, manifest: {}, report: {}, source: "bundle" });
  }
  assert.deepEqual(db.rows.get("knowledge").manifest.surfaces.map((s) => s.slug), ["knowledge"], "旧循环不刷新");
  assert.equal(db.calls.length, 0);
});

test("升级生效：内容不同才刷新，新 surface 落到库里（3.1）", () => {
  const db = fakeDb({ knowledge: { ...storedV1 } });
  const dir = appDir({ knowledge: { name: "Knowledge", surfaces: [SURFACE_A, SURFACE_B] } });
  const res = refreshBuiltinPacks({ db, appDir: dir, packIds: ONLY_KNOWLEDGE });
  assert.deepEqual(res.refreshed, ["knowledge"]);
  assert.deepEqual(db.rows.get("knowledge").manifest.surfaces.map((s) => s.slug), ["knowledge", "knowledge-graph"]);
  assert.equal(db.calls.length, 1);
});

test("稳态零写：manifest 未变则一次都不 upsert，updated_at 不动（3.2）", () => {
  const db = fakeDb({ knowledge: { ...storedV1 } });
  const dir = appDir({ knowledge: storedV1.manifest });
  const res = refreshBuiltinPacks({ db, appDir: dir, packIds: ONLY_KNOWLEDGE });
  assert.deepEqual(res.refreshed, []);
  assert.deepEqual(res.skipped, [["knowledge", "unchanged"]]);
  assert.equal(db.calls.length, 0);
  assert.equal(db.rows.get("knowledge").updatedAt, "t0");
});

test("键序不算变化：同内容不同键序不触发重写（1.3）", () => {
  const db = fakeDb({ knowledge: { ...storedV1 } });
  const dir = appDir({ knowledge: { surfaces: [SURFACE_A], name: "Knowledge" } });
  assert.equal(stableStringify({ b: 1, a: 2 }), stableStringify({ a: 2, b: 1 }));
  const res = refreshBuiltinPacks({ db, appDir: dir, packIds: ONLY_KNOWLEDGE });
  assert.deepEqual(res.skipped, [["knowledge", "unchanged"]]);
  assert.equal(db.calls.length, 0);
});

test("墓碑优先：卸载过的包不装也不刷新（3.3 / 2.2）", () => {
  for (const seed of [{}, { knowledge: { ...storedV1 } }]) {
    const db = fakeDb(seed, { "bootstrap.removed.knowledge": 1 });
    const dir = appDir({ knowledge: { name: "Knowledge", surfaces: [SURFACE_A, SURFACE_B] } });
    const res = refreshBuiltinPacks({ db, appDir: dir, packIds: ONLY_KNOWLEDGE });
    assert.deepEqual(res.installed, []);
    assert.deepEqual(res.refreshed, []);
    assert.deepEqual(res.skipped, [["knowledge", "tombstone"]]);
    assert.equal(db.calls.length, 0);
  }
});

test("来源与报告沿用既有行：bundle 仍是 bundle，report 不被 {} 覆盖（1.2 / 3.4）", () => {
  const db = fakeDb({ knowledge: { ...storedV1 } });
  const dir = appDir({ knowledge: { name: "Knowledge", surfaces: [SURFACE_A, SURFACE_B] } });
  refreshBuiltinPacks({ db, appDir: dir, packIds: ONLY_KNOWLEDGE });
  const row = db.rows.get("knowledge");
  assert.equal(row.source, "bundle");
  assert.deepEqual(row.report, { installedBy: "bootstrap" });
  assert.equal(row.version, 1);
});

test("不碰市场来源的行：知识 id 但 source=market 时 manifest 原样（2.1 / 3.5）", () => {
  const marketRow = { ...storedV1, source: "market", manifest: { name: "Knowledge", surfaces: [] } };
  const db = fakeDb({ knowledge: marketRow });
  const dir = appDir({ knowledge: { name: "Knowledge", surfaces: [SURFACE_A, SURFACE_B] } });
  const res = refreshBuiltinPacks({ db, appDir: dir, packIds: ONLY_KNOWLEDGE });
  assert.deepEqual(res.skipped, [["knowledge", "foreign-source:market"]]);
  assert.deepEqual(db.rows.get("knowledge").manifest, { name: "Knowledge", surfaces: [] });
});

test("缺行则装：库里没有就按 builtin 安装一次（0.1 原行为 + provenance）", () => {
  const db = fakeDb({});
  const dir = appDir({ knowledge: { name: "Knowledge", surfaces: [SURFACE_A] } });
  const res = refreshBuiltinPacks({ db, appDir: dir, packIds: ONLY_KNOWLEDGE });
  assert.deepEqual(res.installed, ["knowledge"]);
  assert.equal(db.rows.get("knowledge").source, "builtin");
  assert.deepEqual(db.rows.get("knowledge").manifest.surfaces.map((s) => s.slug), ["knowledge"]);
});

test("坏 manifest 不炸整轮：只跳过自己，后面的包照常装（容错）", () => {
  const dir = appDir({ memory: { name: "Memory", surfaces: [{ slug: "memory", container: "nav", route: "/memory" }] } });
  mkdirSync(path.join(dir, "packs", "knowledge"), { recursive: true });
  writeFileSync(path.join(dir, "packs", "knowledge", "manifest.json"), "{not json");
  const db = fakeDb({});
  const res = refreshBuiltinPacks({ db, appDir: dir, log: () => {} });
  assert.deepEqual(res.installed, ["memory"]);
  assert.deepEqual(res.skipped, [["knowledge", "error"], ["zhiyu", "error"], ["ciyuan", "error"]]);
});

test("混合跳过不得压制聚合告警：合法 skip + error 仍要 warn", () => {
  const db = fakeDb({ knowledge: { ...storedV1 } });
  const dir = appDir({ knowledge: storedV1.manifest });
  const logs = [];
  const res = refreshBuiltinPacks({
    db,
    appDir: dir,
    packIds: ["knowledge", "memory"],
    log: (msg) => logs.push(msg),
  });
  assert.deepEqual(res.skipped, [["knowledge", "unchanged"], ["memory", "error"]]);
  assert.ok(
    logs.some((msg) => msg.includes("[zero-output] builtin-pack bootstrap applied: 2 in → 0 out")),
    `expected aggregate warning, got ${JSON.stringify(logs)}`,
  );
});
