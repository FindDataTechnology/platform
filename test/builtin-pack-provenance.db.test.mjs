// 来源保留（openspec refresh-builtin-pack-manifests-on-boot 3.4）——**真库**对照。
//
// 为什么必须用真库：3.1–3.3 的用例都跑在测试自建的假 db 上，`upsertInstalledPack`
// 直接把参数原样记下，所以 `source: "builtin"` 一路透传、看起来没问题。真实
// `db.js::upsertInstalledPack` 有一段夹带（改前 `source === "bundle" ? "bundle" : "market"`），
// 把任何非 bundle 的来源写成 market —— 于是自举「沿用 existing.source」的那一行，
// 在真实库上会把一条 `builtin` 行悄悄改成 `market`。假 db 永远看不见这件事。
//
// 因此本文件：起一个临时 sqlite 文件、跑真 `initDb()` 迁移、用真表与真 upsert，
// 先复写改前的夹带表达式证明它会红（用例 1），再跑改后的路径拿绿。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const TMP = mkdtempSync(path.join(tmpdir(), "builtin-provenance-"));
// db.js 在模块加载时读 DB_PATH（第 20 行），所以必须在 import 之前设好。
process.env.DB_PATH = path.join(TMP, "app.db");
// 静音迁移日志：本文件的断言与它们无关，留着会把 7 个用例淹掉。
const quietLog = console.log;
console.log = () => {};

const db = await import("../db.js");
const { refreshBuiltinPacks } = await import("../server/builtin-pack-bootstrap.js");
await db.initDb();
console.log = quietLog;

const SURFACE_A = { slug: "knowledge", container: "nav", route: "/knowledge" };
const SURFACE_B = { slug: "knowledge-graph", container: "nav", route: "/knowledge/graph" };

/** 写 packs/<id>/manifest.json 到一次性 app 目录。 */
function appDirWith(packId, manifest) {
  const dir = mkdtempSync(path.join(TMP, "app-"));
  mkdirSync(path.join(dir, "packs", packId), { recursive: true });
  writeFileSync(path.join(dir, "packs", packId, "manifest.json"), JSON.stringify(manifest, null, 2));
  return dir;
}

/** 直接写一行（绕过 upsert），用来造「库里已有 X 来源」的前置状态。 */
function seedRow(packId, source, manifest = { name: packId, surfaces: [SURFACE_A] }) {
  const now = new Date().toISOString();
  db.getDb()
    .prepare(
      `INSERT INTO installed_packs (pack_id, name, version, manifest, report, source, installed_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (pack_id) DO UPDATE SET
         manifest = excluded.manifest, report = excluded.report, source = excluded.source,
         updated_at = excluded.updated_at`,
    )
    .run(packId, packId, 1, JSON.stringify(manifest), JSON.stringify({ installedBy: "seed" }), source, now, now);
}

test("改前行为复写：旧夹带表达式把 builtin 写成 market（这就是 3.4 的红）", () => {
  // 逐字复写 db.js 改前那一行。它证明「红」出自被替换的表达式，而不是测试写松了。
  const clampBefore = (source) => (source === "bundle" ? "bundle" : "market");
  assert.equal(clampBefore("bundle"), "bundle");
  assert.equal(clampBefore("builtin"), "market"); // ← 真库上运行时，自举刷新正是走到这里
  assert.equal(clampBefore("market"), "market");
});

test("真库 3.4 主臂：existing.source=builtin，刷新后仍是 builtin，且 manifest 真的换了", () => {
  seedRow("knowledge", "builtin", { name: "knowledge", surfaces: [SURFACE_A] });
  const out = refreshBuiltinPacks({
    db,
    appDir: appDirWith("knowledge", { name: "knowledge", surfaces: [SURFACE_A, SURFACE_B] }),
    packIds: ["knowledge"],
    log: () => {},
  });
  assert.deepEqual(out.refreshed, ["knowledge"]);
  const row = db.getInstalledPack("knowledge");
  assert.equal(row.source, "builtin", "刷新不得改写来源");
  assert.equal(row.manifest.surfaces.length, 2, "刷新必须真的写入新 manifest");
  assert.equal(row.report.installedBy, "seed", "report 是行自己的，刷新不得覆盖");
});

test("真库 3.4 第二臂：existing.source=bundle，刷新后仍是 bundle", () => {
  seedRow("memory", "bundle", { name: "memory", surfaces: [SURFACE_A] });
  const out = refreshBuiltinPacks({
    db,
    appDir: appDirWith("memory", { name: "memory", surfaces: [SURFACE_A, SURFACE_B] }),
    packIds: ["memory"],
    log: () => {},
  });
  assert.deepEqual(out.refreshed, ["memory"]);
  assert.equal(db.getInstalledPack("memory").source, "bundle");
});

test("真库 2.1：市场来源包不归自举管，manifest 一个字都不改", () => {
  const original = { name: "zhiyu", surfaces: [SURFACE_A] };
  seedRow("zhiyu", "market", original);
  const out = refreshBuiltinPacks({
    db,
    appDir: appDirWith("zhiyu", { name: "zhiyu", surfaces: [SURFACE_A, SURFACE_B] }),
    packIds: ["zhiyu"],
    log: () => {},
  });
  assert.deepEqual(out.skipped, [["zhiyu", "foreign-source:market"]]);
  assert.deepEqual(db.getInstalledPack("zhiyu").manifest, original);
});

test("真库 2.2：卸载墓碑优先，即使镜像 manifest 变了也不刷新", () => {
  seedRow("bench", "bundle", { name: "bench", surfaces: [SURFACE_A] });
  db.setPreference("bootstrap.removed.bench", "1");
  const out = refreshBuiltinPacks({
    db,
    appDir: appDirWith("bench", { name: "bench", surfaces: [SURFACE_A, SURFACE_B] }),
    packIds: ["bench"],
    log: () => {},
  });
  assert.deepEqual(out.skipped, [["bench", "tombstone"]]);
  assert.equal(db.getInstalledPack("bench").manifest.surfaces.length, 1);
  db.setPreference("bootstrap.removed.bench", "");
});

test("真库：upsertInstalledPack 的返回值必须与落库一致（旧实现返回未夹带的值）", () => {
  const ret = db.upsertInstalledPack({
    packId: "video-creation",
    name: "video-creation",
    version: 1,
    manifest: { name: "video-creation" },
    report: {},
    source: "builtin",
  });
  assert.equal(ret.source, "builtin");
  assert.equal(db.getInstalledPack("video-creation").source, "builtin");
});

test("真库：来源是闭集，未知值仍降级为 market（没有把闸口开成任意字符串）", () => {
  const ret = db.upsertInstalledPack({
    packId: "industry-linkage",
    name: "industry-linkage",
    version: 1,
    manifest: { name: "industry-linkage" },
    report: {},
    source: "offline-import",
  });
  assert.equal(ret.source, "market");
  assert.equal(db.getInstalledPack("industry-linkage").source, "market");
});

test.after(() => {
  rmSync(TMP, { recursive: true, force: true });
});
