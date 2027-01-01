// ── memory-scene-projection / S-ms-scene-projection ──────────────────────────
//   node --test lib/test/scene-projection.test.mjs
//
// 判据（openspec/changes/memory-scene-projection, acceptance S-ms-scene-projection）：
//   A1 已选身份的接收者请求方案卡：
//      · 卡片按该身份与授权范围选取（visible_to 不含该身份、未标 external_ok、
//        标记已撤、页不存在、正文为空的条目一律排除）；
//      · 收录项逐项注明来源与生成时间；响应全文不出现被排除页的标题/正文关键字；
//      · 同页 internal 受众不受外发标记限制（负例对照）；
//      · 永忆 harness_memory_entries 的条目同样可作为来源页被收录。
//   A2 身份未知或未选择：
//      · 未给 identity 且未显式请求通用版本 → 400 SCENE_IDENTITY_REQUIRED，明确要求先选身份
//        并列出可选身份，响应里没有任何卡片内容；
//      · 未知身份（如 ceo）→ 400 SCENE_IDENTITY_UNKNOWN，列出可选身份，不猜、不回落；
//      · 显式 generic=1 → 返回标注「通用」的通用卡（generic:true），越界条目仍排除。

import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "scene-projection-"));
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.SESSIONS_STORE_DIR = path.join(tmpRoot, "sessions-store");
fs.mkdirSync(process.env.SESSIONS_STORE_DIR, { recursive: true });

const dbModule = await import("../../db.js");
await dbModule.initDb();
const handle = () => dbModule.getDb();
const share = await import("../share-package.js");
const projection = await import("../scene-projection.js");
const { createShareRoutes } = await import("../../server/share-routes.js");

const NOW = "2027-01-01T04:00:00.000Z";
let server;
let base;
let store;
let manifest;
const ids = {};

function seedKnowledgePage({ key, title, body, rel }) {
  const id = `pg-scene-${key}`;
  handle()
    .prepare(
      `INSERT INTO knowledge_pages
         (id, rel, type, title, description, status, trust, stale, generated_by,
          generated_at, verified_by, verified_at, superseded_by, body, updated_at)
       VALUES (?, ?, 'note', ?, NULL, 'stable', 'unverified', 0, 'test',
               '2026-12-31T08:00:00.000Z', NULL, NULL, NULL, ?, '2026-12-31T08:00:00.000Z')`,
    )
    .run(id, rel, title, body);
  return id;
}

