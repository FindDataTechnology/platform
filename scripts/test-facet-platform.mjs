#!/usr/bin/env node
// ── Facet platform tests (add-facet-platform tasks 2.2/2.3/2.5) ──────────────
//
// Module-level coverage for the S1 pieces: the anonymous open read face on
// the packs routes (public live packs only; private/unlisted invisible;
// write routes still wall), the proxy identity channel (forged forwarded
// headers are ignored without the internal credential), and 壹座's
// embedded-facet proxy (identity stamping, pass-through, unreachable→502).
//
//   node --test scripts/test-facet-platform.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import http from "node:http";
import { test } from "node:test";

const tmp = mkdtempSync(path.join(tmpdir(), "facet-"));
test.after(() => rmSync(tmp, { recursive: true, force: true }));

const { createPackRegistry, registerPackRoutes } = await import("../gateway/packs.js");
const { proxyIdentity, createResolveUser } = await import("../facet/identity.js");
const { registerFacetProxy } = await import("../gateway/facet-proxy.js");

const MANIFEST = (over = {}) => ({
  name: "Pub",
  description: "public pack",
  visibility: "public",
  tags: ["t1"],
  skills: [{ name: "s", description: "d", content: "# s" }],
  mcpServers: [],
  agents: [{ id: "a1", name: "A1", persona: "p" }],
  ...over,
});

function seedRegistry() {
  const reg = createPackRegistry({ file: path.join(mkdtempSync(path.join(tmp, "reg-")), "packs.db") });
  const pub = reg.publish({ email: "creator@x", manifest: MANIFEST() });
  const priv = reg.publish({ email: "creator@x", manifest: MANIFEST({ name: "Priv", visibility: "private" }) });
  return { reg, pub, priv };
}

function mountApp(reg, { anonymousRead, resolveUser = () => null }) {
  const app = express();
  registerPackRoutes(app, {
    registry: reg,
    resolveUser,
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "Authentication required" }),
    creatorGroups: ["creators"],
    anonymousRead,
  });
  const server = http.createServer(app);
  server.listen(0);
  return server;
}

// ── 2.3 anonymous open read face ─────────────────────────────────────────────

