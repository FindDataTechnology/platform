// SH5 验证实现 —— refresh-builtin-pack-manifests-on-boot 4.3 / 4.4 的本地可复现证据。
//
// 与既有测试的分工（不重复）：
//   · test/builtin-pack-bootstrap.test.mjs      —— 假 db，9/9，覆盖比对/稳态/墓碑/来源/容错；
//   · test/builtin-pack-provenance.db.test.mjs  —— 真库，覆盖来源闭集/市场行/墓碑；
//   · 本文件                                    —— 真库 + 临时 packs 目录 + 真 refreshBuiltinPacks，
//     导航面用 server/layout.js 的真 `resolveForUser({db})`（/api/config 同函数，server/routes/misc.js:653）
//     读 resolvedLayout.nav / declared，不内联复制筛选逻辑。
//
// 4.3 双向口径（surfaces.ts:706 resolveContainer 第二道闸）：nav 只保留 deployment preset
// nav 列表里的 slug；随便造一个占位 slug 即使进了 declared 也会被 preset narrow 掉，那不是
// 刷新失败。因此本文件选用 preset 固定项 `knowledge` 做双向：旧镜像遗留行的 manifest 无
// surfaces → nav 丢 knowledge；刷新回磁盘 manifest → nav 恢复 knowledge；再去掉 → 再丢。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKTREE = path.resolve(HERE, "..");
const SOURCE_PACKS_DIR = path.join(WORKTREE, "packs");

const TMP = mkdtempSync(path.join(tmpdir(), "sh5-builtin-e2e-"));
const APP_DIR = path.join(TMP, "app");
// db.js 在模块加载时读 DB_PATH（同 test/builtin-pack-provenance.db.test.mjs 范式），
// 必须在 import 之前设好。
process.env.DB_PATH = path.join(TMP, "app.db");
// Builtin manifests now declare dashboards; keep their materialized assets
// inside the throwaway dir instead of the repo-root fallback.
process.env.PLATFORM_DATA_DIR = TMP;
const quietLog = console.log;
console.log = () => {};

const db = await import("../db.js");
const { refreshBuiltinPacks } = await import("../server/builtin-pack-bootstrap.js");
const { resolveForUser } = await import("../server/layout.js");
await db.initDb();
console.log = quietLog;

const BUILTIN_IDS = ["knowledge", "memory", "zhiyu", "ciyuan"];
// 词元 pack 是基础层观测/看板包，不声明 nav 入口；其余内置包仍是导航入口包。
const NAV_IDS = ["knowledge", "memory", "zhiyu"];

/** 把 worktree 真 packs 目录里的 manifest 只读复制到一次性 app 目录（绝不写回真目录）。 */
function seedAppDir() {
  for (const packId of BUILTIN_IDS) {
    mkdirSync(path.join(APP_DIR, "packs", packId), { recursive: true });
    const src = readFileSync(path.join(SOURCE_PACKS_DIR, packId, "manifest.json"), "utf8");
    writeFileSync(path.join(APP_DIR, "packs", packId, "manifest.json"), src);
  }
}

function readTmpManifest(packId) {
  return JSON.parse(readFileSync(path.join(APP_DIR, "packs", packId, "manifest.json"), "utf8"));
}
function writeTmpManifest(packId, manifest) {
  writeFileSync(path.join(APP_DIR, "packs", packId, "manifest.json"), JSON.stringify(manifest, null, 2));
}

/** /api/config 同一读面：resolvedLayout.nav 是 slug 数组，declared 是入口对象数组。 */
function layout() {
  return resolveForUser({ db, facts: { authOn: false, isAdmin: false, packMarketplace: false, documentsEnabled: db.isDbReady() } }).layout;
}
const navSlugs = () => layout().nav.map((e) => e.slug ?? e);
const declaredSlugs = () => layout().declared.map((e) => e.slug);

/** 直接覆写一行 manifest（绕过 upsert），用来造「旧镜像遗留行：manifest 无 surfaces」。 */
function seedRowManifest(packId, manifest) {
  const now = new Date().toISOString();
  db.getDb()
    .prepare(
      `INSERT INTO installed_packs (pack_id, name, version, manifest, report, source, installed_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (pack_id) DO UPDATE SET
         manifest = excluded.manifest, report = excluded.report, source = excluded.source, updated_at = excluded.updated_at`,
    )
    .run(packId, packId, 1, JSON.stringify(manifest), JSON.stringify({ installedBy: "seed" }), "builtin", now, now);
}

seedAppDir();