before(async () => {
  // 永忆表（sqlite 夹具最小列集，与 resolveSharePageFromDb 读取的列一致）
  handle().exec(`CREATE TABLE IF NOT EXISTS harness_memory_entries (
    entry_id TEXT PRIMARY KEY,
    title TEXT,
    body TEXT,
    source TEXT,
    scope TEXT,
    address_key TEXT,
    created_at BIGINT,
    updated_at BIGINT
  )`);
  store = new share.SharePackageStore({ db: handle(), now: () => new Date(NOW) });

  ids.a = seedKnowledgePage({
    key: "a",
    title: "A标题-ALPHA-公开结论",
    body: "A正文-ALPHA 这是可以对外说的一段结论，带来源与生成时间。",
    rel: "notes/scene-a.md",
  });
  ids.b = seedKnowledgePage({
    key: "b",
    title: "B标题-BRAVO-研发专属",
    body: "B正文-BRAVO 只该给研发身份看的内部结论。",
    rel: "notes/scene-b.md",
  });
  ids.c = seedKnowledgePage({
    key: "c",
    title: "C标题-CHARLIE-未标外发",
    body: "C正文-CHARLIE 还没被标记为可外发，内部分享照常可用。",
    rel: "notes/scene-c.md",
  });
  ids.d = seedKnowledgePage({
    key: "d",
    title: "D标题-DELTA-标记已撤",
    body: "D正文-DELTA 外发标记后来被撤销了。",
    rel: "notes/scene-d.md",
  });
  ids.g = seedKnowledgePage({
    key: "g",
    title: "G标题-GOLF-通用体验",
    body: "G正文-GOLF 不挑身份的通用说明。",
    rel: "notes/scene-g.md",
  });
  ids.e = "mem-scene-echo";
  handle()
    .prepare(
      `INSERT INTO harness_memory_entries
         (entry_id, title, body, source, scope, address_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      ids.e,
      "E标题-ECHO-永忆结论",
      "E正文-ECHO 来自永忆团队分区的一段结论。",
      JSON.stringify({ ref: "memory://yongyi/team-alpha/notes/e" }),
      "team-alpha",
      "notes/e",
      1767200000000,
      1767200000000,
    );

  // 外发标记：A/B/D/G/E 标了 external_ok；C 未标；D 随后被撤销标记。
  for (const key of ["a", "b", "g"]) store.markPageExternal(ids[key], { by: "owner@test", at: NOW });
  store.markPageExternal(ids.d, { by: "owner@test", at: NOW });
  store.revokePageMark(ids.d, { by: "owner@test", at: NOW, note: "撤回外发" });
  store.markPageExternal(ids.e, { by: "owner@test", at: NOW });

  manifest = {
    schema: "scene-card-manifest/1",
    scene: "hall-checkin",
    identities: [
      { key: "founder", label: "创业者 / 老板" },
      { key: "dev", label: "研发 / 架构师" },
      { key: "other", label: "先随便看看" },
    ],
    cards: {
      founder: {
        label: "创业者 / 老板",
        title: "潮汐 Tide · 个人版工作台",
        pct: 80,
        items: [
          { page_id: ids.a, bullet: "主结论 A" },
          { page_id: ids.b, bullet: "越界 B", visible_to: ["dev"] },
          { page_id: ids.c, bullet: "未标外发 C", visible_to: ["founder"] },
          { page_id: ids.d, bullet: "标记已撤 D", visible_to: ["founder"] },
          { page_id: "pg-scene-missing-xyz", bullet: "缺页" },
        ],
      },
      dev: {
        label: "研发 / 架构师",
        title: "千面 FACET · 多 Harness 沙箱",
        pct: 75,
        items: [
          { page_id: ids.b, bullet: "dev 的 B", visible_to: ["dev"] },
          { page_id: ids.e, bullet: "永忆结论 E" },
        ],
      },
      other: {
        label: "先随便看看",
        title: "寻数 · 通用体验包",
        pct: 60,
        items: [{ page_id: ids.g, bullet: "通用 G" }],
      },
    },
    generic: {
      label: "通用",
      title: "通用体验包（未选身份）",
      pct: 50,
      items: [
        { page_id: ids.g, bullet: "通用 G" },
        { page_id: ids.b, bullet: "越界 B", visible_to: ["dev"] },
      ],
    },
  };

  const app = express();
  app.use(express.json());
  createShareRoutes(app, { db: handle(), sceneManifests: { "hall-checkin": manifest }, now: () => new Date(NOW) });
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  try {
    handle().close();
  } catch {
    /* already closed */
  }
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

async function getCard(query, scene = "hall-checkin") {
  const res = await fetch(`${base}/api/share/scenes/${scene}/card${query ? `?${query}` : ""}`);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, body: json, text };
}

function excludedReason(card, pageId) {
  return card.excluded.find((e) => e.page_id === pageId)?.reason ?? null;
}

test("A1 已选身份 founder：只收录授权页并注明来源，越界/未标外发/撤标/缺页一律排除且不带正文", async () => {
  const r = await getCard("identity=founder&audience=external");
  assert.equal(r.status, 200);
  const card = r.body.card;
  assert.equal(card.schema, projection.SCENE_PROJECTION_SCHEMA);
  assert.equal(card.scene, "hall-checkin");
  assert.equal(card.identity, "founder");
  assert.equal(card.generic, false);
  assert.equal(card.audience, "external");
  assert.equal(card.title, "潮汐 Tide · 个人版工作台");
  assert.equal(card.pct, 80);

  // 只有 A 可给 founder（external）：其余逐项给出排除原因。
  assert.deepEqual(card.items.map((i) => i.page_id), [ids.a]);
  assert.equal(card.items[0].bullet, "主结论 A");
  assert.equal(card.items[0].source, "knowledge:notes/scene-a.md");
  assert.equal(card.items[0].generated_at, "2026-12-31T08:00:00.000Z");
  assert.match(card.items[0].excerpt, /ALPHA/);
  assert.deepEqual(card.sources, ["knowledge:notes/scene-a.md"]);
  assert.equal(card.projected_at, NOW);

  assert.equal(excludedReason(card, ids.b), "identity_out_of_scope");
  assert.equal(excludedReason(card, ids.c), "external_not_marked");
  assert.equal(excludedReason(card, ids.d), "external_mark_revoked");
  assert.equal(excludedReason(card, "pg-scene-missing-xyz"), "page_not_found");

  // 负例断言：被排除页的标题/正文关键字零命中（整段响应文本）。
  for (const leaked of ["BRAVO", "CHARLIE", "DELTA", "B标题", "C正文", "D正文"]) {
    assert.equal(r.text.includes(leaked), false, `响应不得带出被排除页关键字：${leaked}`);
  }
  // 排除项只保留 page_id + reason，不携带标题/正文等任何字段。
  for (const e of card.excluded) {
    assert.deepEqual(Object.keys(e).sort(), ["page_id", "reason"]);
  }
});

test("A1 永忆来源页：dev 身份收录 B 与永忆条目 E，来源分别注明 knowledge: 与 memory://", async () => {
  const r = await getCard("identity=dev&audience=external");
  assert.equal(r.status, 200);
  const card = r.body.card;
  assert.deepEqual(card.items.map((i) => i.page_id).sort(), [ids.b, ids.e].sort());
  const e = card.items.find((i) => i.page_id === ids.e);
  assert.equal(e.bullet, "永忆结论 E");
  assert.equal(e.source, "memory://yongyi/team-alpha/notes/e");
  assert.match(e.excerpt, /ECHO/);
  assert.equal(e.generated_at, new Date(1767200000000).toISOString());
  assert.ok(card.sources.includes("memory://yongyi/team-alpha/notes/e"));
  assert.ok(card.sources.includes("knowledge:notes/scene-b.md"));
  // founder 的 A 不在 dev 的清单里 → 不被收录（清单没有的页不会凭空出现）。
  assert.equal(card.items.some((i) => i.page_id === ids.a), false);
});

test("A1 负例对照：同页 C 在 internal 受众被收录，在 external 受众被拒（外发标记只在对外时生效）", async () => {
  const ext = await getCard("identity=founder&audience=external");
  assert.equal(excludedReason(ext.body.card, ids.c), "external_not_marked");

  const intl = await getCard("identity=founder&audience=internal");
  assert.equal(intl.status, 200);
  const card = intl.body.card;
  assert.equal(card.audience, "internal");
  // internal 受众不受外发标记约束：A/C 收录；D 的外发标记虽已被撤，内部仍按 visible_to 收录。
  assert.deepEqual(card.items.map((i) => i.page_id).sort(), [ids.a, ids.c, ids.d].sort());
  assert.equal(card.items.some((i) => i.page_id === ids.b), false);
  assert.equal(excludedReason(card, ids.b), "identity_out_of_scope");
});

test("A2 未选身份：400 明确要求先选身份并列出可选身份，响应里没有任何卡片内容，不回落默认身份", async () => {
  const r = await getCard("audience=external");
  assert.equal(r.status, 400);
  assert.equal(r.body.code, "SCENE_IDENTITY_REQUIRED");
  assert.match(r.body.error, /请先选择身份/);
  assert.match(r.body.error, /founder/);
  assert.match(r.body.error, /创业者/);
  assert.deepEqual(
    r.body.available.map((e) => e.key),
    ["founder", "dev", "other"],
  );
  assert.equal(r.body.card, undefined);
  for (const leaked of ["ALPHA", "BRAVO", "GOLF", "潮汐 Tide"]) {
    assert.equal(r.text.includes(leaked), false, `未选身份不得返回卡片内容：${leaked}`);
  }
});

test("A2 未知身份 ceo：400 列可选身份，不按相近身份猜测、不回落其它卡", async () => {
  const r = await getCard("identity=ceo&audience=external");
  assert.equal(r.status, 400);
  assert.equal(r.body.code, "SCENE_IDENTITY_UNKNOWN");
  assert.match(r.body.error, /ceo/);
  assert.match(r.body.error, /founder/);
  assert.match(r.body.error, /dev/);
  assert.match(r.body.error, /other/);
  assert.equal(r.body.card, undefined);
  for (const leaked of ["ALPHA", "BRAVO", "GOLF"]) {
    assert.equal(r.text.includes(leaked), false, `未知身份不得落到任意卡：${leaked}`);
  }
});

test("A2 显式 generic=1：返回标注「通用」的通用卡（generic:true），越界条目仍被排除", async () => {
  const r = await getCard("generic=1");
  assert.equal(r.status, 200);
  const card = r.body.card;
  assert.equal(card.generic, true);
  assert.equal(card.identity, null);
  assert.match(card.label, /通用/);
  assert.equal(card.title, "通用体验包（未选身份）");
  assert.deepEqual(card.items.map((i) => i.page_id), [ids.g]);
  assert.equal(excludedReason(card, ids.b), "identity_out_of_scope");
  assert.equal(r.text.includes("BRAVO"), false);
});

test("边界：未知场景 404 且列出已配置场景；非法受众 400；清单不合法点名位置", async () => {
  const none = await getCard("identity=founder", "no-such-scene");
  assert.equal(none.status, 404);
  assert.equal(none.body.code, "SCENE_UNKNOWN");
  assert.deepEqual(none.body.known, ["hall-checkin"]);

  const badAud = await getCard("identity=founder&audience=world");
  assert.equal(badAud.status, 400);
  assert.equal(badAud.body.code, "SCENE_AUDIENCE_INVALID");

  assert.throws(
    () => projection.validateSceneManifest({ schema: "scene-card-manifest/1", scene: "x", cards: { founder: { title: "t" } } }),
    (err) => err.code === "SCENE_MANIFEST_INVALID" && /items 必须为数组/.test(err.message),
  );
  assert.throws(
    () =>
      projection.validateSceneManifest({
        schema: "scene-card-manifest/1",
        scene: "x",
        cards: { founder: { items: [{ page_id: "p", visible_to: "founder" }] } },
      }),
    (err) => err.code === "SCENE_MANIFEST_INVALID" && /visible_to/.test(err.message),
  );

  // loadSceneManifests：坏 JSON 文件被点名；目录不存在返回 {}。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scene-manifests-"));
  fs.writeFileSync(path.join(dir, "bad.json"), "{not json", "utf8");
  assert.throws(
    () => projection.loadSceneManifests(dir),
    (err) => err.code === "SCENE_MANIFEST_INVALID" && /bad\.json/.test(err.message),
  );
  fs.rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(projection.loadSceneManifests(path.join(tmpRoot, "no-such-dir")), {});
});
