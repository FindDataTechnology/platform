#!/usr/bin/env node
// sh5-tail（refresh-builtin-pack-manifests-on-boot 4.3 双向）真读面探针。
//
// 证明的不是「库里有行」，而是「导航真的出现 / 消失」：
//   resolveForUser 是 /api/config 的同一个解析函数（server/layout.js:207），
//   它把 installed_packs 的 manifest.surfaces 经 declaredSurfaces 合进 nav；
//   nav 再按 deployment preset 的列表 narrow（surfaces.ts:706 resolveContainer），
//   所以「随便加一个占位 slug」不会出现在 nav —— 必须用 preset 里已有的 slug。
//   本探针用 knowledge（preset nav 明确含它；change 的动机正是旧行没有 surface
//   时导航会丢入口）。
//
// 三段：
//   ① 陈旧行（模拟旧镜像留下的 installed_packs 行，manifest 无 surfaces）→ nav 丢 knowledge
//   ② 新镜像刷新（worktree 真 packs 有 knowledge surface）→ nav 出现 knowledge
//   ③ 滚回旧镜像（临时 appDir 的 knowledge manifest 去掉 surface）→ nav 再丢 knowledge
//
// 运行：node scripts/sh5-builtin-nav-probe.mjs
// 依赖：临时 sqlite 由 DB_PATH 指定；不写仓库 data/，不改 packs/ 源文件。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sh5-nav-probe-"));
process.env.DB_PATH = path.join(TMP, "app.db");
process.env.PLATFORM_DATA_DIR = TMP;

const quiet = console.log;
console.log = () => {};
const dbModule = await import("../db.js");
const { refreshBuiltinPacks } = await import("../server/builtin-pack-bootstrap.js");
const { resolveForUser } = await import("../server/layout.js");
await dbModule.initDb();
console.log = quiet;

const subtle = { log() {}, warn() {} };
const resolve = () => resolveForUser({ db: dbModule, env: {}, roles: null, facts: {}, email: null }).layout;
const has = (slug) => resolve().nav.includes(slug);
const declaredSlugs = () => resolve().declared.map((d) => d.slug).sort();

const now = new Date().toISOString();
dbModule
  .getDb()
  .prepare(
    `INSERT INTO installed_packs (pack_id,name,version,manifest,report,source,installed_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT (pack_id) DO UPDATE SET
       manifest=excluded.manifest, updated_at=excluded.updated_at`,
  )
  // 旧镜像的行：knowledge 的 manifest 没有 surfaces（这正是 4.3 要修的「丢入口」态）。
  .run("knowledge", "知识库", 1, JSON.stringify({ id: "knowledge", name: "知识库" }), JSON.stringify({ installedBy: "stale-image" }), "builtin", now, now);

const before = { navHasKnowledge: has("knowledge"), declared: declaredSlugs() };

const newImage = refreshBuiltinPacks({ db: dbModule, appDir: ROOT, log: subtle.log });
const afterNew = { refreshed: newImage.refreshed, navHasKnowledge: has("knowledge"), declared: declaredSlugs() };

// 滚回：临时 appDir 的 knowledge 去掉 surface，memory/zhiyu 原样。
const oldImg = fs.mkdtempSync(path.join(TMP, "oldimg-"));
for (const id of ["knowledge", "memory", "zhiyu"]) {
  fs.mkdirSync(path.join(oldImg, "packs", id), { recursive: true });
  const m = JSON.parse(fs.readFileSync(path.join(ROOT, "packs", id, "manifest.json"), "utf8"));
  if (id === "knowledge") delete m.surfaces;
  fs.writeFileSync(path.join(oldImg, "packs", id, "manifest.json"), JSON.stringify(m, null, 2));
}
const rollback = refreshBuiltinPacks({ db: dbModule, appDir: oldImg, log: subtle.log });
const afterRollback = { refreshed: rollback.refreshed, navHasKnowledge: has("knowledge"), declared: declaredSlugs() };

const out = {
  probe: "builtin-nav-bidirectional",
  staleRow: before,
  newImage: afterNew,
  rollbackImage: afterRollback,
  rowSurfacesAfterRollback: dbModule.getInstalledPack("knowledge")?.manifest?.surfaces ?? null,
};
console.log(JSON.stringify(out, null, 2));

const pass =
  before.navHasKnowledge === false &&
  afterNew.refreshed.includes("knowledge") &&
  afterNew.navHasKnowledge === true &&
  afterRollback.refreshed.includes("knowledge") &&
  afterRollback.navHasKnowledge === false &&
  out.rowSurfacesAfterRollback == null;
fs.rmSync(TMP, { recursive: true, force: true });
if (!pass) {
  console.error("FAIL: nav bidirectional expectation not met");
  process.exit(1);
}
console.log("PASS: stale→missing, new image→appears, rollback→gone");