test("2.3 anonymousRead: public packs browsable, downloadable; private invisible; writes still 401", async () => {
  const { reg, pub, priv } = seedRegistry();
  const server = mountApp(reg, { anonymousRead: true });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const list = await (await fetch(`${base}/api/packs`)).json();
    assert.equal(list.total, 1);
    assert.equal(list.packs[0].id, pub.id);

    const detail = await (await fetch(`${base}/api/packs/${pub.id}`)).json();
    assert.equal(detail.id, pub.id);
    assert.equal(detail.manifest.skills[0].name, "s");

    const ver = await (await fetch(`${base}/api/packs/${pub.id}/versions/1`)).json();
    assert.equal(ver.version, 1);

    // skill.md was already anonymous before facet; stays so.
    const md = await (await fetch(`${base}/api/packs/${pub.id}/versions/1/skills/s.md`)).text();
    assert.match(md, /# s/);

    // Private: detail and version answer not-found, and it is absent from list.
    assert.equal((await fetch(`${base}/api/packs/${priv.id}`)).status, 404);
    assert.equal((await fetch(`${base}/api/packs/${priv.id}/versions/1`)).status, 404);

    // Write routes keep the wall.
    assert.equal((await fetch(`${base}/api/packs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ manifest: MANIFEST() }) })).status, 401);
    assert.equal((await fetch(`${base}/api/packs/${pub.id}/subscribe`, { method: "POST" })).status, 401);
  } finally {
    reg.close();
    await new Promise((r) => server.close(r));
  }
});

// ── skill-body visibility (gate-anonymous-pack-skill-bodies) ─────────────────

test("skill body visibility: private anonymous 404 (no oracle), author 200, public anonymous 200, bound token", async () => {
  process.env.PACK_SKILL_TOKEN_SECRET = "skill-token-test-secret";
  const { reg, pub, priv } = seedRegistry();
  const server = mountApp(reg, {
    anonymousRead: true,
    resolveUser: (req) => (req.headers["x-author"] === "creator@x" ? { email: "creator@x", groups: [] } : null),
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const url = (id, v = 1, s = "s.md") => `${base}/api/packs/${id}/versions/${v}/skills/${s}`;
  try {
    // public anonymous: unchanged
    const pubRes = await fetch(url(pub.id));
    assert.equal(pubRes.status, 200);
    assert.match(await pubRes.text(), /# s/);

    // private anonymous: identical to nonexistent
    const privRes = await fetch(url(priv.id));
    const ghostRes = await fetch(url("no-such-pack"));
    assert.equal(privRes.status, 404);
    assert.equal(ghostRes.status, 404);
    assert.equal(await privRes.text(), await ghostRes.text());
    assert.equal(privRes.headers.get("content-type"), ghostRes.headers.get("content-type"));
    assert.equal(privRes.headers.get("cache-control"), ghostRes.headers.get("cache-control"));

    // author reads
    const authRes = await fetch(url(priv.id), { headers: { "x-author": "creator@x" } });
    assert.equal(authRes.status, 200);
    assert.match(await authRes.text(), /# s/);
    assert.equal(authRes.headers.get("cache-control"), "private, no-store");

    // bound token: correct → 200; expired / wrong pack / wrong skill → 404
    const { signSkillToken } = await import("../lib/agent-serving.js");
    const tok = (o) => signSkillToken({ packId: priv.id, version: 1, skill: "s", secret: "skill-token-test-secret", ...o });
    assert.equal((await fetch(`${url(priv.id)}?skillToken=${encodeURIComponent(tok({}))}`)).status, 200);
    assert.equal((await fetch(`${url(priv.id)}?skillToken=${encodeURIComponent(tok({ now: Date.now() - 3600_000 }))}`)).status, 404);
    assert.equal((await fetch(`${url(priv.id)}?skillToken=${encodeURIComponent(tok({ packId: pub.id }))}`)).status, 404);
    assert.equal((await fetch(`${url(priv.id)}?skillToken=${encodeURIComponent(tok({ skill: "other" }))}`)).status, 404);

    // files route unchanged: private anonymous still 404
    assert.equal((await fetch(`${base}/api/packs/${priv.id}/versions/1/skills/s/files/x`)).status, 404);
  } finally {
    delete process.env.PACK_SKILL_TOKEN_SECRET;
    reg.close();
    await new Promise((r) => server.close(r));
  }
});

// ── version history visibility + notes (add-facet-version-history) ──────────
test("version history follows detail visibility and carries notes", async () => {
  const reg = createPackRegistry({ file: path.join(mkdtempSync(path.join(tmp, "reg-")), "packs.db") });
  const pub = reg.publish({ email: "creator@x", manifest: MANIFEST({ notes: "初版：检索骨架。" }) });
  reg.publishVersion({ email: "creator@x", id: pub.id, manifest: MANIFEST({ notes: "v2：修复超时。" }) });
  const unlisted = reg.publish({ email: "creator@x", manifest: MANIFEST({ name: "Unl" }) });
  reg.setUnlisted({ email: "creator@x", id: unlisted.id });
  const priv = reg.publish({ email: "creator@x", manifest: MANIFEST({ name: "Priv", visibility: "private", notes: "私有版注。" }) });

  const server = mountApp(reg, { anonymousRead: true });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // Public pack: the anonymous viewer lists versions newest-first, notes inline.
    const r = await fetch(`${base}/api/packs/${pub.id}/versions`);
    assert.equal(r.status, 200);
    const { versions } = await r.json();
    assert.deepEqual(
      versions.map((v) => [v.version, v.notes]),
      [
        [2, "v2：修复超时。"],
        [1, "初版：检索骨架。"],
      ],
    );
    assert.equal(typeof versions[0].publishedAt, "number");
    assert.equal(versions[0].authorEmail, "creator@x");

    // Private and unlisted: not-found for the anonymous caller — same
    // posture as the detail route (probing teaches nothing).
    assert.equal((await fetch(`${base}/api/packs/${priv.id}/versions`)).status, 404);
    assert.equal((await fetch(`${base}/api/packs/${unlisted.id}/versions`)).status, 404);
  } finally {
    reg.close();
    await new Promise((r) => server.close(r));
  }
});

test("2.3 default mount (anonymousRead off) keeps the login wall", async () => {
  const { reg } = seedRegistry();
  const server = mountApp(reg, { anonymousRead: false });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/api/packs`)).status, 401);
    assert.equal((await fetch(`${base}/api/packs/nonexistent`)).status, 401);
  } finally {
    reg.close();
    await new Promise((r) => server.close(r));
  }
});

