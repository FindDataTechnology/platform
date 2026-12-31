// ── memory-share-package 挂载面：/api/share/* 进入真实产品 HTTP 入口 ──────────
//   node --test lib/test/share-mount-wiring.test.mjs
//
// 判据：
//   ① server.js 真实 import 并挂载 createShareRoutes（传 db:null 让路由懒取 getDb）；
//   ② createShareRoutes({ db: null }) 在 initDb 之后按请求懒取句柄（不 503），
//      并能从 SCENE_SCENE_CARDS_DIR（ctx.sceneCardsDir）加载场景卡清单：
//      未选身份 → 400 SCENE_IDENTITY_REQUIRED（证明场景/清单已接通）。

import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const serverSource = fs.readFileSync(path.join(REPO, "server.js"), "utf8");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "share-mount-"));
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.SESSIONS_STORE_DIR = path.join(tmpRoot, "sessions-store");
fs.mkdirSync(process.env.SESSIONS_STORE_DIR, { recursive: true });

const dbModule = await import("../../db.js");
await dbModule.initDb();
const { createShareRoutes } = await import("../../server/share-routes.js");

let server;
let base;

before(async () => {
  const sceneDir = path.join(tmpRoot, "scene-cards");
  fs.mkdirSync(sceneDir, { recursive: true });
  fs.writeFileSync(
    path.join(sceneDir, "hall.json"),
    JSON.stringify({
      schema: "scene-card-manifest/1",
      scene: "mounted-hall",
      identities: [{ key: "founder", label: "创业者 / 老板" }],
      cards: { founder: { label: "创业者 / 老板", title: "t", items: [] } },
    }),
    "utf8",
  );
  const app = express();
  app.use(express.json());
  // 与 server.js 相同的挂法：db: null（懒取），sceneCardsDir 指向盘上的清单目录。
  createShareRoutes(app, { db: null, sceneCardsDir: sceneDir });
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  try {
    dbModule.getDb().close();
  } catch {
    /* already closed */
  }
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

test("server.js 真实挂载：import createShareRoutes 并在路由装配段调用 createShareRoutes(app, { db: null })", () => {
  assert.match(serverSource, /import\s*\{\s*createShareRoutes\s*\}\s*from\s*"\.\/server\/share-routes\.js"/);
  const idx = serverSource.indexOf("createShareRoutes(app, { db: null })");
  assert.ok(idx > 0, "server.js 必须调用 createShareRoutes(app, { db: null })");
  // 挂载调用不在注释/blob 字符串里：前后 120 字符应含真实行首缩进调用而非注释标记。
  const lineStart = serverSource.lastIndexOf("\n", idx) + 1;
  const line = serverSource.slice(lineStart, serverSource.indexOf("\n", idx));
  assert.equal(line.trim(), "createShareRoutes(app, { db: null });");
});

test("db:null 懒取生效 + 场景清单由目录加载：未选身份 400 要求先选，未知包 404（非 503）", async () => {
  const cardRes = await fetch(`${base}/api/share/scenes/mounted-hall/card`);
  const cardText = await cardRes.text();
  assert.equal(cardRes.status, 400, cardText);
  const card = JSON.parse(cardText);
  assert.equal(card.code, "SCENE_IDENTITY_REQUIRED");
  assert.deepEqual(card.available.map((e) => e.key), ["founder"]);

  const pkgRes = await fetch(`${base}/api/share/packages/share_0000000000000000`);
  assert.equal(pkgRes.status, 404);
  const pkg = await pkgRes.json();
  assert.equal(pkg.code, "SHARE_PACKAGE_NOT_FOUND");
});
