#!/usr/bin/env node
// lane-skip: parameterized blueprint story probe — requires --story/--scenario
// (bare invocation prints usage and exits 0); not a node:test suite file.
//
// Story acceptance evidence for product-blueprints/zhiku-knowledge.yaml
// us-zk-review-publish (openspec/changes/zhiku-review-publish-evidence):
//   A1 — a pending knowledge page is queued; manager accept puts it in the
//        usable set (search + human-reviewed feed); ignore keeps it out of
//        search and out of the review queue, while the page itself still exists.
//   A2 — an internal page is invisible on the public read face until an
//        explicit publish-public; DELETE withdraws it and leaves the internal
//        page intact.
//
// Runs the real host route registration (PLATFORM_KNOWLEDGE_INPROC=1 →
// server/routes/knowledge.js → fd-knowledge HTTP routes) on a real filesystem
// bundle + SQLite index over loopback HTTP, so wiring, auth identity mapping,
// and persistence are exercised end to end (not a mocked payload object).
//
// Usage:
//   node scripts/test-zhiku-knowledge-stories.mjs --all
//   node scripts/test-zhiku-knowledge-stories.mjs --story us-zk-review-publish --scenario A1
//   node scripts/test-zhiku-knowledge-stories.mjs --story us-zk-review-publish --scenario A2
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const STORY = "us-zk-review-publish";
const SCENARIOS = ["A1", "A2"];

function parseArgs(argv) {
  const out = { all: false, story: null, scenario: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--all") out.all = true;
    else if (a === "--story") out.story = argv[++i] ?? null;
    else if (a.startsWith("--story=")) out.story = a.slice("--story=".length);
    else if (a === "--scenario") out.scenario = argv[++i] ?? null;
    else if (a.startsWith("--scenario=")) out.scenario = a.slice("--scenario=".length);
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));

if (args.all) {
  let failed = false;
  for (const scenario of SCENARIOS) {
    const child = spawnSync(process.execPath, [SELF, "--story", STORY, "--scenario", scenario], {
      stdio: "inherit",
      env: process.env,
    });
    if (child.status !== 0) failed = true;
  }
  console.log(failed ? `✗ ${STORY}: at least one scenario failed` : `✓ ${STORY}: A1 + A2 passed`);
  process.exit(failed ? 1 : 0);
}

if (args.help || !args.story || !args.scenario) {
  console.error(
    "usage: node scripts/test-zhiku-knowledge-stories.mjs --all\n" +
      "       node scripts/test-zhiku-knowledge-stories.mjs --story us-zk-review-publish --scenario A1|A2",
  );
  process.exit(0);
}

if (args.story !== STORY || !SCENARIOS.includes(args.scenario)) {
  console.error(`unknown story/scenario: ${args.story}/${args.scenario}`);
  process.exit(2);
}

async function boot() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zhiku-review-publish-"));
  process.env.PLATFORM_DATA_DIR = tmp;
  process.env.DB_PATH = path.join(tmp, "app.db");
  process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");
  process.env.KNOWLEDGE_SHARED_DIR = path.join(tmp, "shared");
  process.env.KNOWLEDGE_PUBLIC_DIR = path.join(tmp, "public");
  delete process.env.KNOWLEDGE_DEFAULT_AUDIENCE;
  delete process.env.FD_KNOWLEDGE_PROFILE;
  delete process.env.AUTH_MODE;
  // knowledge-standalone-deploy 2.1: in-process mount defaults off; this probe
  // exercises the host wrapper + package routes in one process.
  process.env.PLATFORM_KNOWLEDGE_INPROC = "1";
  // Test fixture: isolated temp SQLite (named test mode; runtime requires PG).
  process.env.PLATFORM_ALLOW_SQLITE_TESTS = "1";
  fs.mkdirSync(process.env.KNOWLEDGE_SHARED_DIR, { recursive: true });

  const express = (await import("express")).default;
  const db = await import("../db.js");
  await db.initDb();
  const { registerKnowledgeRoutes } = await import("../server/routes/knowledge.js");

  const app = express();
  app.use(express.json());
  // Stand-in for the host auth middleware: tests speak as a signed-in human
  // through x-test-user; requests without it stay anonymous (public read face).
  app.use((req, _res, next) => {
    const email = req.headers["x-test-user"];
    if (email) req.user = { email: String(email), groups: [] };
    next();
  });
  if (!registerKnowledgeRoutes({ app })) {
    throw new Error("registerKnowledgeRoutes returned false (PLATFORM_KNOWLEDGE_INPROC not enabled?)");
  }
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    tmp,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function request(base, method, urlPath, { body, user } = {}) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (user) headers["x-test-user"] = user;
  const res = await fetch(base + urlPath, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, body: json, text };
}