// ── 2.2 proxy identity channel ───────────────────────────────────────────────

test("2.2 proxyIdentity: forged forwarded headers are ignored; token-gated identity resolves", () => {
  const user = { email: "u@x", groups: ["creators"] };
  const forwarded = Buffer.from(JSON.stringify(user)).toString("base64url");
  const noToken = { headers: { "x-facet-user": forwarded } };
  assert.equal(proxyIdentity(noToken, "tok"), null, "header without credential → anonymous");
  assert.equal(proxyIdentity({ headers: {} }, "tok"), null);
  assert.equal(proxyIdentity({ headers: { "x-facet-token": "wrong", "x-facet-user": forwarded } }, "tok"), null);
  assert.deepEqual(proxyIdentity({ headers: { "x-facet-token": "tok", "x-facet-user": forwarded } }, "tok"), user);

  // Garbage payloads fail closed.
  const junk = Buffer.from("not json").toString("base64url");
  assert.equal(proxyIdentity({ headers: { "x-facet-token": "tok", "x-facet-user": junk } }, "tok"), null);
  const noEmail = Buffer.from(JSON.stringify({ groups: [] })).toString("base64url");
  assert.equal(proxyIdentity({ headers: { "x-facet-token": "tok", "x-facet-user": noEmail } }, "tok"), null);

  // An un-armed channel (no token configured) is closed even for matching headers.
  assert.equal(proxyIdentity({ headers: { "x-facet-token": "tok", "x-facet-user": forwarded } }, ""), null);

  // The composite resolver prefers the proxy channel and falls to session auth.
  const resolve = createResolveUser({
    expectedToken: "tok",
    sessionAuth: (req) => (req.headers.cookie === "s=1" ? { email: "s@x", groups: [] } : null),
  });
  assert.equal(resolve({ headers: { cookie: "s=1" } }).email, "s@x");
  assert.equal(resolve({ headers: { "x-facet-token": "tok", "x-facet-user": forwarded } }).email, "u@x");
  assert.equal(resolve({ headers: {} }), null);
});

// ── 2.5 壹座 embedded-facet proxy ────────────────────────────────────────────