test("① 首次自举：四个内置包落库，nav/declared 含 knowledge/memory/zhiyu", () => {
  const out = refreshBuiltinPacks({ db, appDir: APP_DIR, log: () => {} });
  assert.deepEqual(out.installed.sort(), [...BUILTIN_IDS].sort());
  assert.deepEqual(out.refreshed, []);
  for (const packId of BUILTIN_IDS) {
    const row = db.getInstalledPack(packId);
    assert.ok(row, `installed_packs 应有 ${packId}`);
    assert.equal(row.source, "builtin");
    assert.deepEqual(row.manifest.surfaces, readTmpManifest(packId).surfaces);
  }
  for (const slug of NAV_IDS) {
    assert.ok(navSlugs().includes(slug), `nav 应含 ${slug}，实际 ${JSON.stringify(navSlugs())}`);
    assert.ok(declaredSlugs().includes(slug), `declared 应含 ${slug}，实际 ${JSON.stringify(declaredSlugs())}`);
  }
});

test("② 正向 4.3：旧遗留行 manifest 无 surfaces → nav 丢 knowledge；刷新回磁盘 manifest → nav 恢复", () => {
  // 先复现改前 bug 态：库里 knowledge 行的 manifest 被旧镜像钉成空 surfaces。
  seedRowManifest("knowledge", { name: "knowledge", surfaces: [] });
  assert.ok(!navSlugs().includes("knowledge"), "遗留行无 surfaces 时 nav 必须先丢掉 knowledge（bug 态）");

  const out = refreshBuiltinPacks({ db, appDir: APP_DIR, log: () => {} });
  assert.deepEqual(out.refreshed, ["knowledge"]);

  const row = db.getInstalledPack("knowledge");
  assert.deepEqual(row.manifest.surfaces.map((s) => s.slug), ["knowledge"]);
  assert.ok(navSlugs().includes("knowledge"), `刷新后 nav 应恢复 knowledge，实际 ${JSON.stringify(navSlugs())}`);
  assert.ok(declaredSlugs().includes("knowledge"));
});

test("③ 反向 4.3：磁盘 manifest 去掉 knowledge surface 再刷新 → nav/declared 再丢 knowledge（滚回旧镜像）", () => {
  const manifest = readTmpManifest("knowledge");
  manifest.surfaces = [];
  writeTmpManifest("knowledge", manifest);

  const out = refreshBuiltinPacks({ db, appDir: APP_DIR, log: () => {} });
  assert.deepEqual(out.refreshed, ["knowledge"]);

  assert.ok(!navSlugs().includes("knowledge"), `滚回后 nav 不得含 knowledge，实际 ${JSON.stringify(navSlugs())}`);
  assert.ok(!declaredSlugs().includes("knowledge"), "滚回后 declared 不得含 knowledge");

  // 恢复磁盘 manifest，供后续用例使用。
  const src = JSON.parse(readFileSync(path.join(SOURCE_PACKS_DIR, "knowledge", "manifest.json"), "utf8"));
  writeTmpManifest("knowledge", src);
});

test("④ 墓碑回归 4.4：删行 + 写 bootstrap.removed.knowledge 后再刷新，包不复活，nav 仍无 knowledge", () => {
  assert.equal(db.deleteInstalledPack("knowledge"), true);
  db.setPreference("bootstrap.removed.knowledge", "1");

  const out = refreshBuiltinPacks({ db, appDir: APP_DIR, packIds: ["knowledge"], log: () => {} });
  assert.deepEqual(out.skipped, [["knowledge", "tombstone"]]);
  assert.deepEqual(out.installed, []);
  assert.deepEqual(out.refreshed, []);
  assert.equal(db.getInstalledPack("knowledge"), null, "墓碑存在时不得复活 installed row");
  assert.ok(!navSlugs().includes("knowledge"), "墓碑存在时 nav 不得出现 knowledge");

  db.setPreference("bootstrap.removed.knowledge", null);
});

test("⑤ 市场来源行不被自举改写：manifest 与 source 原样（foreign-source 跳过）", () => {
  const original = { name: "zhiyu", surfaces: [{ slug: "zhiyu", container: "nav", route: "/zhiyu" }] };
  seedRowManifest("zhiyu", original);
  db.getDb()
    .prepare("UPDATE installed_packs SET source = ? WHERE pack_id = ?")
    .run("market", "zhiyu");

  const diskManifest = readTmpManifest("zhiyu");
  diskManifest.surfaces = [...diskManifest.surfaces, { slug: "sh5-foreign-check", container: "nav", route: "/zhiyu/sh5" }];
  writeTmpManifest("zhiyu", diskManifest);

  const out = refreshBuiltinPacks({ db, appDir: APP_DIR, packIds: ["zhiyu"], log: () => {} });
  assert.deepEqual(out.skipped, [["zhiyu", "foreign-source:market"]]);
  const row = db.getInstalledPack("zhiyu");
  assert.equal(row.source, "market");
  assert.deepEqual(row.manifest, original);
});

test.after(() => {
  rmSync(TMP, { recursive: true, force: true });
});