function ok(cond, msg) {
  assert.ok(cond, msg);
}

async function scenarioA1(base) {
  const manager = "manager@example.com";
  const promote = (marker, suffix) =>
    request(base, "POST", "/api/knowledge/promote", {
      user: manager,
      body: {
        title: `待审知识页 ${suffix}`,
        body: `${marker} 待审正文内容。`,
        sources: [{ id: `mem-${suffix}`, resource: `yongyi:pages/${suffix}`, title: "来源记录" }],
        promoted_from: `yongyi:pages/${suffix}`,
        type: "Decision",
      },
    });

  // ── accept path ───────────────────────────────────────────────────────────
  const promoted = await promote("reviewacceptneedle", "accept-case");
  assert.equal(promoted.status, 201, `promote failed: ${promoted.text}`);
  const acceptId = promoted.body.id;
  ok(acceptId, "promote must return the candidate id");
  assert.equal(promoted.body.page.frontmatter.promoted_from, "yongyi:pages/accept-case");

  const pendingPage = await request(base, "GET", `/api/knowledge/pages/${acceptId}`, { user: manager });
  assert.equal(pendingPage.status, 200, `pending page unreadable: ${pendingPage.text}`);
  assert.equal(pendingPage.body.page.trust, "unverified", "new promoted page starts unverified");

  let queue = await request(base, "GET", "/api/knowledge/review/queue", { user: manager });
  assert.equal(queue.status, 200, `review queue failed: ${queue.text}`);
  ok(
    queue.body.proposals.some((p) => p.conceptId === acceptId),
    "pending page must appear in the review queue",
  );

  let search = await request(base, "GET", "/api/knowledge/search?q=reviewacceptneedle", { user: manager });
  assert.equal(search.status, 200, `search failed: ${search.text}`);
  ok(
    !search.body.hits.some((h) => h.id === acceptId),
    "pending page must be hidden from search before accept",
  );

  const accepted = await request(base, "POST", `/api/knowledge/review/accept/${acceptId}`, {
    user: manager,
    body: {},
  });
  assert.equal(accepted.status, 200, `review accept failed: ${accepted.text}`);
  assert.equal(accepted.body.page.trust, "human-reviewed");
  assert.equal(accepted.body.page.verifiedBy, `human:${manager}`);

  search = await request(base, "GET", "/api/knowledge/search?q=reviewacceptneedle", { user: manager });
  assert.equal(search.status, 200);
  const acceptedHit = search.body.hits.find((h) => h.id === acceptId);
  ok(acceptedHit, "accepted page must be searchable (usable set)");
  assert.equal(acceptedHit.trust, "human-reviewed");

  queue = await request(base, "GET", "/api/knowledge/review/queue", { user: manager });
  ok(
    !queue.body.proposals.some((p) => p.conceptId === acceptId),
    "accepted page must leave the review queue",
  );

  const feed = await request(base, "POST", "/api/knowledge/feeds", {
    user: manager,
    body: { id: "feed-human-reviewed", label: "人工审核可用集", slice: { min_trust: "human-reviewed" } },
  });
  assert.equal(feed.status, 201, `feed create failed: ${feed.text}`);
  const feedSearch = await request(
    base,
    "GET",
    "/api/knowledge/feed/search?q=reviewacceptneedle&feedId=feed-human-reviewed",
    { user: manager },
  );
  assert.equal(feedSearch.status, 200, `feed search failed: ${feedSearch.text}`);
  ok(
    feedSearch.body.results.some((h) => h.id === acceptId),
    "accepted page must enter the human-reviewed usable set",
  );

  // ── ignore path ───────────────────────────────────────────────────────────
  const ignoredPromote = await promote("reviewignoreneedle", "ignore-case");
  assert.equal(ignoredPromote.status, 201, `promote failed: ${ignoredPromote.text}`);
  const ignoreId = ignoredPromote.body.id;

  queue = await request(base, "GET", "/api/knowledge/review/queue", { user: manager });
  ok(
    queue.body.proposals.some((p) => p.conceptId === ignoreId),
    "second pending page must appear in the review queue",
  );
  search = await request(base, "GET", "/api/knowledge/search?q=reviewignoreneedle", { user: manager });
  ok(!search.body.hits.some((h) => h.id === ignoreId), "second pending page starts hidden from search");

  const ignored = await request(base, "POST", `/api/knowledge/review/ignore/${ignoreId}`, {
    user: manager,
    body: { reason: "重复内容" },
  });
  assert.equal(ignored.status, 200, `review ignore failed: ${ignored.text}`);
  assert.equal(ignored.body.ok, true);
  assert.equal(ignored.body.conceptId, ignoreId);

  search = await request(base, "GET", "/api/knowledge/search?q=reviewignoreneedle", { user: manager });
  assert.equal(search.status, 200);
  ok(!search.body.hits.some((h) => h.id === ignoreId), "ignored page must not appear in search");

  queue = await request(base, "GET", "/api/knowledge/review/queue", { user: manager });
  ok(
    !queue.body.proposals.some((p) => p.conceptId === ignoreId),
    "ignored page must leave the review queue",
  );

  const feedIgnored = await request(
    base,
    "GET",
    "/api/knowledge/feed/search?q=reviewignoreneedle&feedId=feed-human-reviewed",
    { user: manager },
  );
  assert.equal(feedIgnored.status, 200);
  ok(
    !feedIgnored.body.results.some((h) => h.id === ignoreId),
    "ignored page must not enter the usable set",
  );

  const ignoredPage = await request(base, "GET", `/api/knowledge/pages/${ignoreId}`, { user: manager });
  assert.equal(ignoredPage.status, 200, "ignore must not delete the page");
  assert.equal(ignoredPage.body.page.trust, "unverified", "ignored page stays unverified");

  return [
    "A1 accept: pending page queued → accepted → trust=human-reviewed → searchable + human-reviewed feed",
    "A1 ignore: pending page queued → ignored → still hidden from search/feed, queue cleared, page kept unverified",
  ];
}

