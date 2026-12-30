#!/usr/bin/env node
// ── Hosted onboarding path: real gateway + real cell, no dsh required ────────
//
// The 2026-10-17 defects all lived BETWEEN processes, which is why unit tests
// and module-level probes missed them:
//
//   ① a self-service role write landed only in the cell's store, while the
//     gateway stamps x-forwarded-roles from ITS document and the cell's
//     resolver prefers that source — the user picked a domain and every page
//     kept the default navigation;
//   ② the recipes referenced invented pack slugs while the market mints ids
//     randomly per deployment — provisioning failed "Pack version not found";
//   ③ the expert switch dereferenced a websocket that this channel never has;
//
// So this suite boots the REAL gateway over stub OIDC + a stub market and drives
// the real routes (answers → provision) exactly as the browser does. Deliberately
// NOT gated on the dsh runtime: none of the paths above needs one, and a suite
// that skips is a suite that stops finding regressions.
//
//   node scripts/test-onboarding-hosted.mjs

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { signSession } from "../server/session.js";
import { spawnTestServer } from "./lib/test-server.mjs";
import { waitForHealthy } from "./lib/wait-for-health.mjs";
import { cellCredential } from "../gateway/cell-credential.js";
import { userIdFor } from "../gateway/spawner.js";
import { writeSelfAssignment } from "../server/onboarding.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SECRET = "onboarding-hosted-secret";
const SESSION_SECRET = "onboarding-hosted-session";
// The credential a cell presents: per-cell (harden-cell-isolation 1.1), not the
// master, and it NAMES the cell whose identity the gateway derives.
const cellToken = (email) => cellCredential(SECRET, userIdFor(email));

// The market's id for 识律 · 合同审查套件: randomly minted in the real deployment
// (`randomBytes(16)` in gateway/packs.js), which is exactly why the recipe
// carries the authored NAME and the plan resolves it.
const LEGAL_PACK_ID = "J9sO_wRCgUVjbYVEqD4Pog";