test("2.5 facet proxy: forwards method/body with identity stamp; 502 when facet is down", async () => {
  const seen = [];
  const app = express();
  registerFacetProxy(app, {
    base: "https://facet.internal",
    resolveUser: (req) => (req.headers.authorization === "Bearer u1" ? { email: "u@x", groups: ["g1"] } : null),
    token: "tok",
    fetchImpl: async (url, init = {}) => {
      seen.push({ url, init });
      return new Response(JSON.stringify({ ok: true, echo: init.body ? Buffer.from(init.body).toString("utf8") : null }), {
        status: url.endsWith("/api/packs") && init.method === "POST" ? 201 : 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // Anonymous browse: forwarded WITHOUT identity headers.
    const get = await fetch(`${base}/api/packs?tag=t1`);
    assert.equal(get.status, 200);
    assert.equal(seen[0].url, "https://facet.internal/api/packs?tag=t1");
    assert.equal(seen[0].init.headers["x-facet-user"], undefined);

    // Authenticated publish: identity + credential stamped, body passes.
    const post = await fetch(`${base}/api/packs`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer u1" },
      body: JSON.stringify({ manifest: MANIFEST() }),
    });
    assert.equal(post.status, 201);
    assert.equal(seen[1].init.method, "POST");
    assert.equal(seen[1].init.headers["x-facet-token"], "tok");
    // Service credentials ride verbatim (the runner's internal-route path).
    assert.equal(seen[1].init.headers.Authorization, "Bearer u1");
    const stamped = JSON.parse(Buffer.from(seen[1].init.headers["x-facet-user"], "base64url").toString("utf8"));
    assert.equal(stamped.email, "u@x");
    assert.deepEqual(stamped.groups, ["g1"]);
    const echoed = await post.json();
    assert.equal(JSON.parse(echoed.echo).manifest.name, "Pub");

    // Deep path forwards whole prefix.
    await fetch(`${base}/api/packs/someid/versions/1`);
    assert.equal(seen[2].url, "https://facet.internal/api/packs/someid/versions/1");
  } finally {
    await new Promise((r) => server.close(r));
  }

  // Facet unreachable → 502 with reason, not a hang.
  const down = express();
  registerFacetProxy(down, { base: "http://127.0.0.1:9", resolveUser: () => null, token: "", fetchImpl: fetch });
  const downServer = http.createServer(down).listen(0);
  try {
    const r = await fetch(`http://127.0.0.1:${downServer.address().port}/api/packs`);
    assert.equal(r.status, 502);
    assert.match((await r.json()).error, /unreachable/);
  } finally {
    await new Promise((r) => downServer.close(r));
  }
});

// A GET that carries a body must be forwarded without it. Real `fetch` is used
// on purpose: undici's own "Request with GET/HEAD method cannot have body" is
// the rule under test — with the bug this returns 502 and blames the upstream,
// so a stubbed fetchImpl would assert nothing.
test("2.5b facet proxy: GET carrying a body is forwarded bodyless; POST body still passes", async () => {
  const seen = [];
  const raw = express.raw({ type: "*/*" });
  const upstream = express();
  upstream.all("/api/packs/internal/runners", raw, (req, res) => {
    seen.push({ method: req.method, bytes: Buffer.isBuffer(req.body) ? req.body.length : 0 });
    res.json({ ok: true });
  });
  upstream.post("/api/packs", raw, (req, res) => {
    seen.push({ method: req.method, bytes: Buffer.isBuffer(req.body) ? req.body.length : 0 });
    res.status(201).json({ ok: true });
  });
  const upstreamServer = http.createServer(upstream).listen(0);

  const proxy = express();
  registerFacetProxy(proxy, {
    base: `http://127.0.0.1:${upstreamServer.address().port}`,
    resolveUser: () => null,
    token: "",
  });
  const proxyServer = http.createServer(proxy).listen(0);
  const proxyBase = `http://127.0.0.1:${proxyServer.address().port}`;

  // `fetch` cannot emit a GET with a body, so the client is a raw http.request —
  // the shape curl -X GET -d 'x' produces.
  const getWithBody = () =>
    new Promise((resolve, reject) => {
      const r = http.request(
        {
          host: "127.0.0.1",
          port: proxyServer.address().port,
          path: "/api/packs/internal/runners",
          method: "GET",
          headers: { "content-length": "7", "content-type": "text/plain" },
        },
        (res) => {
          const bufs = [];
          res.on("data", (b) => bufs.push(b));
          res.on("end", () => resolve({ status: res.statusCode, text: Buffer.concat(bufs).toString("utf8") }));
        },
      );
      r.on("error", reject);
      r.end("ignored");
    });

  try {
    const r = await getWithBody();
    assert.equal(r.status, 200, `GET with a body must not turn into a proxy failure: ${r.text}`);

    // Paired arm: the fix must not be "drop every body" — a POST still carries one.
    const post = await fetch(`${proxyBase}/api/packs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"a":1}',
    });
    assert.equal(post.status, 201);

    assert.deepEqual(seen, [
      { method: "GET", bytes: 0 },
      { method: "POST", bytes: 7 },
    ]);
  } finally {
    await new Promise((r) => proxyServer.close(r));
    await new Promise((r) => upstreamServer.close(r));
  }
});

// ── S2.1 MCP catalog cards ───────────────────────────────────────────────────

test("S2 mcp-catalog: 凭据声明只在声明过时随卡片出（converge-line-identity-and-keys 5.3/8.4）", async () => {
  // 这条钉的是**中段丢字段**：注册表已经把每台 server 要哪把凭据写在
  // `metadata.credential_ref` 上（registry-bridge 映射成 `credentialRef`），
  // 平台侧 `credentialRefForEntry()` 也在读它——但卡片投影若只抄五个字段，
  // 这条声明就在中途消失，于是全部条目落回同一把 `registry` 网关钥匙
  // （2026-11-14 实测：28 条市场条目、0 条带凭据声明、21 条线共用一把）。
  //
  // 两半必须同时钉住：**声明过就带**（否则链路仍然是断的）、**没声明就不带**
  // （否则公共面多出一个恒为 undefined 的键，老消费方的键集断言会红）。
  const { registerFacetMcpRoutes } = await import("../facet/mcp-catalog.js");
  const entries = [
    {
      name: "lex-ops-mcp",
      displayName: "Lex ops",
      description: "lex",
      configTemplate: { url: "https://mcp.x/lex-ops-mcp/mcp" },
      groups: [],
      credentialRef: "lex",
    },
    {
      name: "fd-quant",
      displayName: "Quant",
      description: "quant",
      configTemplate: { url: "https://mcp.x/fd-quant/mcp" },
      groups: [],
    },
  ];
  const app = express();
  registerFacetMcpRoutes(app, { resolveUser: () => null, entriesFn: () => entries });
  const server = http.createServer(app);
  server.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const body = await (await fetch(`${base}/api/mcp-catalog`)).json();
    const lex = body.servers.find((s) => s.name === "lex-ops-mcp");
    const quant = body.servers.find((s) => s.name === "fd-quant");
    assert.equal(lex.credentialRef, "lex", "声明过的凭据必须随卡片出去");
    assert.equal("credentialRef" in quant, false, "没声明就不该多出这个键");
    assert.deepEqual(
      Object.keys(quant).sort(),
      // toolCount 是 2026-11-23 加的展示字段（每张卡片都带，与凭据声明无关），
      // 所以「没声明凭据」的卡片是六字段而不是老的五字段——凭据那一半的断言
      // （credentialRef 不出现）才是本用例的判据。
      ["description", "displayName", "endpoint", "name", "requiredGroups", "toolCount"],
      "未声明凭据的卡片不带 credentialRef；toolCount 是通用字段",
    );
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("S2 mcp-catalog: anonymous sees group-less servers only; grouped visible to members; shape is card-ready", async () => {
  const { registerFacetMcpRoutes } = await import("../facet/mcp-catalog.js");
  const entries = [
    { name: "websearch", displayName: "Web Search", description: "search", configTemplate: { url: "https://mcp.x/websearch/mcp" }, groups: [] },
    { name: "law-bench", displayName: "LawBench", description: "legal", configTemplate: { url: "https://mcp.x/law-bench/mcp" }, groups: ["legal", "org123"] },
  ];
  const app = express();
  registerFacetMcpRoutes(app, {
    resolveUser: (req) => (req.headers["x-viewer"] ? { email: "u@x", groups: String(req.headers["x-viewer"]).split(",") } : null),
    entriesFn: () => entries,
  });
  const server = http.createServer(app);
  server.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const anon = await (await fetch(`${base}/api/mcp-catalog`)).json();
    assert.equal(anon.servers.length, 1);
    assert.equal(anon.servers[0].name, "websearch");
    assert.equal(anon.servers[0].endpoint, "https://mcp.x/websearch/mcp");
    assert.deepEqual(anon.servers[0].requiredGroups, []);

    const member = await (await fetch(`${base}/api/mcp-catalog`, { headers: { "x-viewer": "org123" } })).json();
    assert.equal(member.servers.length, 2);
    const law = member.servers.find((s) => s.name === "law-bench");
    assert.equal(law.displayName, "LawBench");
    assert.deepEqual(law.requiredGroups, ["legal", "org123"]);

    // A logged-in user without the group stays in the anonymous view.
    const outsider = await (await fetch(`${base}/api/mcp-catalog`, { headers: { "x-viewer": "other-org" } })).json();
    assert.equal(outsider.servers.length, 1);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// ── add-facet-infra-pages: depth view + skills catalog ──────────────────────

test("mcp depth route carries tools/provenance on demand; visibility gated; card list stays six fields", async () => {
  const { registerFacetMcpRoutes } = await import("../facet/mcp-catalog.js");
  const entries = [
    {
      name: "websearch",
      displayName: "Web Search",
      description: "search",
      configTemplate: { url: "https://mcp.x/websearch/mcp" },
      groups: [],
      toolDetails: [
        { name: "search", description: "Search the web." },
        { name: "fetch", description: "Fetch a page." },
      ],
      toolList: ["search", "fetch"],
      numTools: 2,
      license: "MIT",
      providerOrganization: "example-org",
      deployment: "remote",
      tags: ["ecosystem", "official"],
    },
    {
      name: "bare-server",
      displayName: "Bare",
      description: "no metadata declared",
      configTemplate: { url: "https://mcp.x/bare/mcp" },
      groups: [],
    },
    {
      name: "law-bench",
      displayName: "LawBench",
      description: "legal",
      configTemplate: { url: "https://mcp.x/law-bench/mcp" },
      groups: ["legal"],
      toolDetails: [{ name: "review", description: "Review a contract." }],
    },
  ];
  const app = express();
  registerFacetMcpRoutes(app, {
    resolveUser: (req) => (req.headers["x-viewer"] ? { email: "u@x", groups: String(req.headers["x-viewer"]).split(",") } : null),
    entriesFn: () => entries,
  });
  const server = http.createServer(app);
  server.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // The card list stays five fields — no tool surface rides the default payload.
    const list = await (await fetch(`${base}/api/mcp-catalog`)).json();
    assert.deepEqual(
      Object.keys(list.servers[0]).sort(),
      // toolCount 是通用卡片字段（深度路由本来也返回它，见下面 depth.toolCount 的断言），
      // 列表面带上它是同一份形状，不再有「列表少一个键」的分叉。
      ["description", "displayName", "endpoint", "name", "requiredGroups", "toolCount"].sort(),
    );
    assert.equal(list.servers[0].tools, undefined);

    // Depth: tools + provenance as declared.
    const depth = await (await fetch(`${base}/api/mcp-catalog/websearch`)).json();
    assert.deepEqual(depth.tools, [
      { name: "search", description: "Search the web." },
      { name: "fetch", description: "Fetch a page." },
    ]);
    assert.equal(depth.toolCount, 2);
    assert.equal(depth.license, "MIT");
    assert.equal(depth.providerOrganization, "example-org");
    assert.equal(depth.deployment, "remote");
    assert.deepEqual(depth.tags, ["ecosystem", "official"]);

    // Absent fields render null (honest rendering) — never invented.
    const bare = await (await fetch(`${base}/api/mcp-catalog/bare-server`)).json();
    assert.equal(bare.tools, null);
    assert.equal(bare.license, null);
    assert.equal(bare.providerOrganization, null);
    assert.equal(bare.deployment, null);

    // Group-gated entry: not-found for the anonymous caller, visible to a member.
    assert.equal((await fetch(`${base}/api/mcp-catalog/law-bench`)).status, 404);
    const member = await fetch(`${base}/api/mcp-catalog/law-bench`, { headers: { "x-viewer": "legal" } });
    assert.equal(member.status, 200);
    assert.equal((await member.json()).tools[0].name, "review");

    // Unknown name: not-found.
    assert.equal((await fetch(`${base}/api/mcp-catalog/nope`)).status, 404);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("skills catalog: provenance marks, visibility gating, read-only", async () => {
  const { registerFacetMcpRoutes } = await import("../facet/mcp-catalog.js");
  const skills = [
    {
      name: "legal-harness-init",
      displayName: "legal-harness-init",
      description: "legal skill",
      repositoryUrl: "https://github.com/cat-xierluo/legal-skills",
      author: "杨卫薪",
      version: "1.0.0",
      tags: ["legal", "chinese-law"],
      groups: [],
    },
    {
      name: "finddata-internal",
      displayName: "internal",
      description: "grouped",
      repositoryUrl: null,
      author: null,
      version: null,
      tags: [],
      groups: ["analysts"],
    },
  ];
  const app = express();
  registerFacetMcpRoutes(app, {
    resolveUser: (req) => (req.headers["x-viewer"] ? { email: "u@x", groups: String(req.headers["x-viewer"]).split(",") } : null),
    entriesFn: () => [],
    skillsFn: () => skills,
  });
  const server = http.createServer(app);
  server.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const anon = await (await fetch(`${base}/api/skills-catalog`)).json();
    assert.equal(anon.skills.length, 1);
    const sk = anon.skills[0];
    assert.equal(sk.name, "legal-harness-init");
    assert.equal(sk.repositoryUrl, "https://github.com/cat-xierluo/legal-skills");
    assert.equal(sk.author, "杨卫薪");
    assert.deepEqual(sk.tags, ["legal", "chinese-law"]);

    const member = await (await fetch(`${base}/api/skills-catalog`, { headers: { "x-viewer": "analysts" } })).json();
    assert.equal(member.skills.length, 2);
    const grouped = member.skills.find((s) => s.name === "finddata-internal");
    // Undeclared provenance stays null (renders "not declared").
    assert.equal(grouped.repositoryUrl, null);
    assert.equal(grouped.author, null);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// ── agent-service-config: the proxy's actor-header pass-through ──────────────

test("2.5 facet proxy forwards the config channel's actor headers (agent-service-config)", async () => {
  const { facetForwardHeaders } = await import("../gateway/facet-proxy.js");
  // The actor pair rides when present, is omitted when absent (inert without
  // the internal credential — trust is transitive).
  const h = facetForwardHeaders({ token: "t", actingUser: "u@x", actingGroups: "creators,admin" });
  assert.equal(h["x-acting-user"], "u@x");
  assert.equal(h["x-acting-groups"], "creators,admin");
  assert.equal(facetForwardHeaders({ token: "t" })["x-acting-user"], undefined);
  // End-to-end through the registered proxy: the upstream (facet stand-in)
  // sees the headers, and the service credential rides alongside.
  let seen = null;
  const upstream = http.createServer((req, res) => {
    seen = { actor: req.headers["x-acting-user"], groups: req.headers["x-acting-groups"], auth: req.headers.authorization };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const app = express();
  registerFacetProxy(app, {
    base: `http://127.0.0.1:${upstream.address().port}`,
    resolveUser: () => null,
    token: "facet-tok",
  });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/packs/internal/deployments/P1/a1/config`, {
      headers: { Authorization: "Bearer svc", "x-acting-user": "deployer@x", "x-acting-groups": "creators" },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(seen, { actor: "deployer@x", groups: "creators", auth: "Bearer svc" });
  } finally {
    await new Promise((r) => server.close(r));
    await new Promise((r) => upstream.close(r));
  }
});

// ── Supply annotation projection (add-mcp-annotation-overlay) ────────────────

test("facet catalog projects annotations per locale; unannotated entries stay byte-identical", async () => {
  const { registerFacetMcpRoutes } = await import("../facet/mcp-catalog.js");
  const entries = [
    {
      name: "annotated",
      displayName: "Annotated",
      description: "raw description",
      configTemplate: { url: "https://mcp.x/annotated/mcp" },
      groups: [],
      annotations: {
        human: {
          zh: { name: "注释名", summary: "中文一句话。" },
          en: { name: "Annotated name", summary: "English summary." },
        },
        tools: { do_thing: { human: { zh: { name: "做事", summary: "做一件事。" } } } },
      },
      toolDetails: [{ name: "do_thing", description: "raw tool text" }],
    },
    { name: "bare", displayName: "Bare", description: "bare desc", configTemplate: { url: "https://mcp.x/bare/mcp" }, groups: [] },
  ];
  const app = express();
  registerFacetMcpRoutes(app, { resolveUser: () => null, entriesFn: () => entries });
  const server = http.createServer(app);
  server.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const en = await (await fetch(`${base}/api/mcp-catalog?locale=en`)).json();
    const a = en.servers.find((s) => s.name === "annotated");
    assert.equal(a.annotation.name, "Annotated name");
    assert.equal(a.annotation.summary, "English summary.");
    const bare = en.servers.find((s) => s.name === "bare");
    assert.equal(bare.annotation, undefined); // unannotated → no key, shape unchanged
    assert.equal(bare.description, "bare desc");

    const ja = await (await fetch(`${base}/api/mcp-catalog?locale=ja`)).json();
    assert.equal(ja.servers.find((s) => s.name === "annotated").annotation.name, "注释名"); // ja 缺 → zh 唯一回落

    const depth = await (await fetch(`${base}/api/mcp-catalog/annotated?locale=en`)).json();
    assert.equal(depth.annotation.name, "Annotated name");
    const tool = depth.tools.find((t) => t.name === "do_thing");
    assert.equal(tool.annotation.name, "做事"); // 工具子注释，ja/en 缺 → zh
    assert.equal(tool.description, "raw tool text"); // 原文永不替换

    const bareDepth = await (await fetch(`${base}/api/mcp-catalog/bare`)).json();
    assert.equal(bareDepth.annotation, undefined);
    assert.equal(bareDepth.tools, null); // honest not-captured rendering unchanged
  } finally {
    server.close();
  }
});

// ── atomic-pack-version-publish: concurrent publish → 409 not 500 ───────────────
//
// The registry's publishVersion returns { error: "publish_conflict" } on UNIQUE
// constraint exhaustion (atomic-pack-version-publish). The route must map this
// to HTTP 409, not bubble as 500. Single publish is unaffected (returns 200).
test("atomic-pack-version-publish: route maps publish_conflict to 409", async () => {
  const { registerPackRoutes } = await import("../gateway/packs.js");
  // Fake registry that simulates a concurrent version collision
  const fakeRegistry = {
    publishVersion: () => ({ error: "publish_conflict" }),
    publish: () => ({ error: "publish_conflict" }),
  };
  const app = express();
  registerPackRoutes(app, {
    registry: fakeRegistry,
    resolveUser: () => ({ email: "creator@x", admin: false, groups: ["creators"] }),
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "Authentication required" }),
    creatorGroups: ["creators"],
    anonymousRead: false,
  });
  const server = http.createServer(app);
  server.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // New pack (POST /api/packs)
    const newPack = await fetch(`${base}/api/packs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        manifest: {
          name: "Test",
          description: "d",
          visibility: "public",
          tags: [],
          skills: [],
          mcpServers: [],
          agents: [{ id: "a1", name: "A1", persona: "p" }],
        },
      }),
    });
    assert.equal(newPack.status, 409, "new pack publish_conflict → 409");
    const npBody = await newPack.json();
    assert.equal(npBody.code, "publish_conflict");

    // Existing pack version (POST /api/packs with packId in body)
    const existingPack = await fetch(`${base}/api/packs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        packId: "some-id",
        manifest: {
          name: "Test v2",
          description: "d",
          visibility: "public",
          tags: [],
          skills: [],
          mcpServers: [],
          agents: [{ id: "a1", name: "A1", persona: "p" }],
        },
      }),
    });
    assert.equal(existingPack.status, 409, "version publish_conflict → 409");
    const epBody = await existingPack.json();
    assert.equal(epBody.code, "publish_conflict");
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// Single publish still works (not affected by conflict handling)
test("atomic-pack-version-publish: single publish returns 200", async () => {
  const { createPackRegistry, registerPackRoutes } = await import("../gateway/packs.js");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");

  const dir = mkdtempSync(join(tmpdir(), "pack-test-"));
  const reg = createPackRegistry({ file: join(dir, "packs.db") });
  const app = express();
  registerPackRoutes(app, {
    registry: reg,
    resolveUser: () => ({ email: "creator@x", admin: false, groups: ["creators"] }),
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "Authentication required" }),
    creatorGroups: ["creators"],
    anonymousRead: false,
  });
  const server = http.createServer(app);
  server.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // First publish (new pack)
    const first = await fetch(`${base}/api/packs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        manifest: {
          name: "Test Pack",
          description: "desc",
          visibility: "public",
          tags: ["t1"],
          skills: [{ name: "s", description: "d", content: "# s" }],
          mcpServers: [],
          agents: [{ id: "a1", name: "A1", persona: "p" }],
        },
      }),
    });
    assert.equal(first.status, 200, "first publish → 200");
    const body = await first.json();
    assert.equal(body.version, 1);
    assert.ok(body.id);

    // Second publish (new version)
    const second = await fetch(`${base}/api/packs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        packId: body.id,
        manifest: {
          name: "Test Pack v2",
          description: "desc",
          visibility: "public",
          tags: ["t1"],
          skills: [{ name: "s", description: "d", content: "# s" }],
          mcpServers: [],
          agents: [{ id: "a1", name: "A1", persona: "p" }],
        },
      }),
    });
    assert.equal(second.status, 200, "second publish → 200");
    const body2 = await second.json();
    assert.equal(body2.version, 2);
    assert.equal(body2.id, body.id);
  } finally {
    await new Promise((r) => server.close(r));
    reg.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