async function scenarioA2(base) {
  const manager = "manager@example.com";
  const id = "notes/internal-draft";
  const marker = "publicneedle";
  const bodyText = `${marker} 内部知识页正文，公开前不应出现在公网读面。`;

  const created = await request(base, "POST", "/api/knowledge/pages", {
    user: manager,
    body: { id, type: "Note", title: "内部知识页", body: bodyText, status: "stable" },
  });
  assert.equal(created.status, 200, `create page failed: ${created.text}`);
  assert.equal(created.body.page.id, id);

  // No publish-public yet: anonymous public read face must not see the page.
  let pub = await request(base, "GET", `/api/knowledge/public/pages/${id}`);
  assert.equal(pub.status, 404, "internal page must be invisible on the public read face before publish-public");
  let pubList = await request(base, "GET", "/api/knowledge/public/pages");
  assert.equal(pubList.status, 200);
  ok(!pubList.body.pages.some((p) => p.id === id), "internal page must not be listed publicly before publish-public");
  let health = await request(base, "GET", "/api/knowledge/public/health");
  assert.equal(health.status, 200);
  assert.equal(health.body.enabled, true, "publication dir must be configured for this scenario");
  const beforeCount = health.body.published;

  // Explicit publish-public makes it visible to anonymous readers.
  const published = await request(base, "POST", `/api/knowledge/pages/${id}/publish-public`, { user: manager });
  assert.equal(published.status, 200, `publish-public failed: ${published.text}`);
  assert.equal(published.body.page.id, id);
  assert.match(published.body.page.body, /publicneedle/);
  assert.equal(published.body.page.sources, undefined, "public projection must not leak provenance fields (sources)");
  assert.equal(published.body.page.audience, undefined, "public projection must not leak audience ACL");

  pub = await request(base, "GET", `/api/knowledge/public/pages/${id}`);
  assert.equal(pub.status, 200, `anonymous public read must succeed after publish-public: ${pub.text}`);
  assert.match(pub.body.page.body, /publicneedle/);
  pubList = await request(base, "GET", "/api/knowledge/public/pages");
  ok(pubList.body.pages.some((p) => p.id === id), "published page must appear on the public list");
  health = await request(base, "GET", "/api/knowledge/public/health");
  assert.equal(health.body.published, beforeCount + 1);

  // Internal page itself is untouched by publication.
  let internal = await request(base, "GET", `/api/knowledge/pages/${id}`, { user: manager });
  assert.equal(internal.status, 200, `internal page unreadable after publish-public: ${internal.text}`);
  assert.match(internal.body.page.body, /publicneedle/);
  assert.equal(internal.body.page.trust, "unverified", "publish-public does not verify the page");

  // DELETE withdraws the public projection.
  const withdrawn = await request(base, "DELETE", `/api/knowledge/pages/${id}/publish-public`, { user: manager });
  assert.equal(withdrawn.status, 200, `withdraw failed: ${withdrawn.text}`);
  assert.equal(withdrawn.body.ok, true);

  pub = await request(base, "GET", `/api/knowledge/public/pages/${id}`);
  assert.equal(pub.status, 404, "withdrawn page must become invisible on the public read face");
  pubList = await request(base, "GET", "/api/knowledge/public/pages");
  ok(!pubList.body.pages.some((p) => p.id === id), "withdrawn page must disappear from the public list");
  health = await request(base, "GET", "/api/knowledge/public/health");
  assert.equal(health.body.published, beforeCount);

  // Internal page survives withdrawal; the internal copy is the source of truth.
  internal = await request(base, "GET", `/api/knowledge/pages/${id}`, { user: manager });
  assert.equal(internal.status, 200, "withdraw must not delete the internal page");
  assert.match(internal.body.page.body, /publicneedle/);

  // Second withdraw is an explicit 404, not a silent success.
  const secondWithdraw = await request(base, "DELETE", `/api/knowledge/pages/${id}/publish-public`, { user: manager });
  assert.equal(secondWithdraw.status, 404);

  return [
    "A2 before publish: internal page 404 on anonymous public read face and absent from public list",
    "A2 publish-public: anonymous read returns projection (no provenance/audience leak); internal page intact",
    "A2 DELETE publish-public: page immediately 404 again; internal page retained; second DELETE is 404",
  ];
}

const { base, tmp, close } = await boot();
try {
  const checks = args.scenario === "A1" ? await scenarioA1(base) : await scenarioA2(base);
  console.log(`✓ ${STORY} ${args.scenario}`);
  for (const line of checks) console.log(`  · ${line}`);
} catch (err) {
  console.error(`✗ ${STORY} ${args.scenario}: ${err.stack || err.message || err}`);
  process.exitCode = 1;
} finally {
  await close();
  fs.rmSync(tmp, { recursive: true, force: true });
}