function freePort() {
  return new Promise((resolve, reject) => {
    const probe = netServer();
    probe.unref();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function cookieFor(email, groups = []) {
  const now = Math.floor(Date.now() / 1000);
  return `paas_session=${signSession({ email, groups, iat: now, exp: now + 3600 }, SESSION_SECRET)}`;
}

// /api/auth/me answers from verified headers and boots the caller's cell in the
// BACKGROUND; a role write issued right after must not out-run that boot (the
// gateway derives the write target from the registered cell, which is absent
// until ensure() lands).
async function waitCellKnown(gw) {
  for (let i = 0; i < 200; i++) {
    const h = await gw.call("/healthz");
    if (h.status === 200 && h.json?.cells > 0) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("cell never became known to the gateway");
}

// Minimal OIDC discovery: createLogtoAuth fetches it once at boot and then
// verifies session cookies locally, so this is all the gateway needs.
/** 轮询 onboarding 读面直到 cell 的 DB 就绪（CI 冷启动竞态，2026-12-16）：
 *  gateway 认识 cell ≠ cell 的 DB 已打开。慢机上 /api/onboarding/answers 会先撞
 *  503 "Database unavailable"，本地快机从不复现（shard 5 红了而本地恒绿）。 */
async function waitOnboardingReady(gw, cookie) {
  for (let i = 0; i < 200; i++) {
    const h = await gw.call("/api/onboarding/profile", { cookie });
    if (h.status === 200) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("onboarding face never became ready");
}

async function startStubOidc() {
  const port = await freePort();
  const server = createServer((req, res) => {
    const base = `http://127.0.0.1:${port}`;
    res.setHeader("content-type", "application/json");
    if (req.url.includes("openid-configuration")) {
      return res.end(JSON.stringify({
        issuer: base,
        authorization_endpoint: `${base}/oidc/auth`,
        token_endpoint: `${base}/oidc/token`,
        jwks_uri: `${base}/oidc/jwks`,
        end_session_endpoint: `${base}/oidc/session/end`,
      }));
    }
    if (req.url.includes("jwks")) return res.end(JSON.stringify({ keys: [] }));
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  return { port, close: () => new Promise((r) => server.close(r)) };
}

// Stand-in for the facet service: answers the two calls the onboarding path
// makes — the name search (reference → id) and the latest-version fetch.
async function startStubMarket() {
  const port = await freePort();
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    res.setHeader("content-type", "application/json");
    if (url.pathname === "/api/packs") {
      const search = url.searchParams.get("search") || "";
      const hit = search === "识律 · 合同审查套件";
      return res.end(JSON.stringify({
        total: hit ? 1 : 0,
        page: 1,
        pageSize: 50,
        packs: hit ? [{ id: LEGAL_PACK_ID, name: "识律 · 合同审查套件", version: 1 }] : [],
      }));
    }
    if (url.pathname === `/api/packs/${LEGAL_PACK_ID}`) {
      return res.end(JSON.stringify({
        id: LEGAL_PACK_ID,
        name: "识律 · 合同审查套件",
        version: 2,
        manifest: {
          name: "识律 · 合同审查套件",
          // manifest.version is the package's semver label; the market row's
          // integer `version` above is the install revision (lib/pack-manifest.js).
          version: "2.0.0",
          skills: [],
          // The persona the recipe names as defaultExpert — the pack's own
          // manifest id, as the real 识律 · 合同审查套件 pack publishes it.
          agents: [{ id: "pack-contract-reviewer", name: "合同审查官", persona: "你是「合同审查官」——资深商事合同律师角色。" }],
        },
      }));
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  return { port, close: () => new Promise((r) => server.close(r)) };
}

async function bootGateway({ dataRoot, storeRoot, extraEnv = {} }) {
  const port = await freePort();
  const server = spawnTestServer({
    cwd: REPO,
    args: [path.join(REPO, "gateway/index.js")],
    storeRoot,
    env: {
      ...process.env,
      GATEWAY_PORT: String(port),
      GATEWAY_HOST: "127.0.0.1",
      CELL_DATA_ROOT: dataRoot,
      // No cgroup on this host (unit lane): the memory gate is meaningless —
      // the production floor stays on (harden-cell-isolation 5.2 is fail-closed).
      CELL_MEMORY_ADMISSION_FLOOR: "0",
      CELL_GATEWAY_SECRET: SECRET,
      CELL_IDLE_REAP_SECS: "0",
      CELL_START_TIMEOUT_MS: "120000",
      SESSION_SECRET,
      LOGTO_ENDPOINT: `http://127.0.0.1:${extraEnv.OIDC_PORT}`,
      LOGTO_APP_ID: "test-app",
      LOGTO_APP_SECRET: "test-secret",
      LOGTO_CLIENT_TYPE: "confidential",
      PAAS_BASE_URL: "",
      AUTH_MODE: "none",
      CLOUD_MODE: "",
      // No provider: cells serve REST without paying for an LLM.
      LLM_API_KEY: "",
      ...extraEnv,
    },
  });
  const logs = [];
  server.child.stdout.on("data", (b) => logs.push(`[out] ${b}`));
  server.child.stderr.on("data", (b) => logs.push(`[err] ${b}`));

  const base = `http://127.0.0.1:${port}`;
  await waitForHealthy(base, {
    onDead: () => server.child.exitCode !== null,
    failMessage: (waitedMs, { dead }) =>
      `${dead ? "gateway exited early" : "gateway never became healthy"} (waited ${waitedMs}ms):\n${logs.join("")}`,
  });

  const call = async (route, { method = "GET", cookie, headers = {}, body } = {}) => {
    const res = await fetch(base + route, {
      method,
      redirect: "manual",
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* html or empty */ }
    return { status: res.status, json, text };
  };

  return { base, logs, call, stop: () => server.stop() };
}

test("hosted: self-service role write lands in the gateway store and rides the headers", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "onboarding-hosted-roles-"));
  const oidc = await startStubOidc();
  const dana = cookieFor("dana@cell.test", ["users"]);
  let gw;
  try {
    gw = await bootGateway({
      dataRoot: path.join(root, "cells"),
      storeRoot: root,
      extraEnv: { OIDC_PORT: oidc.port },
    });

    // The first request boots the user's cell (listen-first: it answers before
    // any agent would be involved).
    const before = await gw.call("/api/auth/me", { cookie: dana });
    assert.equal(before.status, 200, "the cell must answer for the signed-in user; body=" + before.text.slice(0,300));
    assert.equal(before.json.roles.primary, "standard", "a fresh user starts on the default role");
    await waitCellKnown(gw);

    // The write the onboarding route performs, with the cell's OWN credential.
    // No email in the body: the gateway derives the target from the token.
    const write = await gw.call("/api/roles/self", {
      method: "POST",
      headers: { "x-cloud-gateway-secret": cellToken("dana@cell.test") },
      body: { roles: ["legal"] },
    });
    assert.equal(write.status, 200, `the self-service write must land: ${write.text}`);
    assert.equal(write.json.primary, "legal");

    // Defect ①: the NEXT request must resolve legal. Before the fix the write
    // only reached the cell's own document, the gateway's header said
    // "standard", and the resolver preferred the header.
    const after = await gw.call("/api/auth/me", { cookie: dana });
    assert.equal(after.json.roles.primary, "legal", "the gateway store now resolves legal for this user");

    const cfg = await gw.call("/api/config", { cookie: dana });
    assert.equal(cfg.json.roles.primary, "legal", "the layout chain reads the same resolved role");
    const legalNav = cfg.json.resolvedLayout.nav;
    assert.ok(Array.isArray(legalNav), `resolvedLayout.nav must be an array (got ${JSON.stringify(legalNav)})`);
    // The legal recipe resolves to the simple preset: core work surfaces stay,
    // while the technical surfaces from the full snapshot are narrowed away.
    assert.ok(legalNav.includes("chat") && legalNav.includes("apps"), `the legal recipe keeps chat + apps (got ${JSON.stringify(legalNav)})`);
    for (const hidden of ["inbox", "tasks", "fleet", "channels"]) {
      assert.ok(!legalNav.includes(hidden), `the legal recipe narrows away technical surface ${hidden} (got ${JSON.stringify(legalNav)})`);
    }

    // Divergence probe (2026-11-16): the profile endpoint must be able to SEE
    // a stored answer whose role never reached the store. Without this, that
    // state was indistinguishable from "never answered" and the live case
    // (answer [stock, legal] on 2026-10-16, role still fallback a month later)
    // could not be found by any surface.
    const prof = await gw.call("/api/onboarding/profile", { cookie: dana });
    assert.equal(prof.status, 200);
    // Here the answer and the assignment agree, so there is nothing to report.
    assert.equal(prof.json.roleDrift, null, "an aligned answer/role pair reports no drift");

    // Trust boundary and the escalation invariant.
    const forged = await gw.call("/api/roles/self", {
      method: "POST",
      headers: { "x-forwarded-email": "dana@cell.test" },
      body: { email: "dana@cell.test", roles: ["legal"] },
    });
    assert.equal(forged.status, 401, "the self channel requires a credential");

    // A body email cannot redirect the write (harden-cell-isolation 1.3).
    const victimBefore = (await gw.call("/api/auth/me", { cookie: cookieFor("victim@cell.test", ["users"]) })).json.roles.primary;
    const redirected = await gw.call("/api/roles/self", {
      method: "POST",
      headers: { "x-cloud-gateway-secret": cellToken("dana@cell.test") },
      body: { email: "victim@cell.test", roles: ["stock"] },
    });
    assert.equal(redirected.status, 200);
    const victimAfter = (await gw.call("/api/auth/me", { cookie: cookieFor("victim@cell.test", ["users"]) })).json.roles.primary;
    assert.equal(victimAfter, victimBefore, "the body email never redirects a role write");

    const escalate = await gw.call("/api/roles/self", {
      method: "POST",
      headers: { "x-cloud-gateway-secret": cellToken("dana@cell.test") },
      body: { roles: ["legal"], admin: true },
    });
    assert.equal(escalate.status, 200, escalate.text);
    assert.equal(escalate.json.admin, false, "self-service never grants the admin flag");
    assert.equal((await gw.call("/api/auth/me", { cookie: dana })).json.isAdmin, false, "and the composed answer agrees");
  } finally {
    await gw?.stop();
    await rm(root, { recursive: true, force: true }).catch(() => {});
    await oidc.close();
  }
});

test("hosted: answers resolves recipe references and provision installs without a socket", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "onboarding-hosted-prov-"));
  const oidc = await startStubOidc();
  const market = await startStubMarket();
  const erin = cookieFor("erin@cell.test", ["users"]);
  let gw;
  try {
    gw = await bootGateway({
      dataRoot: path.join(root, "cells"),
      storeRoot: root,
      extraEnv: {
        OIDC_PORT: oidc.port,
        // The market is the facet service: both the gateway's /api/packs proxy
        // and the cell's server-side install fetch address it through this base.
        FACET_BASE_URL: `http://127.0.0.1:${market.port}`,
        FACET_INTERNAL_TOKEN: "facet-internal-token",
        PACK_MARKETPLACE: "1",
      },
    });

    const me0 = await gw.call("/api/auth/me", { cookie: erin });
    assert.equal(me0.status, 200, "the cell must answer for the signed-in user");
    // Same cold-start race the other cases already handle (see
    // waitOnboardingReady's docstring): gateway knows the cell before the cell's
    // DB is open, so answers can 503 "Database unavailable" on slow CI runners
    // (measured 2026-12-17 shard 6, local 4/4 green).
    await waitOnboardingReady(gw, erin);

    // ── answers: hosted role write + a plan whose reference RESOLVED
    const answers = await gw.call("/api/onboarding/answers", {
      method: "POST",
      cookie: erin,
      body: { roles: ["legal"], note: "合同审查" },
    });
    assert.equal(answers.status, 200, `answers must be accepted: ${answers.text.slice(0, 200)}`);
    const plan = answers.json.plan;
    assert.ok(plan, "the plan must be returned with the answers");
    // Defect ②: the recipe names the pack by its authored display name; the
    // plan must carry this deployment's minted id.
    assert.equal(plan.packs[0].packId, LEGAL_PACK_ID, `the reference must resolve to the market id: ${JSON.stringify(plan.packs[0])}`);
    assert.equal(plan.packs[0].name, "识律 · 合同审查套件", "the plan carries the authored name for display");
    assert.equal(plan.degraded, false, "a fully resolved plan is not degraded");
    assert.equal(plan.defaultExpert, "pack-contract-reviewer", "the expert is the pack's own persona id");

    // Defect ①: the role took.
    assert.equal((await gw.call("/api/auth/me", { cookie: erin })).json.roles.primary, "legal");

    // ── provision: install + expert with NO websocket
    const prov = await gw.call("/api/onboarding/provision", { method: "POST", cookie: erin });
    assert.equal(prov.status, 200);
    assert.equal(prov.json.results[0].status, "installed", `the resolved pack installs: ${JSON.stringify(prov.json.results[0])}`);
    assert.equal(prov.json.results[0].packId, LEGAL_PACK_ID);
    assert.equal(prov.json.results[0].name, "识律 · 合同审查套件");

    // Defect ③: with no socket the switch used to dereference `ws.user` and
    // throw. This harness has no dsh runtime, so the roster may be empty — the
    // contract is that it never CRASHES, and a failure always names its cause
    // (a bare unexplained "failed" is what made the original defect invisible).
    const expert = prov.json.expert;
    if (expert.status === "selected") {
      assert.equal(expert.id, "pack-contract-reviewer");
    } else {
      assert.equal(expert.status, "failed");
      assert.ok(expert.error, "a socket-less failure must name its cause");
      assert.ok(!/Cannot read properties of null/.test(expert.error), `must not be the old null-deref: ${expert.error}`);
    }

    // Activation is add-only and idempotent.
    const again = await gw.call("/api/onboarding/provision", { method: "POST", cookie: erin });
    assert.equal(again.json.results[0].status, "already-installed", `re-activation installs nothing twice: ${JSON.stringify(again.json.results[0])}`);
  } finally {
    await gw?.stop();
    await rm(root, { recursive: true, force: true }).catch(() => {});
    await oidc.close();
    await market.close();
  }
});

test("hosted: a legacy shared master cannot name an actor, and the flag spares the normal path", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "onboarding-hosted-legacy-"));
  const oidc = await startStubOidc();
  const victim = cookieFor("victim@cell.test", ["users"]);
  let gw;
  try {
    gw = await bootGateway({
      dataRoot: path.join(root, "cells"),
      storeRoot: root,
      extraEnv: { OIDC_PORT: oidc.port, CELL_CREDENTIAL_LEGACY: "1" },
    });

    // Spawn the victim's cell and read the baseline role it starts on.
    const before = await gw.call("/api/auth/me", { cookie: victim });
    assert.equal(before.status, 200, before.text.slice(0, 300));
    const baseline = before.json.roles.primary;
    await waitCellKnown(gw);
    await waitOnboardingReady(gw, victim);

    // The flaw: the shared master names no actor, so taking the target from
    // body.email lets any holder of that one secret impersonate any user.
    const forged = await gw.call("/api/roles/self", {
      method: "POST",
      headers: { "x-cloud-gateway-secret": SECRET },
      body: { email: "victim@cell.test", roles: ["stock"] },
    });
    assert.equal(forged.status, 401, `the legacy master must not write roles: ${forged.text}`);
    const afterForged = await gw.call("/api/auth/me", { cookie: victim });
    assert.equal(afterForged.json.roles.primary, baseline, "a body email never redirects a role write");

    // The safe path is untouched by the flag: a per-cell credential still writes.
    const scoped = await gw.call("/api/roles/self", {
      method: "POST",
      headers: { "x-cloud-gateway-secret": cellToken("victim@cell.test") },
      body: { roles: ["legal"] },
    });
    assert.equal(scoped.status, 200, scoped.text);
    assert.equal(scoped.json.primary, "legal");

    // The real caller (the cell's onboarding write) keeps working under the flag.
    const answers = await gw.call("/api/onboarding/answers", {
      method: "POST",
      cookie: victim,
      body: { roles: ["stock"] },
    });
    assert.equal(answers.status, 200, answers.text.slice(0, 300));
    assert.equal((await gw.call("/api/auth/me", { cookie: victim })).json.roles.primary, "stock");
  } finally {
    await gw?.stop();
    await rm(root, { recursive: true, force: true }).catch(() => {});
    await oidc.close();
  }
});

test("hosted: the role write never carries an identity in the body, even under the legacy flag", async () => {
  const sent = [];
  const fetchImpl = async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return { ok: true, json: async () => ({}) };
  };
  const env = {
    CLOUD_MODE: "1",
    CELL_GATEWAY_SECRET: "per-cell-token",
    CELL_ID: "victim-cell",
    CELL_CREDENTIAL_LEGACY: "1",
  };
  const wrote = await writeSelfAssignment({ email: "victim@cell.test", roles: ["stock"], env, fetchImpl });
  assert.equal(wrote.ok, true, JSON.stringify(wrote));
  assert.deepEqual(sent[0], { roles: ["stock"] }, "no email rides the wire, with or without the legacy flag");

  const noCellId = await writeSelfAssignment({ email: "victim@cell.test", roles: ["stock"], env: { ...env, CELL_ID: "" }, fetchImpl });
  assert.match(noCellId.error, /CELL_ID/, "without a cell id the write fails closed instead of naming an actor in the body");
  assert.equal(sent.length, 1, "the refused call never reached the gateway");
});
