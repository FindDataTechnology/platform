// facet marketplace.json 端点（add-ecosystem-bridge 2.5；wire-marketplace-json-curation）
// 公开面形状：可见性收录（public 且非 unlisted；策展只呈现）、白名单覆写、插件树
// （plugin.json/SKILL.md/README）、缓存头。
// 运行：node --test scripts/test-facet-marketplace-json.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { pathToFileURL } from "node:url";

const MOD = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "facet", "marketplace-json.js");
const { registerMarketplaceJson } = await import(pathToFileURL(MOD).href);
const packsMod = await import(pathToFileURL(path.join(path.dirname(new URL(import.meta.url).pathname), "..", "gateway", "packs.js")).href);
const { lineOf } = await import(pathToFileURL(path.join(path.dirname(new URL(import.meta.url).pathname), "..", "lib", "pack-category-lines.js")).href);

async function boot({ officialAuthors = [] } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "facet-mkt-"));
  const registry = packsMod.createPackRegistry({ file: path.join(dir, "packs.db") });
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  registerMarketplaceJson(app, { registry, resolveUser: () => null, officialAuthors });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.on("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const cleanup = async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  };
  return { registry, base, cleanup };
}

const MANIFEST = (n) => ({
  name: `Pack ${n}`,
  description: `${n} 描述`,
  skills: [{ name: `skill-${n}`, description: `技能 ${n}`, content: `\n# ${n} 正文\n` }],
  mcpServers: n === "A" ? [{ registryName: "law-bench", requiredGroup: "legal" }] : [],
});

async function seed(registry) {
  const a = registry.publish({ email: "op@finddata.tech", manifest: MANIFEST("A") });
  const b = registry.publish({ email: "op@finddata.tech", manifest: MANIFEST("B") });
  const c = registry.publish({ email: "op@finddata.tech", manifest: MANIFEST("C") });
  registry.setUnlisted({ email: "op@finddata.tech", id: b.id });
  return { a, b, c };
}

test("marketplace.json：公开非 unlisted 在列（可见性判据）、unlisted 缺席、缓存头 ≤1h", async () => {
  const { registry, base, cleanup } = await boot();
  try {
    const { a, c } = await seed(registry);
    const r = await fetch(`${base}/api/marketplace/marketplace.json`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("cache-control") || "", /max-age=(\d+)/);
    assert.ok(Number(r.headers.get("cache-control").match(/max-age=(\d+)/)[1]) <= 3600);
    // 入列判据是**可见性**，不是策展（7849cec9f，2026-11-20：策展只决定呈现，
    // 不能决定一份材料是否进清单）。seed 里 A/B/C 都公开、B 被 setUnlisted，
    // 所以默认清单 = A、C（顺序见下）；插件树直链照旧可取。
    const doc0 = await r.json();
    assert.deepEqual(doc0.plugins.map((p) => p.name).sort(), [a.id, c.id].sort());
    const tree = await fetch(`${base}/api/marketplace/packs/${a.id}/v1/.claude-plugin/plugin.json`);
    assert.equal(tree.status, 200);
    // 加策展（category）不改变入列集合，只改呈现字段：category 归位到线词。
    registry.setCuration({ id: a.id, actor: { email: "op@finddata.cloud", admin: true }, category: "legal", featured: false });
    const doc1 = await (await fetch(`${base}/api/marketplace/marketplace.json`)).json();
    assert.deepEqual(doc1.plugins.map((p) => p.name).sort(), [a.id, c.id].sort());
    const e1 = doc1.plugins.find((p) => p.name === a.id);
    assert.equal(e1.source, `./packs/${a.id}/v1`);
    // 投影归位 (add-legacy-pack-rebrand 2.x): the plugin manifest's category rides
    // the归位 LINE word, not the stored slug — assert against the mapping itself so
    // a deployment override (PACK_CATEGORY_LINES) keeps this honest.
    assert.equal(e1.category, lineOf("legal"));
    assert.equal(e1.featured, false);
    // featured 单独为真同样只改呈现，不改入列。
    registry.setCuration({ id: c.id, actor: { email: "op@finddata.cloud", admin: true }, category: "", featured: true });
    const doc2 = await (await fetch(`${base}/api/marketplace/marketplace.json`)).json();
    assert.deepEqual(doc2.plugins.map((p) => p.name).sort(), [a.id, c.id].sort());
    const e2 = doc2.plugins.find((p) => p.name === c.id);
    assert.equal(e2.category, "");
    assert.equal(e2.featured, true);
  } finally { await cleanup(); }
});

test("FACET_MARKETPLACE_PACK_IDS 白名单覆写（可列未策展包，不经策展二次过滤）", async () => {
  const { registry, base, cleanup } = await boot();
  process.env.FACET_MARKETPLACE_PACK_IDS = "";
  try {
    const { a, b, c } = await seed(registry); // 全部未策展
    process.env.FACET_MARKETPLACE_PACK_IDS = `${b.id},${c.id}`;
    const doc = await (await fetch(`${base}/api/marketplace/marketplace.json`)).json();
    // 覆写语义：未策展的 c 在册即列；可见性门独立于白名单（unlisted 的 b 仍缺席）。
    assert.deepEqual(doc.plugins.map((p) => p.name), [c.id]);
    process.env.FACET_MARKETPLACE_PACK_IDS = a.id;
    const doc2 = await (await fetch(`${base}/api/marketplace/marketplace.json`)).json();
    assert.deepEqual(doc2.plugins.map((p) => p.name), [a.id]);
  } finally {
    delete process.env.FACET_MARKETPLACE_PACK_IDS;
    await cleanup();
  }
});

test("插件树：plugin.json / SKILL.md（带 frontmatter）/ README（MCP 指引）", async () => {
  const { registry, base, cleanup } = await boot();
  try {
    const { a } = await seed(registry);
    const pj = await (await fetch(`${base}/api/marketplace/packs/${a.id}/v1/.claude-plugin/plugin.json`)).json();
    assert.equal(pj.name, a.id);
    assert.equal(pj.version, "1");

    const sk = await fetch(`${base}/api/marketplace/packs/${a.id}/v1/skills/skill-A/SKILL.md`);
    assert.equal(sk.status, 200);
    const body = await sk.text();
    assert.match(body, /^---\nname: "skill-A"\ndescription: "技能 A"\n---/);
    assert.match(body, /# A 正文/);

    const rd = await fetch(`${base}/api/marketplace/packs/${a.id}/v1/README.md`);
    const readme = await rd.text();
    assert.match(readme, /law-bench/);
    assert.match(readme, /wgk- 调用键/);
    assert.doesNotMatch(readme, /"mcpServers"/); // MCP 是指引，不是插件内 server 配置

    const readmeNoMcp = await fetch(`${base}/api/marketplace/packs/${a.id}/v1/README.md`);
    assert.ok(readmeNoMcp.ok);
  } finally { await cleanup(); }
});

test("版本不可变：v2 发布后清单指 v2，v1 插件文件仍可取", async () => {
  const { registry, base, cleanup } = await boot();
  try {
    const { a } = await seed(registry);
    registry.setCuration({ id: a.id, actor: { email: "op@finddata.cloud", admin: true }, category: "legal" });
    registry.publishVersion({ email: "op@finddata.tech", id: a.id, manifest: { ...MANIFEST("A2"), skills: [{ name: "skill-A2", description: "新技能", content: "\n新正文\n" }] } });
    const doc = await (await fetch(`${base}/api/marketplace/marketplace.json`)).json();
    const entry = doc.plugins.find((p) => p.name === a.id);
    assert.equal(entry.version, "2");
    assert.equal(entry.source, `./packs/${a.id}/v2`);
    // 旧版本文件仍可取（不可变语义）
    const old = await fetch(`${base}/api/marketplace/packs/${a.id}/v1/skills/skill-A/SKILL.md`);
    assert.equal(old.status, 200);
    const missing = await fetch(`${base}/api/marketplace/packs/${a.id}/v2/skills/skill-A/SKILL.md`);
    assert.equal(missing.status, 404);
  } finally { await cleanup(); }
});

test("unlisted 包的插件树整体缺席", async () => {
  const { registry, base, cleanup } = await boot();
  try {
    const { a, b } = await seed(registry); // b 已 unlisted
    registry.setCuration({ id: a.id, actor: { email: "op@finddata.cloud", admin: true }, category: "legal" }); // 让清单非空，断言才有咬合
    const pj = await fetch(`${base}/api/marketplace/packs/${b.id}/v1/.claude-plugin/plugin.json`);
    assert.equal(pj.status, 404);
    const sk = await fetch(`${base}/api/marketplace/packs/${b.id}/v1/skills/skill-B/SKILL.md`);
    assert.equal(sk.status, 404);
    assert.ok((await (await fetch(`${base}/api/marketplace/marketplace.json`)).json()).plugins.every((p) => p.name !== b.id));
  } finally { await cleanup(); }
});

test("官方精选转正：市场投影只在 official∧adopted 时带 provenance（一人两轴）", async () => {
  // 缺陷来源（add-official-adopted-agents 3.2 真机走查）：registry.list() 的
  // summary 不带 official（路由层才注入），此面若直接读 p.official 则永远为
  // undefined → adopted 标记在任何情况下都不出现。本用例钉住修法：由 roster 自判。
  const AUTHOR = "publisher@finddatatech.cloud";
  const adoptedManifest = (n) => ({
    ...MANIFEST(n),
    provenance: {
      kind: "official-adopted",
      upstreamUrl: "https://github.com/acme/repo/tree/main/skills/x",
      upstreamName: "x",
      license: "MIT",
      revision: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      adoptedBy: AUTHOR,
      reviewedBy: AUTHOR,
      reviewedAt: "2026-10-31T00:00:00.000Z",
    },
  });

  // A) roster 命中 + adopted 记录 → 带 provenance
  {
    const { registry, base, cleanup } = await boot({ officialAuthors: [AUTHOR] });
    try {
      const pub = registry.publish({ email: AUTHOR, manifest: adoptedManifest("AD") });
      registry.setCuration({ id: pub.id, actor: { email: AUTHOR, admin: true }, category: "text" });
      const doc = await (await fetch(`${base}/api/marketplace/marketplace.json`)).json();
      const e = doc.plugins.find((p) => p.name === pub.id);
      assert.ok(e, "策展后应进清单");
      assert.deepEqual(e.provenance, { source: "official-adopted" });
    } finally { await cleanup(); }
  }

  // B) adopted 记录在，但 roster 不含该作者 → 无 provenance（作者不可自报官方）
  {
    const { registry, base, cleanup } = await boot({ officialAuthors: ["someone-else@finddata.cloud"] });
    try {
      const pub = registry.publish({ email: AUTHOR, manifest: adoptedManifest("AD2") });
      registry.setCuration({ id: pub.id, actor: { email: AUTHOR, admin: true }, category: "text" });
      const doc = await (await fetch(`${base}/api/marketplace/marketplace.json`)).json();
      const e = doc.plugins.find((p) => p.name === pub.id);
      assert.ok(e);
      assert.equal("provenance" in e, false);
    } finally { await cleanup(); }
  }

  // C) roster 命中但无 adopted 记录 → 无 provenance（官方原创不冒充转正）
  {
    const { registry, base, cleanup } = await boot({ officialAuthors: [AUTHOR] });
    try {
      const pub = registry.publish({ email: AUTHOR, manifest: MANIFEST("ORIG") });
      registry.setCuration({ id: pub.id, actor: { email: AUTHOR, admin: true }, category: "text" });
      const doc = await (await fetch(`${base}/api/marketplace/marketplace.json`)).json();
      const e = doc.plugins.find((p) => p.name === pub.id);
      assert.ok(e);
      assert.equal("provenance" in e, false);
    } finally { await cleanup(); }
  }
});

// 口径防漂移（reconcile-marketplace-admission-and-k1）：实现、注释、roadmap 三者
// 必须同为「可见性准入」——public ∧ 非 unlisted 即入列，category/featured 只决定
// 呈现。2026-11-20 的决策（7849cec9f）曾把行为改成可见性，但注释与 roadmap 仍挂
// 策展准入（category∨featured），本测试把这一自相矛盾钉死为红。
test("口径防漂移：实现=可见性准入，注释与 roadmap 不得再声称策展准入", async () => {
  // 行为锚：未策展（category 空、featured 假）的公开包必须入列。
  const { registry, base, cleanup } = await boot();
  try {
    const p = registry.publish({ email: "op@finddata.tech", manifest: MANIFEST("Z") });
    const doc = await (await fetch(`${base}/api/marketplace/marketplace.json`)).json();
    const e = doc.plugins.find((x) => x.name === p.id);
    assert.ok(e, "未策展公开包必须入列（可见性准入，不是策展准入）");
    assert.equal(e.category, "");
    assert.equal(e.featured, false);
  } finally { await cleanup(); }

  const root = path.dirname(new URL(import.meta.url).pathname);
  const src = await readFile(MOD, "utf8");
  // The roadmap is internal and kept out of the public snapshot (CI runs there);
  // skip its assertions when absent rather than crash on the missing file.
  const roadmap = await readFile(path.join(root, "..", "docs", "facet-wanxing-roadmap.md"), "utf8").catch(() => null);
  const spec = await readFile(path.join(root, "..", "openspec", "specs", "pack-marketplace", "spec.md"), "utf8");

  // 代码注释：文件头/规则注释不得再声称「admission = curated ...」。
  assert.ok(!/admission\s*=\s*curated/i.test(src), "marketplace-json.js 注释仍声称策展准入");
  assert.ok(/admission is visibility/i.test(src), "marketplace-json.js 缺少可见性准入注释锚");

  // roadmap：不得再挂「收敛到已策展」的旧判据，必须写明可见性准入。
  if (roadmap) {
    assert.ok(!/收敛到「已策展」/.test(roadmap), "roadmap 仍挂旧策展判据");
    assert.ok(/可见性准入/.test(roadmap), "roadmap 未改写为可见性准入");
  }

  // 主 spec（规范裁判）：不得再强制「策展准入 / 未策展包缺席」。
  assert.ok(!/lists public curated packs/.test(spec), "spec 仍强制策展准入（lists public curated packs）");
  assert.ok(!/Uncurated public packs SHALL be absent/.test(spec), "spec 仍强制未策展包缺席");
  assert.ok(/Admission SHALL be visibility, not curation/.test(spec), "spec 未写明可见性准入");
});
