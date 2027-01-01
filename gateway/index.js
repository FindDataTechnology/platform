#!/usr/bin/env node
// ── Cloud gateway ────────────────────────────────────────────────────────────
//
// The hosted deployment's only reachable surface. It authenticates every
// request through Logto, routes each session to the requesting user's cell
// (starting one on that user's first traffic), and reverse-proxies HTTP and
// WebSocket traffic there with the verified identity injected.
//
// It holds no per-user data — everything stateful lives in the cells it
// starts, which is what keeps the blast radius of a bug here small and the
// Phase 3 swap (a k8s client in place of the spawner) contained.
//
//   node gateway/index.js        # see .env.example, "Hosted cells"

import "dotenv/config";
import express from "express";
import http from "node:http";
import path from "node:path";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { healthIdentity } from "../server/logto-auth.js";
import { meetingCapability } from "../server/meeting-capability.js";
import {
  applySpaHeaders,
  hasBrowserSession,
  SHELL_CACHE_CONTROL,
  shellHtmlForVisitor,
  stripCopilotLoader,
} from "../lib/spa-static-headers.js";
import { sendDomainsCatalog } from "../lib/domains-catalog.js";
import { kernelSummary } from "../lib/substrate-kernel.js";
import { getPublicProjection, listPublicProjections, publicationEnabled } from "../knowledge-publication.js";
import { createCellRegistry, userIdFor } from "./spawner.js";
import { createIdentity } from "./identity.js";
import { createWarmHandler } from "./warm.js";
import { createCellRegistryDb, registryDbFire } from "./cell-registry.js";
import { createDutyRing } from "./duty-ring.js";
import { createPrewarmPass } from "./prewarm.js";
import { unwakeableCells } from "../lib/cell-lifecycle.js";
import { publicError , redactDetail} from "../lib/error-redaction.js";
import { createCellReportDoor, createDesiredFleetDoor } from "./cell-report.js";
import { createFleetMachinesStore } from "./fleet-machines-store.js";
import { registerFleetMachineRoutes } from "./fleet-machines-routes.js";
import { createTeamDirectory, registerTeamDirectoryRoutes, cellCardSampler } from "./team-directory.js";
import { cellIdFor } from "../server/team-card.js";
import { rm } from "node:fs/promises";
import { forwardedHeaders, machineHeaders, proxyBufferedBody, proxyHttp, proxyUpgrade, readBodyBounded, respondCellStartFailure } from "./proxy.js";
import { decideMandateDoor, MANDATE_OWNER_HEADER, MANDATE_VERDICT_PATH } from "./mandate-door.js";
import { decideInputRequestDoor, INPUT_REQUEST_MCP_PATH, INPUT_REQUEST_OWNER_HEADER } from "./input-request-door.js";
import { decideRunnerFleetDoor, FLEET_OWNER_HEADER, RUNNER_FLEET_PATH_RE } from "./runner-fleet-door.js";
import { decideMarketingCollectDoor, MARKETING_COLLECT_PATH as MARKETING_COLLECT_DOOR_PATH } from "./marketing-collect-door.js";
import { decideRunReadoutDoor, RUN_READOUT_PATH, RUN_READOUT_TOKEN_HEADER } from "./run-readout-door.js";
import { decideFleetServiceDoor, FLEET_SERVICE_PATH_RE, FLEET_SERVICE_TOKEN_HEADER, FLEET_SERVICE_OWNER_HEADER } from "./fleet-service-door.js";
import { renderBindCodePage } from "./mp-bind-page.js";
import { createShareRegistry, createRateLimiter } from "./share.js";
import { createPackRegistry, registerPackRoutes } from "./packs.js";
import { mergeUsageRows } from "./usage-union.js";
import { registerVendorRoutes } from "./vendors.js";
import { registerOnboardingRoutes } from "./vendor-onboarding.js";
import { registerMarketRoutes } from "./market.js";
import { registerFacetProxy, registerPublicArtifactFace, publicArtifactRefs, publicArtifactRoots } from "./facet-proxy.js";
import { createRoleStore, makeIsAdminUser } from "./roles.js";
import { createLayoutStore } from "./layout.js";
import { GATEWAY_SECRET_HEADER } from "../server/auth.js";
import { cellCredential, legacyMasterMatches, verifyCellCredential } from "./cell-credential.js";
import { registerErpProxyRoutes } from "../server/routes/erp-proxy.js";
import { registerDomainOpsRoutes } from "../server/routes/domain-ops.js";
import { isBusinessRole } from "../server/roles.js";
// wanxing mount 摘挂（unify-wanxing-a2a-face 4.x）：卡片/目录/管理路由的唯一出面
// 是萬星 facade（wanxing.finddatatech.cloud，fd-wanxing 仓）；platform 域不再挂载。
import { registerZhiyuRoutes } from "./zhiyu/index.js";
import { createServingResolver } from "./serving-resolver.js";
import { createAccountRoomSeeder } from "./account-room-seeder.js";
import { installProcessGuards } from "./process-guards.js";
import { createVoiceRoute } from "./zhiyu/voice-route.js";
import { registerFleetRoomBridge } from "./fleet-room-bridge.js";
import { createZhiyuAgentLane } from "./zhiyu/agent-lane.js";
import { createZhiyuPersonaLane } from "./zhiyu/persona-lane.js";
import { createCellFleetReporter } from "./fleet-cells.js";
import { registerOwnerCellsRoute } from "./fleet-board.js";
import { registerMemoryFaceRoute } from "./memory-face.js";
import { openBroadcastCenter } from "./broadcast-center.js";
import { registerBroadcastRoutes } from "./routes-broadcast.js";
import { registerEnvironmentRoutes } from "../server/routes/environments.js";
import { openLedgerDb } from "../lib/environment-snapshot-ledger.js";
import { createBrowserLaneHealthProbe } from "../lib/browser-lane-health.js";
import { createProcMemorySampler } from "../lib/proc-memory.js";
import { createBotWebhookRouter } from "./bot-webhooks.js";
import Database from "better-sqlite3";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.GATEWAY_PORT || 3080);
// The gateway IS the public surface, so it binds where the proxy/ingress can
// reach it. The cells it starts are loopback-only regardless.
const HOST = process.env.GATEWAY_HOST || "0.0.0.0";
const SECRET = String(process.env.CELL_GATEWAY_SECRET || "");
const DATA_ROOT = path.resolve(process.env.CELL_DATA_ROOT || "cell-data");
// 0 = never reap: cells stay resident once started (the default contract).
const IDLE_REAP_SECS = Number(process.env.CELL_IDLE_REAP_SECS || 0);
const START_TIMEOUT_MS = Number(process.env.CELL_START_TIMEOUT_MS || 60_000);
const startedAt = Date.now();

// The per-cell credential the gateway presents in each cell's direction
// (harden-cell-isolation 1.1). Cells hold only their own; this closure can
// mint any, which is exactly why it must never leave this process.
const credentialForEmail = (email) => cellCredential(SECRET, userIdFor(email));
const credentialForCell = (cellId) => cellCredential(SECRET, cellId);

if (!SECRET) {
  console.error("[gateway] CELL_GATEWAY_SECRET is required — cells reject identity headers without it");
  process.exit(1);
}

// Tenant data root (harden-cell-isolation 4.1): production MUST point at the
// persistent volume. A silent fall back to the container's writable layer is
// how a release wipes every tenant, so production without it does not start.
if (process.env.NODE_ENV === "production" && !process.env.CELL_DATA_ROOT) {
  console.error("[gateway] CELL_DATA_ROOT is required in production (tenant cells must live on the persistent volume)");
  process.exit(1);
}

// Identity path (Logto cookie + mini-program/app tokens), shared with the
// shard router entry — one resolver, so no front door can drop a client kind.
const { logtoAuth, mpBindings, mpAuth, appAuth, resolveUser } = await createIdentity({ dataRoot: DATA_ROOT });

// add-cell-lifecycle 3.x: the durable store, constructed once and shared by
// the spawner (spawn/suspend/destroy beats) and the duty ring (wake). A
// rolled gateway rebuilds the demand surface from it — rolling no longer
// silences fleets until their owners return. CELL_REGISTRY_DISABLE=1 keeps
// the byte-for-byte legacy world (tests pinning the old spawner behavior).
const cellRegistryDb = process.env.CELL_REGISTRY_DISABLE === "1"
  ? null
  : createCellRegistryDb({ file: path.join(DATA_ROOT, "cells-registry.db") });

// Memory admission floor (harden-platform-memory-carrier): ONE threshold read
// shared by the spawner's residency gate and the /api/monitoring/memory face,
// so what the cockpit ambers against is exactly what the gate enforces. 0
// disables the gate entirely.
const CELL_MEMORY_FLOOR = Number(process.env.CELL_MEMORY_ADMISSION_FLOOR ?? 0.15);
// Default wake footprint (add-wake-budget-admission): the contribution booked
// for a residency with NO archived footprint (first provision, first wake
// after a hard kill). 0 disables the default — such wakes degrade to the
// legacy current-only judgment. Byte-counted in the same ledger as archives.
const CELL_WAKE_DEFAULT_FOOTPRINT_MB = Number(process.env.CELL_WAKE_DEFAULT_FOOTPRINT_MB ?? 512);
// Footprint TTL (fix-stale-wake-footprint): how long an archived wake footprint
// stays authoritative. Past this age the archive is ignored and the wake is
// judged on the default footprint (then re-measured at the next park) — without
// it a high-water mark from a heavier era permanently refuses the very wake that
// would refresh it. 0 disables expiry.
const CELL_FOOTPRINT_TTL_MS = Number(process.env.CELL_FOOTPRINT_TTL_MS ?? 6 * 60 * 60 * 1000);
// One sampler for the whole process: the gate, the read face, and any future
// reader share one TTL-cached /proc scan (高频请求不放大扫描开销).
// Shared browser lane reachability (slim-browser-lane-footprint 3.2): once the
// lane is one pod-level service, "is the browser lane up?" can only be answered
// by the service itself. Unconfigured deployments (desktop, single-process)
// report configured:false and every face simply omits the row.
const browserLaneProbe = createBrowserLaneHealthProbe({ env: process.env });

const procMemorySampler = createProcMemorySampler({
  ttlMs: Number(process.env.CELL_MEMORY_SAMPLE_TTL_MS || 2000),
});

// Live proxied WebSockets per cell, owned HERE because the gateway is what
// accepts them. The idle reaper reads it through `isActive` below: a chat sits
// on its socket without issuing any HTTP request, so counting traffic alone
// reaped cells mid-turn (and, with a short window, mid-boot).
const liveSockets = new Map();
// In-flight HTTP/SSE requests per cell. A streaming turn lasts minutes with no
// new ensure(), so WebSocket-only liveness let the reaper SIGTERM the cell
// under the response (fix-idle-reap-http-inflight).
const liveRequests = new Map();

const registry = createCellRegistry({
  dataRoot: DATA_ROOT,
  secret: SECRET,
  startTimeoutMs: START_TIMEOUT_MS,
  idleReapSecs: IDLE_REAP_SECS,
  isActive: (cellId) => (liveSockets.get(cellId) ?? 0) > 0 || (liveRequests.get(cellId) ?? 0) > 0,
  // Residency memory gate (harden-platform-memory-carrier): refuse new
  // residency below the floor; metrics failure fails open inside the spawner.
  procMemory: procMemorySampler,
  memoryFloor: CELL_MEMORY_FLOOR,
  wakeDefaultFootprintMb: CELL_WAKE_DEFAULT_FOOTPRINT_MB,
  footprintTtlMs: Number.isFinite(CELL_FOOTPRINT_TTL_MS) ? CELL_FOOTPRINT_TTL_MS : 6 * 60 * 60 * 1000,
  // Demo-cell bounds (openspec: mp-demo-mode): how many demo cells may run at
  // once, and how idle one may sit before it is stopped AND deleted —
  // independent of the account-cell contract above.
  demoMaxCells: Number(process.env.MP_DEMO_MAX_CELLS || 3),
  demoIdleReapSecs: Number(process.env.MP_DEMO_IDLE_SECS || 900),
  // CELL_SERVER_ENTRY defaults to the real cell; tests point it at a stub so
  // the identity/routing contract can be exercised without booting dsh.
  serverEntry: process.env.CELL_SERVER_ENTRY || path.join(REPO, "server.js"),
  // Cells run with a per-user cwd under their own data root; bundled read-only
  // code and assets resolve from the image via repoRoot() (paths.js), and their
  // writes are confined to their own data root (proven by
  // scripts/test-cell-containment.mjs).
  env: process.env,
  // Per-cell worker-pool cap override (TASK_WORKER_MAX_BY_CELL): JSON map
  // {"email": max} — only cells whose owner is listed get CELL_TASK_WORKER_MAX set;
  // all others fall back to the deployment-level TASK_WORKER_MAX.
  cellWorkerMaxFor: (() => {
    try {
      const map = JSON.parse(process.env.TASK_WORKER_MAX_BY_CELL || "{}");
      return (user) => {
        const n = Number(map[user.email]);
        return Number.isInteger(n) && n >= 0 ? n : null;
      };
    } catch { return null; }
  })(),
  ...(cellRegistryDb ? { registryDb: cellRegistryDb, initialPolicy: "on_demand" } : {}),
});

// Duty ring (add-cell-lifecycle 3.2): suspended on_demand cells wake when
// their persisted schedules come due — the cron-exemption that used to pin
// every fleet cell resident is superseded (spec 3.4 transition bridge).
// Decisions read persistence only; spawning stays spawner's business.
const dutyRing = cellRegistryDb
  ? createDutyRing({
      registryDb: cellRegistryDb,
      dataRoot: DATA_ROOT,
      ensure: (user) => registry.ensure(user),
      spawnGate: Number(process.env.CELL_DUTY_SPAWN_GATE || 4),
      tickMs: Number(process.env.CELL_DUTY_TICK_MS || 60_000),
    })
  : null;
dutyRing?.start();

// Post-roll pre-warm (openspec: copilot-wake-latency 5.1): a roll parks every
// cell as `suspended`, so the first human to type eats the cold start. Warm the
// recently-active, on-demand, owned cells once, bounded and after boot settles.
if (cellRegistryDb) {
  const prewarm = createPrewarmPass({
    list: () => cellRegistryDb.all(),
    ensure: (user) => registry.ensure(user),
    log: (line) => console.log(line),
  });
  const timer = setTimeout(() => void prewarm.run(), 5_000);
  timer.unref?.();
}

// Cell fleet telemetry (unify-wanxing-management-plane): read-only short-term
// execution visibility for the 萬星 board. The gateway samples each live
// cell's task stats and relays cell_stats to the fleet ingest — inert without
// FLEET_INGEST_URL/TOKEN (zero behavior change), and one-directional by
// construction: no control action rides this channel into a cell.
const cellFleetReporter = createCellFleetReporter({ registry, secret: credentialForCell });
if (cellFleetReporter) {
  console.log("[gateway] cell fleet telemetry armed (FLEET_INGEST_URL)");
}

// ── Mini-program / app identity ────────────────────────────────────────────
// Built by createIdentity() above (gateway/identity.js): the binding store,
// the wx.login exchange and app device pairing all live there, next to the
// Logto cookie resolver they share a user shape with.

const app = express();
const server = http.createServer(app);

// Login, callback, logout. The gateway is the sole Logto client in this
// deployment; cells never talk to the identity provider.
logtoAuth.register(app);

// Money the reaper can see: any authenticated request holds its cell active
// until the response closes, so a long SSE/HTTP turn is never reaped mid-flight
// (fix-idle-reap-http-inflight). Anonymous and static traffic counts nothing.
app.use((req, res, next) => {
  let user = null;
  try { user = resolveUser(req); } catch { /* malformed credentials are anonymous */ }
  if (!user?.email) return next();
  const cellId = userIdFor(user.email);
  liveRequests.set(cellId, (liveRequests.get(cellId) ?? 0) + 1);
  let done = false;
  const release = () => {
    if (done) return;
    done = true;
    const next = (liveRequests.get(cellId) ?? 1) - 1;
    if (next > 0) liveRequests.set(cellId, next);
    else liveRequests.delete(cellId);
  };
  res.once("close", release);
  next();
});

// Browsers get sent to login; anything programmatic gets a 401 it can act on.
// The path decides, not `Accept`: a fetch with `Accept: */*` still "accepts"
// HTML, so content negotiation alone would answer JSON clients with a redirect.
function rejectUnauthenticated(req, res) {
  const programmatic = req.path.startsWith("/api/") || req.path.startsWith("/external/");
  if (!programmatic && req.accepts("html")) return res.redirect("/auth/login");
  return res.status(401).json({ error: "Authentication required" });
}

// resolveUser() (Logto cookie + MP/app Bearer) is built by createIdentity().

// Anonymous deployment config (add-login-hero 6.2). The pre-login page reads
// GET /api/config to render branding (company name, icon, footer, and the
// loginHero slots) BEFORE it has any identity — that is the whole point of
// the branding surface. The catch-all below would 401 this route, so the
// gateway answers it directly from env, mirroring the cell's stored→env→null
// resolution for the env half. Deployment-level values only: nothing here is
// per-user, which is why it is safe to serve anonymously.
//
// Authenticated requests fall through to the cell (next()), which owns the
// stored branding — and whose boot-on-first-request behavior the routing
// contract depends on.
function brandingEnv(envName) {
  return (process.env[envName] || "").trim() || null;
}
function loginHeroEnv() {
  const raw = (process.env.LOGIN_HERO || "").trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    console.warn("[gateway] LOGIN_HERO is not valid JSON; ignoring");
    return null;
  }
}
app.get("/api/config", async (req, res, next) => {
  if (resolveUser(req)?.email) return next();
  res.json({
    documentsEnabled: true,
    // The gateway owns the zhiyu room kernel and `/api/zhiyu/notifications`
    // (registerZhiyuRoutes below), so the unread poll is always serviceable on
    // a gateway-fronted deployment. A single-process deployment reports its
    // own zhiyu mount state from server/routes/misc.js.
    zhiyuEnabled: true,
    // Substrate kernel seam status (facet-substrate-kernel). Declared HERE as
    // well as in the cell's /api/config for the same multi-entrypoint reason as
    // `ownerInbox` below: the web reads /api/config once at boot from the
    // gateway before any cell exists, so a cell-only field is invisible on a
    // hosted deployment. Summary only — no file paths leave the server.
    kernel: await kernelSummary(),
    packMarketplace: process.env.PACK_MARKETPLACE === "1",
    assistantName: brandingEnv("ASSISTANT_NAME"),
    companyName: brandingEnv("COMPANY_NAME"),
    brandIconUrl: brandingEnv("BRAND_ICON_URL"),
    loginFooterText: brandingEnv("LOGIN_FOOTER_TEXT"),
    loginHero: loginHeroEnv(),
    // Capability probe for non-browser clients (add-device-pairing-auth):
    // absent on older deployments, which clients read as "unsupported" and
    // degrade. devicePairing rides the same MP_TOKEN_SECRET gate as the
    // mini-program path — one secret, two client kinds.
    //
    // ownerInbox (openspec: owner-inbox) MUST be declared HERE as well as in the
    // cell's own /api/config: every client reads its capabilities from the
    // GATEWAY (that is the config an unauthenticated client gets, before any
    // cell exists). Adding it only on the cell left the three clients unable to
    // see the inbox on a hosted deployment — the same multi-entrypoint trap that
    // made `facet` the "fifth manifest".
    capabilities: { devicePairing: Boolean(process.env.MP_TOKEN_SECRET), ownerInbox: true },
    // Self-hosted meeting (add-ai-native-meeting 3.2). Declared HERE for exactly
    // the ownerInbox reason above: the web fetches /api/config ONCE at boot
    // (main.tsx), before there is a session, so this anonymous answer is the
    // only one the meeting route gate ever sees. Without this field
    // config.meeting stayed null, App.tsx never registered /meetings/:id, and
    // the feature was unreachable on the hosted deployment even though the cell
    // and the deployment env both had it — a live dead-click.
    meeting: meetingCapability(),
    // Tide board broker (tide-board-runtime-config). Declared HERE for the
    // ownerInbox/meeting reason above: the web fetches /api/config ONCE at
    // boot from the gateway (anonymous), before any cell exists — a cell-only
    // field is invisible on a hosted deployment, which is exactly how the
    // board stayed "not connected" even after the cell learned the field.
    tideBoardUrl: (process.env.TIDE_BOARD_URL || "").trim() || null,
  });
});

// Anonymous identity introspection. The SPA calls this before it has a
// session to decide between the login page and the app; a 401 here reads as
// "auth is not configured", which would send visitors straight into the chat
// shell. Answers the anonymous shape (mode "logto", authenticated false) so
// the login page renders with its SSO entry. A request that DOES carry a
// session falls through to the cell: the first authenticated request is what
// boots a user's cell, so short-circuiting here would leave it unstarted.
app.get("/api/auth/me", (req, res, _next) => {
  const user = resolveUser(req);
  if (user?.email) {
    // Answer from the verified headers, NOT by proxying to the cell
    // (openspec: copilot-wake-latency 3.x). Proxying made the SPA's FIRST
    // request wait for a 12–50s cold start before anything rendered — the
    // page looked dead long before the user could even type. Identity here
    // is exactly the header-derived truth the cell would echo; the cell still
    // boots, but in the background (the same ensure the warm endpoint uses).
    Promise.resolve()
      .then(() => registry.ensure(user))
      .catch((err) => console.log(`[auth/me] warm ${user.email}: ${err?.message || err}`));
    const groups = Array.isArray(user.groups) ? user.groups : [];
    return res.json({
      mode: "logto",
      email: user.email,
      groups,
      authenticated: true,
      adminGroups: ADMIN_GROUPS,
      isAdmin: isAdminUser(user),
      roles: roleStore.assignmentFor(user.email),
      loginUrl: "/auth/login",
      logoutUrl: "/api/auth/logout",
      ssoConfigured: false,
      ssoAuthenticated: false,
      ssoEmail: null,
      ssoGroups: null,
    });
  }
  res.json({
    mode: "logto",
    email: null,
    groups: null,
    authenticated: false,
    adminGroups: ADMIN_GROUPS,
    loginUrl: "/auth/login",
    logoutUrl: "/api/auth/logout",
    ssoConfigured: false,
    ssoAuthenticated: false,
    ssoEmail: null,
    ssoGroups: null,
  });
});

// Intent pre-warm (openspec: copilot-wake-latency 3.1): the page asks the
// gateway to start this user's cell while the human is still reading, so a
// cold start (12–50s) overlaps their reading time instead of eating the first
// message. Best-effort by contract — 202, deduped per email, never blocking.
app.post(
  "/api/warm",
  createWarmHandler({
    resolveUser,
    ensure: (user) => registry.ensure(user),
    log: (line) => console.log(line),
  }),
);

// ── ERP 纵向服务面同源入口（add-erp-supply-chain-gateway-proxy）──────────────
// 产上 origin 端口 3100 由**本网关**持有（Deployment 里 command 是
// `node gateway/index.js`；server.js 是网关派生的 cell 子进程，收不到这个前缀）。
// 首轮上产就是这么漏的：代理挂在 server.js 里、单测全绿、镜像里文件也在，但
// `GET /erp/supply-chain/v1/pagesets` 返回的却是下面 SPA 兜底吐出的 index.html
// （1298 字节）。所以挂载点必须在网关，且必须早于静态资源/SPA 兜底那两行。
// 身份：网关自己解出的会话由 resolveUser 落成 req.user；客户端自带的 X-ERP-* 一律剥离。
registerErpProxyRoutes({ app, resolveUser });

// ── Anonymous solution-ops read faces (platform-hosted domains) ─────────────
// Answer these in the gateway process itself, from the shared platform PG and
// the live domain services — NOT by proxying into the machine-owner cell.
// The owner cell is periodically busy building /api/fleets/overview (a heavy
// synchronous projection sampled by the gateway every 60s), which starves its
// event loop and made these anonymous probes flake with upstream_timeout.
// They are stateless aggregate reads, so serving them here is both faster and
// removes the coupling to one user's cell state.
registerDomainOpsRoutes(app, { now: Date.now, fetchImpl: fetch });

// ── Anonymous public artifact face (knowledge-public-artifact-face 1.1) ─────
// /public/health + /public/artifacts/<sha256>, anonymous and read-only. Must be
// registered before the static/SPA fallback below — `/public/*` matches its
// negative lookahead, so a later registration would answer index.html.
// The ACL is the pod-wide public snapshot under KNOWLEDGE_PUBLIC_DIR (the same
// one /api/knowledge/public/* reads): only shas listed by a published
// projection are reachable. Blobs are content-addressed beside each cell's
// knowledge bundle (fd-knowledge artifactsDataDir) on this pod's one filesystem
// — there is no standalone knowledge HTTP service to forward to.
registerPublicArtifactFace(app, {
  health: () => ({ enabled: publicationEnabled(), published: listPublicProjections().length }),
  refs: () => publicArtifactRefs(listPublicProjections()),
  artifactRoots: () => publicArtifactRoots(DATA_ROOT),
});

// ── Pre-login SPA shell (add-login-hero 6.2) ───────────────────────────────
// Registered just before the identity catch-all (below), after every concrete
// route — /healthz and the /api/* routes must not be swallowed by the SPA
// fallback. The React app decides for itself whether to show the login page
// (it reads /api/auth/me and /api/config, both reachable anonymously) — but
// only if it can load. Without these routes the catch-all redirects every
// request, including the bundle itself, straight to the hosted Logto page, so
// the product's own login surface is unreachable on a hosted deployment.
const WEB_DIST = path.join(REPO, "web", "dist");
// Domain solution catalog: the hosted gateway serves the SPA itself, so the
// runtime-mounted catalog must be wired here too (before express.static) or
// /domains.json would keep serving the image-baked copy.
app.get("/domains.json", (_req, res) => {
  sendDomainsCatalog(res, { fallbackFile: path.join(WEB_DIST, "domains.json") });
});
// Cache posture (openspec: harden-spa-shell-resilience): the shell always
// revalidates, content-hashed build output lives forever — one leaf module
// owns the rule so the single-process server cannot drift from it.
// index: false —— 让「/」也走下面的 SPA 兜底路由，否则 express.static 会把
// dist/index.html 原样吐出去，匿名访客照样挂萬星副驾、也拿不到 Vary: Cookie。
// 其余静态文件（含 /index.html 这个具体文件名）行为不变。
app.use(express.static(WEB_DIST, { index: false, setHeaders: (res, filePath) => applySpaHeaders(res, filePath) }));
// zhiyu/embed + zhiyu/join + zhiyu/widget are gateway-served lanes with their
// OWN headers (dynamic CSP, loader MIME) — the SPA fallback must not swallow
// them before the zhiyu module answers. The member-facing /zhiyu page route
// stays on the SPA fallback in the same breath.
// 登录页壳：去掉萬星跨线副驾 loader。匿名访客第一屏不挂副驾（没有产品线界面），
// 也不该为它多拉 wanxing 两个脚本 ≈119KB（同 zhiyu 访客车道的裁剪口径）。
app.get(/^\/login\/?$/, (_req, res) => {
  res.setHeader("Cache-Control", SHELL_CACHE_CONTROL);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  try {
    res.send(stripCopilotLoader(readFileSync(path.join(WEB_DIST, "index.html"), "utf8")));
  } catch {
    res.status(502).end("page unavailable");
  }
});
app.get(/^\/(?!api\/|external\/|auth\/|healthz$|readyz$|assets\/|zhiyu\/embed\/|zhiyu\/join\/|zhiyu\/widget).*/, (req, res) => {
  // 匿名访客（没有 paas_session）走的也是匿名第一屏：不挂副驾，省 ≈119KB 首屏 JS，
  // 也避免副驾在匿名态打 wanxing packs 接口留 401/409/429 控制台错。登录态请求
  // 仍然原样拿完整壳（产品页副驾不变）。Vary: Cookie 防止共享缓存串味。
  res.setHeader("Vary", "Cookie");
  if (!hasBrowserSession(req.headers.cookie)) {
    res.setHeader("Cache-Control", SHELL_CACHE_CONTROL);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    try {
      res.send(shellHtmlForVisitor(readFileSync(path.join(WEB_DIST, "index.html"), "utf8"), { cookieHeader: req.headers.cookie }));
    } catch {
      res.status(502).end("page unavailable");
    }
    return;
  }
  res.sendFile(path.join(WEB_DIST, "index.html"), { headers: { "Cache-Control": SHELL_CACHE_CONTROL, Vary: "Cookie" } });
});

// Bind-code minting for the web side: an authenticated BROWSER session (the
// Logto cookie) gets a 6-digit, single-use, 5-minute code to type into the
// mini program once. Browsers get a small human-readable page; programmatic
// clients (Accept: application/json) get JSON. No Logto internals involved —
// this is the gateway's own session doing the proving.
app.get("/api/mp/bindcode", async (req, res) => {
  const user = resolveUser(req);
  if (!user) return rejectUnauthenticated(req, res);
  const { code, ttlMs } = mpBindings.issueBindCode(user.email, user.groups ?? []);
  if (req.accepts("json") && !req.accepts("html")) {
    return res.json({ code, ttlMs });
  }
  res.type("html").send(renderBindCodePage({ code, email: user.email }));
});

// Mini-program silent login: wx.login code in, platform JWT out. A 404 with
// `binding_required` tells the client this openid has no bound account yet
// and it should show the login page. The WeChat appid/secret and the
// session key never leave this process.
app.post("/api/mp/login", express.json(), async (req, res) => {
  const code = typeof req.body?.code === "string" ? req.body.code : "";
  const r = await mpAuth.login(code);
  if (!r.ok) return res.status(r.status).json({ error: r.error });
  res.json({ token: r.token, email: r.email });
});

// Mini-program first sign-in: a fresh wx.login code + a bind code minted
// from the account's web session. Redeems the code, binds the openid to the
// account, returns the same platform JWT the silent path issues.
app.post("/api/mp/login-bindcode", express.json(), async (req, res) => {
  const code = typeof req.body?.code === "string" ? req.body.code : "";
  const bindCode = typeof req.body?.bindCode === "string" ? req.body.bindCode : "";
  const r = await mpAuth.loginWithBindCode(code, bindCode);
  if (!r.ok) return res.status(r.status).json({ error: r.error });
  res.json({ token: r.token, email: r.email });
});

// Mini-program logout: removes the openid⇄account binding behind the
// presented token. The next launch asks for credentials again.
app.delete("/api/mp/bind", async (req, res) => {
  const auth = req.headers.authorization;
  const token = typeof auth === "string" && auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const r = await mpAuth.unbind(token);
  if (!r.ok) return res.status(r.status).json({ error: "Invalid token" });
  res.json({ ok: true });
});

// ── App device pairing (openspec: add-device-pairing-auth) ──────────────────
// The universal client's five doors. pair/challenge/login authenticate
// themselves (bind code / device key) and need no session. devices/revoke
// take any resolveUser identity — a browser cookie OR an app Bearer token
// (which carries the account email), so the app's Settings can list and
// unbind its own device without a browser nearby.
// Steward reporting + desired-state doors (add-cell-lifecycle 4.2,
// add-unified-fleet-console): the steward-kind device credential opens
// exactly these two doors — the whitelisted reporting shapes (presence /
// manifest relay onward; detail lands in the machines store only) and the
// self-scoped desired-state pull. The machines store backs the web machines
// console with the same JSON-file convention as mp-bindings.
const fleetMachinesStore = createFleetMachinesStore({ file: path.join(DATA_ROOT, "fleet-machines.json") });
await fleetMachinesStore.load();
const cellReportDoor = createCellReportDoor({ appAuth, machines: fleetMachinesStore });
app.post("/api/gateway/cell-report", express.json(), (req, res) => void cellReportDoor.handle(req, res));
const desiredFleetDoor = createDesiredFleetDoor({ appAuth, machines: fleetMachinesStore });
app.get("/api/gateway/desired-fleet", (req, res) => void desiredFleetDoor.handle(req, res));
registerFleetMachineRoutes({
  app,
  appAuth,
  machines: fleetMachinesStore,
  callerEmail: (req) => resolveUser(req)?.email ?? null,
  isAdmin: (req) => isAdminUser(resolveUser(req)),
});

// ── Cross-user team directory (openspec: add-agent-team-directory) ─────────
// Read-only discovery. The truth lives in each cell (`team_cards`); the gateway
// samples and projects, with a 60s TTL cache and stale-serve so a slow cell can
// never make the directory slow. `cellIdFor(email)` is the hash the cell also
// uses for its own id, so a deep link addresses the same cell on both sides
// without exposing an owner's address.
const teamDirectory = createTeamDirectory({
  cells: () =>
    [...registry.cells.values()]
      .filter((cell) => cell.state === "running" && cell.port)
      .map((cell) => ({ cellId: cellIdFor(cell.email), email: cell.email, port: cell.port })),
  sampleCell: cellCardSampler({ secret: credentialForEmail, secretHeader: GATEWAY_SECRET_HEADER }),
});
registerTeamDirectoryRoutes(app, {
  directory: teamDirectory,
  resolveUser,
  rejectUnauthenticated,
  // The call door (add-team-as-a2a-agent 6.1): :cellId is the same hash the
  // directory publishes, so the caller can come straight from a card.
  findCell: (publicId) => {
    for (const cell of registry.cells.values()) {
      if (cell.state !== "running" || !cell.port) continue;
      if (cellIdFor(cell.email) === publicId) return cell;
    }
    return null;
  },
  secret: credentialForEmail,
  // Machine door for the a2a call (facet-steward-team cross-machine dispatch):
  // a `facet` on another host presents the operator-issued TEAM_A2A_TOKEN.
  // Unset ⇒ no machine door at all (the session-only behaviour, unchanged).
  machineToken: String(process.env.TEAM_A2A_TOKEN || ""),
  machineOwner: String(process.env.TEAM_A2A_OWNER || ""),
  // Waking a reaped cell for a machine call: the caller cannot warm it first,
  // so the door boots it through the same spawner every browser request uses.
  ensureCell: async (publicId) => {
    const hit = [...registry.cells.values()].find((c) => c?.email && cellIdFor(c.email) === publicId);
    if (!hit) return null;
    const record = await registry.ensure({ email: hit.email });
    return record?.port ? { ...record, email: hit.email } : null;
  },
});

app.post("/api/app/pair", express.json(), async (req, res) => {
  const r = await appAuth.pair(req.body ?? {});
  if (!r.ok) return res.status(r.status).json({ error: r.error });
  res.json({ token: r.token, email: r.email });
});

app.post("/api/app/challenge", express.json(), (req, res) => {
  const r = appAuth.challenge(req.body ?? {});
  if (!r.ok) return res.status(r.status).json({ error: r.error });
  res.json({ nonce: r.nonce, ttlMs: r.ttlMs });
});

app.post("/api/app/login", express.json(), (req, res) => {
  const r = appAuth.login(req.body ?? {});
  if (!r.ok) return res.status(r.status).json({ error: r.error });
  res.json({ token: r.token, email: r.email });
});

app.get("/api/app/devices", (req, res) => {
  const user = resolveUser(req);
  if (!user) return rejectUnauthenticated(req, res);
  res.json(appAuth.devicesFor(user.email));
});

app.delete("/api/app/bind/:deviceId", async (req, res) => {
  const user = resolveUser(req);
  if (!user) return rejectUnauthenticated(req, res);
  const r = await appAuth.revoke(user.email, String(req.params?.deviceId ?? ""));
  if (!r.ok) return res.status(r.status).json({ error: r.error });
  res.json({ ok: true });
});

// Liveness. Public by design — a probe has no session cookie — and it reports
// no per-user information.
app.get("/healthz", async (_req, res) => {
  // The shared browser lane is a pod-level dependency now, so it belongs in
  // liveness: reachable=false is visible, while /healthz itself stays 200 (a
  // dead browser lane must not take the whole platform out of rotation).
  const lane = browserLaneProbe.configured ? await browserLaneProbe.probe() : null;
  // Crash visibility without log grepping: how many cells are sitting in the
  // error state right now, and how many total crashes the ledger has counted.
  const cellsInError = [...registry.cells.values()].filter((c) => c.state === "error").length;
  let crashTotal = null;
  try {
    crashTotal = cellRegistryDb
      ? cellRegistryDb.all().reduce((n, r) => n + Number(r.crashCount ?? 0), 0)
      : null;
  } catch { /* ledger unreadable must not take liveness down */ }
  // Cells that have due work, are suspended, and have no owner identity anywhere:
  // the ring skips them every tick, so they will never wake on their own.
  // Reported as a list, not just a count — a count says something is wrong, the
  // list says which fleet is dead. Display only: it never enters ok/degraded
  // (spec 4.2/3.2 — a cell waiting for its owner must not take the platform out
  // of rotation), and it is derived with the same rule the ring uses
  // (lib/cell-lifecycle.js unwakeableCells) so the surface can never disagree
  // with the ring about the same cell.
  let unwakeable = null;
  try {
    const rows = cellRegistryDb ? cellRegistryDb.all() : [];
    const cells = unwakeableCells({ rows, dataRoot: DATA_ROOT, nowMs: Date.now() });
    unwakeable = { count: cells.length, cells };
  } catch { /* unreadable registry must not take liveness down */ }
  res.json({
    ok: true,
    uptimeMs: Date.now() - startedAt,
    cells: registry.cells.size,
    ...(crashTotal ? { crashTotal } : {}),
    cellsInError,
    ...(unwakeable ? { unwakeable } : {}),
    ...(lane ? { browserLane: { reachable: lane.reachable, url: lane.url } } : {}),
  });
});

// Application health for edge/monitors: same shape and identity slice as the
// cell's own /api/health (server.js), answered here before the catch-all auth
// gate because unauthenticated probes must distinguish "platform dead" from
// "login/IdP degraded" without a session cookie.
app.get("/api/health", (_req, res) => {
  res.status(200).json({ ok: true, ...healthIdentity(logtoAuth) });
});

// ── /readyz: readiness that can actually see the queue ────────────────────
//
// Why a new endpoint instead of reusing /api/ready: /api/ready lives in the
// CELL and the gateway gates every /api/* request (measured 2026-11-08 —
// `curl 127.0.0.1:3100/api/ready` from inside the pod returned 401, even though
// the cell's own auth exempts it). A k8s probe can only read what the gateway
// answers, and /healthz reports cells/crashes but nothing about backlog.
//
// Semantics, deliberately conservative:
//   - 200 unless some resident cell reports `degraded` (its own threshold logic)
//   - a cell that cannot be asked is UNKNOWN, not failed: the probe must not
//     take the platform out of rotation because one cell is slow to answer
//   - short timeout, per-cell, in parallel; the whole probe is bounded
//   - 503 body carries the aggregate so the reason is visible, not a bare code
app.get("/readyz", async (_req, res) => {
  const running = [...registry.cells.values()].filter((c) => c.state === "running" && c.port);
  const summarized = await Promise.all(running.map(async (cell) => {
    try {
      const r = await fetch(`http://127.0.0.1:${cell.port}/api/gateway/queue`, {
        headers: { "x-forwarded-email": cell.email, "x-cloud-gateway-secret": credentialForEmail(cell.email) },
        signal: AbortSignal.timeout(2000),
      });
      if (!r.ok) return { cell: cell.userId, unknown: `http ${r.status}` };
      const q = await r.json();
      return {
        cell: cell.userId,
        queued: q.queued,
        running: q.running,
        oldestQueuedMs: q.oldestQueuedMs,
        degraded: q.degraded === true,
      };
    } catch (e) {
      return { cell: cell.userId, unknown: e?.name === "AbortError" ? "timeout" : String(e?.message || e) };
    }
  }));
  const known = summarized.filter((c) => !c.unknown);
  const queued = known.reduce((n, c) => n + (c.queued ?? 0), 0);
  const oldestQueuedMs = known.reduce((m, c) => Math.max(m, c.oldestQueuedMs ?? 0), 0) || null;
  const degradedCells = known.filter((c) => c.degraded).map((c) => c.cell);
  // `?probe=alive`：给 k8s 探针用的**存活**判据，与"堵着"分开。
  //
  // 为什么需要它（2026-11-09 实测）：默认的 ready 语义是「有任何 cell 报 degraded
  // 就 503」，而 degraded 由积压驱动。那天平台因为一条长回合排在 5 个人点轮前面，
  // `/readyz` 连续 503 了约 40 分钟——**期间平台服务完全正常**。把这个 503 直接
  // 接成 readinessProbe，等于在最不该摘流量的时候把整个平台摘出 Service。
  //
  // 所以探针该问的是"这一层还活着吗"：至少有**一个** cell 答上来就算活；
  // 全都答不上（registry 空、或全部超时）才是 dead。积压仍留在默认响应里给人和
  // 告警读，不参与摘流量。
  const aliveOnly = String(_req.query?.probe || "") === "alive";
  const ready = aliveOnly ? known.length > 0 || running.length === 0 : degradedCells.length === 0;
  res.status(ready ? 200 : 503).json({
    ready,
    ...(aliveOnly ? { probe: "alive" } : {}),
    cells: running.length,
    answered: known.length,
    unknown: summarized.filter((c) => c.unknown).map(({ cell, unknown }) => ({ cell, reason: unknown })),
    queued,
    oldestQueuedMs,
    degradedCells,
  });
});

// The admin group name(s) — see registerAuth's ADMIN_GROUPS for the rationale
// (per-product Logto org-role names). The gateway runs its own process, so it
// reads the same env directly.
const ADMIN_GROUPS = (process.env.ADMIN_GROUPS || "admin")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
// Admin composition (role-system D3): the admin group OR the stored admin
// flag. The flag lives in the role store, so the predicate is built with it.
const roleStore = createRoleStore({
  file: path.join(DATA_ROOT, "roles.json"),
  env: process.env,
});
const layoutStore = createLayoutStore({
  file: path.join(DATA_ROOT, "layout.json"),
  env: process.env,
});
const isAdminUser = makeIsAdminUser({ adminGroups: ADMIN_GROUPS, store: roleStore });

// ── Broadcast center (add-broadcast-and-notification-inbox) ─────────────────
// The deployment-wide ledger + audience resolver. Optional: a missing ledger
// logs and serves 503 rather than stopping the gateway (graceful degradation).
// Logto M2M credentials are their own env vars (the OIDC app's do not work for
// the Management API — measured 400 invalid_client).
const broadcastCenter = openBroadcastCenter({
  dataRoot: DATA_ROOT,
  roleStore,
  env: process.env,
});
// IM face for broadcast (broadcast-reaches-zhiyu). Zhiyu is registered FURTHER
// DOWN this file (it needs the gateway's own auth + agent lanes), so this is a
// holder, not a value: the same late-binding shape `seederHolder` uses just
// below. Until it is filled, a broadcast simply has no IM face — which is the
// pre-change behaviour, not a failure.
const broadcastImHolder = { current: null };
registerBroadcastRoutes(app, {
  center: broadcastCenter,
  isAdminUser,
  resolveUser,
  rejectUnauthenticated,
  secret: SECRET,
  imInbox: (args) => broadcastImHolder.current?.(args),
});

// ── Environment pool read face (virtualized-agent-environments) ─────────────
// Read-only projection over the durable cell registry. `hot` is derived from the
// row's state by environment-inventory (no live probe here). The pool cap is a
// notional per-user default until per-user caps are persisted — swap poolOf for
// the pool-store read once caps live in the registry. No storeDb on purpose: the
// read face must never create tables in the production registry.
//
// The snapshot ledger is its OWN configured DB (the file the snapshot/migration
// job records into), not the cell registry — that DB has no env_snapshot_events
// table, so reading it would always fabricate "unknown". Unset → null (honest
// unknown until an operator points us at the real ledger).
const environmentPool = cellRegistryDb
  ? {
      registry: cellRegistryDb,
      ledgerDb: openLedgerDb(process.env.ENV_SNAPSHOT_LEDGER_DB),
      poolOf: () => ({ memMB: 8192 }),
    }
  : null;
registerEnvironmentRoutes({ app, environmentPool, authorize: (req) => isAdminUser(resolveUser(req)) });

// ── Business roles (role-system) ────────────────────────────────────────────
// Answered at the gateway (before the cell-proxy catch-all): assignments are
// deployment-level, so the admin surface and the headers cells receive must
// come from one store regardless of which cells are running. Registered for
// the /api/roles prefix only — every other route still falls through to the
// owning cell.
app.get("/api/roles", (req, res) => {
  const user = resolveUser(req);
  if (!user) return rejectUnauthenticated(req, res);
  res.json({ roles: roleStore.roles, default: "standard" });
});

app.get("/api/roles/assignments", (req, res) => {
  const user = resolveUser(req);
  if (!user) return rejectUnauthenticated(req, res);
  if (!isAdminUser(user)) return res.status(403).json({ error: "Admin group required" });
  res.json({ assignments: roleStore.list(), default: roleStore.getDefault().default });
});

app.get("/api/roles/audit", (req, res) => {
  const user = resolveUser(req);
  if (!user) return rejectUnauthenticated(req, res);
  if (!isAdminUser(user)) return res.status(403).json({ error: "Admin group required" });
  res.json({ audit: roleStore.audit({ limit: Number(req.query.limit) || 200 }) });
});

app.put("/api/roles/assignments/:userId", express.json(), (req, res) => {
  const user = resolveUser(req);
  if (!user) return rejectUnauthenticated(req, res);
  if (!isAdminUser(user)) return res.status(403).json({ error: "Admin group required" });
  const result = roleStore.set(req.params.userId, req.body || {}, { actor: user.email });
  if (result.error) return res.status(400).json({ error: result.error });
  res.json({ email: String(req.params.userId).trim().toLowerCase(), ...result.assignment });
});

// Self-service role write (intent-onboarding). A hosted deployment's
// assignments live in THIS store — the gateway stamps x-forwarded-roles from it
// on every request, so the cell's own copy never reaches the browser. The cell
// posts here with its gateway secret (it is the only caller that knows the
// answer was validated) and this route writes WITHOUT the admin gate, because
// the whole point is that a user may choose their own business roles. Two
// invariants make that safe, both enforced in the store rather than trusted
// from the caller:
//   * the target is the CALLER's own identity — a cell cannot assign roles to
//     anyone else;
//   * the admin flag is preserved verbatim and never granted (setSelf).
app.post("/api/roles/self", express.json(), (req, res) => {
  // The caller authenticates with its per-cell credential (1.1); the TARGET is
  // then the identity that credential belongs to (1.3) — never `req.body.email`.
  const provided = req.headers[GATEWAY_SECRET_HEADER];
  const cellId = verifyCellCredential(provided, SECRET);
  if (!cellId) {
    // The grey switch still opens other cell doors, but the shared master names
    // no actor: taking the target from `body.email` would let any holder write
    // any user's roles. Refuse explicitly (fail closed until the deployment
    // presents per-cell credentials).
    if (legacyMasterMatches(provided, SECRET)) {
      return res.status(401).json({
        error: "the legacy shared credential cannot write roles; a per-cell credential is required",
      });
    }
    return res.status(401).json({ error: "Authentication required" });
  }
  const email = String(cellRegistryDb?.get(cellId)?.ownerEmail || registry.cells.get(cellId)?.email || "")
    .trim()
    .toLowerCase();
  if (!email) return res.status(401).json({ error: "credential does not name a known cell" });
  const roles = Array.isArray(req.body?.roles) ? req.body.roles.filter(isBusinessRole) : [];
  if (!roles.length) return res.status(400).json({ error: "at least one business role is required" });
  const result = roleStore.setSelf(email, { primary: roles[0], secondary: roles.slice(1) });
  if (result.error) return res.status(400).json({ error: result.error });
  res.json({ email, ...result.assignment });
});

// ── Workbench layout (layout-configuration) ─────────────────────────────────
// Deployment-level, answered here for the same reason roles are: the document
// must be one regardless of which cells are running. The cell resolves the
// user's final layout (it owns the user's tweaks) from the headers this layer
// ships plus its own stored copy; the admin face edits the deployment layer.
app.get("/api/layout/config", (req, res) => {
  const user = resolveUser(req);
  if (!user) return rejectUnauthenticated(req, res);
  if (!isAdminUser(user)) return res.status(403).json({ error: "Admin group required" });
  res.json(layoutStore.config());
});

app.put("/api/layout/config", express.json(), (req, res) => {
  const user = resolveUser(req);
  if (!user) return rejectUnauthenticated(req, res);
  if (!isAdminUser(user)) return res.status(403).json({ error: "Admin group required" });
  const result = layoutStore.set(req.body || {});
  if (result.error) return res.status(400).json({ error: result.error });
  res.json(result.config);
});

// Per-user cell status for operators. Same identity check as everything else,
// plus the admin group: the list of users on this deployment is deployment
// information, not something any signed-in user should be able to enumerate.
app.get("/api/gateway/status", async (req, res) => {
  const user = logtoAuth.userFromCookie(req.headers.cookie);
  if (!user) return rejectUnauthenticated(req, res);
  if (!isAdminUser(user)) return res.status(403).json({ error: "Admin group required" });
  // Cell rows carry their disk budget view (budget-cell-disk-usage 2.1); the
  // readings are TTL-cached, so this stays one walk per cell per window.
  const cellStatus = await registry.statusWithDisk();
  res.json({
    cells: cellStatus,
    demoCells: cellStatus.filter((c) => c.demo).length,
    idleReapSecs: IDLE_REAP_SECS,
    dataRoot: DATA_ROOT,
    uptimeMs: Date.now() - startedAt,
    ...(cellRegistryDb ? { registryRows: cellRegistryDb.all().length } : {}),
  });
});

// Operator-driven suspend for cell migration (park-platform-cells 3.2): a cell
// directory may only be copied while nothing writes to it. Stop the process and
// park the registry row; `down` is the idempotent park (running/suspending/... →
// suspended), so a repeat call is a no-op rather than an error.
app.post("/api/gateway/cells/:userId/suspend", async (req, res) => {
  const user = logtoAuth.userFromCookie(req.headers.cookie);
  if (!user) return rejectUnauthenticated(req, res);
  if (!isAdminUser(user)) return res.status(403).json({ error: "Admin group required" });
  if (!cellRegistryDb) return res.status(503).json({ error: "cell registry disabled" });
  const userId = req.params.userId;
  const row = cellRegistryDb.get(userId);
  const live = registry.cells.get(userId);
  if (!row && !live) return res.status(404).json({ error: "cell not found" });
  if (live) {
    // Park ONLY once the process is gone: `down` while it still writes its
    // SQLite stores would hand the migrator a live directory.
    const exited = await registry.stopAndWait(userId, "operator suspend (migration)");
    if (!exited) {
      return res.status(500).json({ error: "cell process did not exit; not parked (state unchanged)" });
    }
  }
  if (!registryDbFire(cellRegistryDb, userId, { type: "down", reason: `operator-suspend:${user.email}`, now: Date.now() })) {
    return res.status(500).json({ error: "cell registry write failed; cell state unchanged" });
  }
  res.json({ suspended: true, userId, state: cellRegistryDb.get(userId)?.state ?? null });
});

// Intent prewarm (cut-cold-wake-latency C3): the client fires this
// fire-and-forget when the shell loads / the copilot opens / the composer
// focuses, so the cell warm-up hides behind the user's reading time. It only
// triggers the SAME ensure() the proxy path already uses; failures are the
// caller's problem to ignore, never a new failure surface. 202 = accepted, not
// "ready" — readiness is still /api/ready on the cell itself.
app.post("/api/gateway/ensure", (req, res) => {
  const user = resolveUser(req);
  if (!user) return rejectUnauthenticated(req, res);
  void Promise.resolve(registry.ensure(user)).catch(() => {});
  res.status(202).json({ accepted: true });
});

// Operator-driven cell destroy (add-cell-lifecycle 3.3): refuse over live
// work unless forced, stop the cell, remove its data root, and leave a
// tombstone that suppresses every future spawn/wake for this user (spec:
// destroyed traffic must not respawn the cell until the row is cleared).
app.delete("/api/gateway/cells/:userId", async (req, res) => {
  const user = logtoAuth.userFromCookie(req.headers.cookie);
  if (!user) return rejectUnauthenticated(req, res);
  if (!isAdminUser(user)) return res.status(403).json({ error: "Admin group required" });
  if (!cellRegistryDb) return res.status(503).json({ error: "cell registry disabled" });
  const userId = req.params.userId;
  const row = cellRegistryDb.get(userId);
  const live = registry.cells.get(userId);
  const force = req.query.force === "1" || req.query.force === "true";
  if (!row && !live) return res.status(404).json({ error: "cell not found" });
  if (live && live.state === "running" && !force) {
    return res.status(409).json({ error: "cell has a live process; retry with ?force=1 to stop it" });
  }
  if (live) registry.stop(userId, force ? "operator destroy (forced)" : "operator destroy");
  // The durable beat: tombstone BEFORE data removal, so a crash mid-way
  // still suppresses respawn — the root is re-removed idempotently on retry.
  // If the tombstone cannot be written the delete MUST NOT run (6.1): otherwise
  // the next request finds no tombstone and silently mints an empty cell.
  if (!registryDbFire(cellRegistryDb, userId, { type: "destroyRequested", reason: `operator:${user.email}`, now: Date.now() })) {
    return res.status(500).json({ error: "cell registry write failed; data left intact" });
  }
  try {
    await rm(path.join(DATA_ROOT, userId), { recursive: true, force: true });
  } catch (e) {
    return res.status(500).json(publicError(e, { message: "data root removal failed", code: "data_root_removal_failed", label: "destroy" }));
  }
  res.json({ destroyed: true, userId, force });
});

// ── Session sharing (openspec: add-session-share) ───────────────────────────
// The gateway brokers every share: it mints tokens for authenticated owners
// (validating the session through the owner's own cell) and serves the public
// read by re-entering the registry with the OWNER's stored identity — so a
// share of a demo cell re-spawns that demo cell on demand. Cells stay
// unaware of sharing; they only ever see a normal identity-headered request
// for their chat-history REST.
const shareRegistry = createShareRegistry({ file: path.join(DATA_ROOT, "share-tokens.db") });
// SHARE_RATE_MAX is a test/ops knob; the shipped default is 30 reads/min.
const shareRateLimit = createRateLimiter({
  windowMs: 60_000,
  max: Number(process.env.SHARE_RATE_MAX || 30),
  trustedProxies: process.env.SHARE_TRUSTED_PROXIES || "loopback,private",
});
// Every unredeemable token gets this exact response — unknown, revoked,
// expired, and since-deleted sessions are indistinguishable to a prober.
const SHARE_UNAVAILABLE = { error: "Share not available" };

// GET a session's mirrored turns from a user's cell, impersonating that user
// via the gateway's verified-identity headers (the only identity path a cell
// trusts). The cell is ensured (started) on demand — the same path serves
// create-time validation (caller's own identity) and the public read (the
// OWNER's stored identity). One self-heal retry: a cell process that died
// out from under the gateway leaves a stale record; the first read then
// fails to connect, so drop the record and re-ensure (a fresh spawn) before
// giving up.
async function readSessionFromCell(user, sessionId) {
  let attempt = 0;
  for (;;) {
    let cell;
    try {
      cell = await registry.ensure(user);
    } catch (err) {
      if (err.code === "demo_capacity") return { status: 503, error: err.friendly };
      console.error(`[share] cell start failed for ${userIdFor(user.email)}: ${err.message}`);
      return { status: 0, error: redactDetail(err.message) };
    }
    const r = await new Promise((resolve) => {
      // A slow read is NOT a dead cell (fix-share-timeout-kills-live-cell): the
      // owner's cell may be mid-turn, and killing it to "self-heal" lets any
      // holder of a public share link stop the owner's work by polling slowly.
      // Only a refused connection proves the process is gone.
      let timedOut = false;
      const upstream = http.request(
        {
          host: "127.0.0.1",
          port: cell.port,
          method: "GET",
          path: `/api/chat-history/sessions/${encodeURIComponent(sessionId)}`,
          headers: forwardedHeaders({ headers: {} }, user, credentialForEmail(user.email)),
          timeout: Number(process.env.SHARE_CELL_READ_TIMEOUT_MS || 15_000),
        },
        (up) => {
          let raw = "";
          up.setEncoding("utf8");
          up.on("data", (c) => (raw += c));
          up.on("end", () => {
            let body = null;
            try {
              body = JSON.parse(raw);
            } catch {
              /* non-JSON */
            }
            resolve({ status: up.statusCode, body });
          });
        },
      );
      upstream.on("timeout", () => {
        timedOut = true;
        upstream.destroy(new Error("cell timeout"));
      });
      upstream.on("error", (err) => resolve({ status: timedOut ? 504 : 0, error: redactDetail(err.message), code: err.code }));
      upstream.end();
    });
    if (r.status !== 0 || attempt > 0) return r;
    // Only a refused connection means "that process is gone". Anything else
    // (timeout/abort) is reported to the caller without touching the cell.
    if (r.code !== "ECONNREFUSED") return r;
    attempt += 1;
    console.log(`[share] cell for ${userIdFor(user.email)} unreachable (${r.error}) — respawning`);
    // Stop the recorded process, not merely forget it: drop() alone would
    // leave a live (possibly wedged) cell holding the data root while the
    // re-ensure below spawns a second one for the same user. stop() signals
    // it, and its exit handler removes the record once the process is really
    // gone — so the retry's ensure() either finds a fresh record or replaces
    // it under the spawner's one-process-per-user rule.
    registry.stop(userIdFor(user.email), "share respawn");
  }
}

// Zhiyu hatch export (add-zhiyu-room): pulls a transcript window out of the
// CALLER's own cell session — same ensure+impersonate shape as
// readSessionFromCell, but against the new /export route. Ownership proof is
// the cell's own gate: nothing this side sends can export a stranger's
// session, because the impersonated identity IS the caller's.
async function exportSessionFromCell(user, sessionId, window) {
  const cell = await registry.ensure(user);
  const r = await new Promise((resolve) => {
    const upstream = http.request(
      {
        host: "127.0.0.1",
        port: cell.port,
        method: "GET",
        path: `/api/chat-history/sessions/${encodeURIComponent(sessionId)}/export?window=${encodeURIComponent(window)}`,
        headers: forwardedHeaders({ headers: {} }, user, credentialForEmail(user.email)),
        timeout: 15_000,
      },
      (up) => {
        let raw = "";
        up.setEncoding("utf8");
        up.on("data", (c) => (raw += c));
        up.on("end", () => {
          let body = null;
          try {
            body = JSON.parse(raw);
          } catch {
            /* non-JSON */
          }
          resolve({ status: up.statusCode, body });
        });
      },
    );
    upstream.on("timeout", () => upstream.destroy(new Error("cell timeout")));
    upstream.on("error", (err) => resolve({ status: 0, error: redactDetail(err.message) }));
    upstream.end();
  });
  if (r.status !== 200 || !r.body) {
    const err = new Error(r.body?.error || r.error || `cell answered ${r.status}`);
    err.status = r.status || 502;
    throw err;
  }
  return r.body;
}

// Create a share. The session must exist in the CALLER's own cell — the
// create-time fetch is the ownership proof (D3); the fetched title is stored
// denormalized for the revoke-list UI.
app.post("/api/share", express.json(), async (req, res) => {
  const user = resolveUser(req);
  if (!user) return rejectUnauthenticated(req, res);
  const sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId.trim() : "";
  if (!sessionId || sessionId.length > 200) return res.status(400).json({ error: "sessionId required" });
  const fetched = await readSessionFromCell(user, sessionId);
  if (fetched.status === 404) return res.status(404).json({ error: "Session not found" });
  // A slow cell is a transient upstream problem, not an unavailable workspace
  // (fix-share-timeout-kills-live-cell): surface 504 so the caller can retry.
  if (fetched.status === 504) return res.status(504).json({ error: "Workspace timed out" });
  if (fetched.status !== 200) return res.status(502).json({ error: "Workspace unavailable" });
  const token = shareRegistry.create({
    email: user.email,
    groups: user.groups ?? [],
    sessionId,
    title: String(fetched.body?.title || ""),
  });
  res.json({ token, url: `/share/${token}` });
});

// The owner's active shares.
app.get("/api/share", (req, res) => {
  const user = resolveUser(req);
  if (!user) return rejectUnauthenticated(req, res);
  res.json({ shares: shareRegistry.listOwn(user.email) });
});

// Revoke: ownership-checked; false covers unknown/foreign/already-revoked.
app.delete("/api/share/:token", (req, res) => {
  const user = resolveUser(req);
  if (!user) return rejectUnauthenticated(req, res);
  if (!shareRegistry.revoke(user.email, req.params.token)) {
    return res.status(404).json({ error: "Share not found" });
  }
  res.json({ ok: true });
});

// The public read: the gateway's first content-bearing unauthenticated route.
// Rate-limited per source; registry lookup then owner-impersonated cell read.
app.get("/api/share/:token", async (req, res) => {
  if (!shareRateLimit(req)) {
    res.set("Retry-After", "60");
    return res.status(429).json({ error: "Too many requests" });
  }
  const row = shareRegistry.live(req.params.token);
  if (!row) return res.status(404).json(SHARE_UNAVAILABLE);
  const groups = String(row.groups || "").split(",").filter(Boolean);
  const session = await readSessionFromCell({ email: row.email, groups }, row.session_id);
  if (session.status !== 200 || !session.body) return res.status(404).json(SHARE_UNAVAILABLE);
  res.json({ title: session.body.title ?? "", messages: session.body.messages ?? [] });
});

// ── Pack marketplace (openspec: add-pack-marketplace; add-facet-platform) ────
// With FACET_BASE_URL set the marketplace lives in the independently
// deployed facet service and this gateway proxies the whole /api/packs
// prefix onto it (gateway/facet-proxy.js) — same-origin for the browser, the
// verified identity rides along under the internal credential. Unset = the
// local mount (pre-facet posture; the rollback path — flip the env back).
const facetBase = (process.env.FACET_BASE_URL || "").replace(/\/+$/, "");
// Module scope: the shutdown handler closes it in pack mode; facet-proxy mode
// leaves it null (guarded call there). A block-scoped const here is what made
// SIGTERM throw ReferenceError in pack mode and skip cell shutdown entirely.
let packRegistry = null;
if (facetBase) {
  // FACET_PROXY_TIMEOUT_MS is opt-in: when unset (or non-positive / invalid)
  // we pass no timeoutMs and registerFacetProxy keeps its 30_000 default, so
  // behaviour stays byte-for-byte backward compatible. Only an explicitly
  // configured positive value widens the timeout — prod sets 120000 because a
  // pack deploy forwarding through this proxy can exceed 30s (deployToRegistry).
  const proxyTimeout = Number(process.env.FACET_PROXY_TIMEOUT_MS);
  // ── Credential-owner relay (fix-deploy-binding-mint-process) ─────────────
  // The market plane lives in facet and owns the deployment-secret store, but
  // the connector account a binding attenuates from lives in the USER'S CELL.
  // facet therefore asks here, and this gateway answers by calling that cell over
  // the same forged-identity channel it uses for every other cell request.
  //
  // Authenticated with FACET_INTERNAL_TOKEN only: this is a service-to-service
  // door, never a user door, and the value it returns is a freshly minted
  // binding token — it must not be reachable from the browser.
  {
    const facetToken = process.env.FACET_INTERNAL_TOKEN || "";
    const relayToCell = async (req, res, path) => {
      if (!facetToken || req.headers["x-facet-token"] !== facetToken) {
        return res.status(401).json({ ok: false, code: "unauthorized" });
      }
      const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";
      if (!email) return res.status(400).json({ ok: false, code: "invalid_input", error: "email is required" });
      try {
        const cell = await registry.ensure({ email, groups: [] });
        if (!cell?.port) return res.status(503).json({ ok: false, code: "cell_unavailable" });
        const upstream = await fetch(`http://127.0.0.1:${cell.port}${path}`, {
          method: "POST",
          // Minimal identity headers, built rather than forwarded: copying the
          // caller's headers carries its content-length across, and the body is
          // RE-SERIALIZED here, so undici refuses with
          // UND_ERR_REQ_CONTENT_LENGTH_MISMATCH (measured 2026-11-08 — the relay
          // answered cell_unreachable for a cell that was answering fine).
          headers: {
            "Content-Type": "application/json",
            "x-forwarded-email": email,
            "x-forwarded-groups": "",
            "x-cloud-gateway-secret": credentialForEmail(email),
          },
          body: JSON.stringify(req.body ?? {}),
          signal: AbortSignal.timeout(20_000),
        });
        const parsed = await upstream.json().catch(() => null);
        return res.status(upstream.status).json(parsed ?? { ok: false, code: "upstream_body" });
      } catch (err) {
        const timeout = err?.name === "TimeoutError" || err?.name === "AbortError";
        return res.status(503).json({ ok: false, code: timeout ? "cell_timeout" : "cell_unreachable" });
      }
    };
    app.post("/api/gateway/binding-mint-batch", express.json({ limit: "16kb" }), (req, res) =>
      relayToCell(req, res, "/api/gateway/binding-mint-batch"),
    );
    app.post("/api/gateway/binding-mint", express.json({ limit: "16kb" }), (req, res) =>
      relayToCell(req, res, "/api/gateway/binding-mint"),
    );
    app.post("/api/gateway/binding-revoke", express.json({ limit: "16kb" }), (req, res) =>
      relayToCell(req, res, "/api/gateway/binding-revoke"),
    );
  }
  registerFacetProxy(app, {
    base: facetBase,
    resolveUser,
    token: process.env.FACET_INTERNAL_TOKEN || "",
    ...(proxyTimeout > 0 ? { timeoutMs: proxyTimeout } : {}),
  });
} else {
  // Gateway-level registry + routes: identity-gated creators publish
  // versioned, immutable capability packs; every authenticated user browses
  // and subscribes. The registry file sits beside share-tokens.db; packs
  // outlive and cross cells by the same argument. Publishing needs the
  // creator group (default "creators", same org→groups machinery as
  // ADMIN_GROUPS); browsing and subscribing need only a verified identity.
  // PACK_PUBLISH_RATE_MAX is a test/ops knob; the shipped default is 10
  // publishes per author per hour.
  packRegistry = createPackRegistry({ file: path.join(DATA_ROOT, "packs.db") });
  registerPackRoutes(app, {
    registry: packRegistry,
    resolveUser,
    rejectUnauthenticated,
    creatorGroups: (process.env.PACK_CREATOR_GROUPS || "creators")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    adminGroups: ADMIN_GROUPS,
    isAdminUser,
    rateMax: Number(process.env.PACK_PUBLISH_RATE_MAX || 10),
    vendors: packRegistry.vendors,
    market: packRegistry.market,
    // Official showcase (add-official-pack-showcase): anonymous market read is
    // a deployment choice (default OFF — existing deployments see zero change);
    // the official roster is the ONLY official-badge source, author-declared
    // "official" anything is structurally ignored.
    anonymousRead: process.env.PACK_ANONYMOUS_READ === "1",
    officialAuthors: (process.env.OFFICIAL_AUTHOR_EMAILS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  });
  // Vendor supply-open (add-vendor-supply-open): identity + 供方上牌闸 ride
  // the same registry file and identity seam — the embedded (壹座 local-mount)
  // mount carries the same vendor lanes as the facet service.
  registerVendorRoutes(app, { vendors: packRegistry.vendors, resolveUser, rejectUnauthenticated, adminGroups: ADMIN_GROUPS, isAdminUser });
  registerOnboardingRoutes(app, {
    vendors: packRegistry.vendors,
    onboarding: packRegistry.onboarding,
    resolveUser,
    rejectUnauthenticated,
    adminGroups: ADMIN_GROUPS,
    isAdminUser,
  });
  // Market revenue share (add-market-revenue-share): 成交/结算/收益读面 ride
  // the same registry file — sub2api 客户端内置默认（SUB2API_* env）。
  registerMarketRoutes(app, {
    registry: packRegistry,
    vendors: packRegistry.vendors,
    market: packRegistry.market,
    resolveUser,
    rejectUnauthenticated,
    adminGroups: ADMIN_GROUPS,
    isAdminUser,
  });
}

// ── Wanxing mount 摘挂（unify-wanxing-a2a-face 4.x）──────────────────────────
// The wanxing card/catalog/management face no longer mounts here: its single
// serving point is the independent facade (wanxing.finddatatech.cloud,
// FindDataTechnology/fd-wanxing). The zhiyu agent lane below reads deployment
// rows straight from the packs internal API (packs.js above), so nothing in
// this process imports gateway/wanxing anymore.

// ── Zhiyu room kernel (add-zhiyu-room) ──────────────────────────────────────
// 萬星·智语 phase 1: multi-human × multi-agent rooms. Lives at the gateway
// because rooms are cross-user objects (cells are per-user); owns the whole
// /api/zhiyu prefix before the cell-proxy catch-all. Agent seats dispatch
// onto the registry-proxy a2a lane, resolving deployments straight from the
// packs internal API (unify-wanxing-a2a-face 4.1 解耦：不再经 wanxing mount 的
// bookkeeping——該 mount 的卡片/目录/管理路由已摘挂至萬星 facade，见
// FindDataTechnology/fd-wanxing；本进程不再 import gateway/wanxing）。
const zhiyuLane = createZhiyuAgentLane({
  packsInternalBase: () =>
    (process.env.PACKS_INTERNAL_BASE_URL || `http://127.0.0.1:${process.env.GATEWAY_PORT || 3080}`).replace(/\/+$/, ""),
  packsInternalToken: () => process.env.AGENT_SERVING_REGISTRY_TOKEN || process.env.MARKET_REGISTRY_TOKEN || "",
  registryUrl: () => (process.env.AGENT_SERVING_REGISTRY_URL || process.env.REGISTRY_URL || "").replace(/\/+$/, ""),
  registryToken: () => process.env.AGENT_SERVING_REGISTRY_TOKEN || process.env.MARKET_REGISTRY_TOKEN || "",
  backendToken: () => process.env.AGENT_SERVING_BACKEND_TOKEN || "",
});

// Persona seats (a post running on the owner's own cell). Same interface as the
// agent lane, different plumbing — see gateway/zhiyu/persona-lane.js for why an
// unpublished team must still be addressable inside its owner's room.
const personaSeatLane = createZhiyuPersonaLane({
  // Resolved per call, not cached: an owner whose cell is parked wakes on
  // demand, and a dead cell must surface as an unreachable seat rather than a
  // stale port that silently times out.
  cellFor: async (onBehalfOf) => {
    if (!onBehalfOf) return null;
    try {
      const cell = await registry.ensure({ email: onBehalfOf, groups: [] });
      if (!cell?.port) return null;
      return { base: `http://127.0.0.1:${cell.port}`, email: onBehalfOf, secret: credentialForEmail(onBehalfOf) };
    } catch {
      return null;
    }
  },
  turnTimeoutMs: () => Number(process.env.ROOM_TURN_TIMEOUT_MS || 180000),
});
  // The two seams that answer "who can answer for this team". Named once and
  // shared by the summon button and a team account opening a room on demand —
  // two copies of this join would drift, and the failure is silent (a room that
  // opens empty looks exactly like a room that is thinking).
  const sampleFleets = async (ownerEmail, path = "/api/fleets/overview") => {
      // The owner's OWN cell, over the same forged-identity channel the
      // projection lane uses (owner email + the shared secret). A dead or
      // erroring cell reports nothing — absence this tick, never an error.
      try {
        const cell = await registry.ensure({ email: ownerEmail, groups: [] });
        const res = await fetch(`http://127.0.0.1:${cell.port}${path}`, {
          headers: forwardedHeaders({ headers: {} }, { email: ownerEmail, groups: [] }, credentialForEmail(ownerEmail)),
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) return null;
        return await res.json();
      } catch {
        return null;
      }
  };
  // Deployment ledger seam (fix-zhiyu-summon-serving-face 2.1): joins the
  // cell's a2a posts (servingPath) against the packs internal deployments — the
  // same fetch the zhiyu agent-lane resolves seats with (same env pair, same 8s
  // discipline). null/throw = face unavailable; callers degrade honestly.
  const servingDeployments = async () => {
      try {
        const base = (process.env.PACKS_INTERNAL_BASE_URL || `http://127.0.0.1:${process.env.GATEWAY_PORT || 3080}`).replace(/\/+$/, "");
        const token = process.env.AGENT_SERVING_REGISTRY_TOKEN || process.env.MARKET_REGISTRY_TOKEN || "";
        if (!token) return null;
        const res = await fetch(`${base}/api/packs/internal/deployments`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) return null;
        return (await res.json())?.deployments ?? null;
      } catch {
        return null;
      }
  };
  // One resolver, composed from the two seams above.
  const servingResolver = createServingResolver({ sampleFleets, servingDeployments });

  // Room conclusion → fleet decision (bridge-room-conclusions-to-team-
  // decisions): the fleet lane lives in the room owner's OWN cell, so post the
  // promotion there over the forged-identity channel. The cell route owns the
  // idempotency (source_ref) and the open-state write; this seam only carries
  // the call. A non-2xx is surfaced, never swallowed.
  const promoteToDecision = async ({ ownerEmail, fleetId, sourceRef, question, options, detail }) => {
    const cell = await registry.ensure({ email: ownerEmail, groups: [] });
    const res = await fetch(
      `http://127.0.0.1:${cell.port}/api/fleets/${encodeURIComponent(fleetId)}/decisions/from-room`,
      {
        method: "POST",
        headers: { "content-type": "application/json", [GATEWAY_SECRET_HEADER]: credentialForEmail(ownerEmail) },
        body: JSON.stringify({ sourceRef, question, options, detail }),
        signal: AbortSignal.timeout(15_000),
      },
    );
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.error || `fleet lane answered ${res.status}`);
    return { decision: body.decision, created: Boolean(body.created) };
  };
  // Filled immediately after registerZhiyuRoutes returns (it needs the store the
  // kernel creates). The routes hold this holder, not a snapshot, so they see
  // the seeder as soon as it exists.
  const seederHolder = { current: null };

const zhiyu = registerZhiyuRoutes(app, {
  dataRoot: DATA_ROOT,
  resolveUser,
  rejectUnauthenticated,
  env: process.env,
  secret: SECRET,
  webDist: WEB_DIST,
  // One entry point, two lanes: the ref shape says which. Keeping the dispatch
  // here (rather than teaching zhiyu the lane list) means a room turn stays
  // lane-agnostic, exactly as before.
  callAgent: (member, opts) =>
    personaSeatLane.handles(member?.ref) ? personaSeatLane.callAgent(member, opts) : zhiyuLane.callAgent(member, opts),
  settleTurn: zhiyuLane.settleTurn,
  cellExport: exportSessionFromCell,
  // Voice attribution (add-speaker-attribution 5.1, design D9): a capture
  // message carries its own stream evidence in `meta.capture`; every other
  // message answers null and keeps the legacy broadcast, so mounting this is a
  // no-op until the capture lane starts writing that field.
  voiceRoute: createVoiceRoute(),
  // Team accounts need to know who can answer for a team (add-zhiyu-team-account).
  servingResolver,
  accountRoomSeeder: seederHolder,
  // Cell token → owner (fix-cross-tenant-machine-credential-exposure 2.1): the
  // IM bridge checks room ownership against the cell that presented the token.
  cellOwnerOf: (cellId) => cellRegistryDb?.get(cellId)?.ownerEmail || registry.cells.get(cellId)?.email || null,
  // Same seam the summon plan and the fleet-room bridge use (one definition,
  // above) — a create request's fleet id is verified against the OWNER'S OWN
  // cell, never trusted from the body.
  sampleFleets,
  // Room→team decision write (bridge-room-conclusions-to-team-decisions).
  promoteToDecision,
  // Read-state sync (sync-broadcast-read-state): a broadcast notice read in the
  // zhiyu face also has a row in that user's cell inbox. This is the ONLY place
  // that knows how to reach a cell by email, so the seam is injected here rather
  // than taught to zhiyu. Fire-and-forget: the caller has already recorded the
  // read, and a stopped/slow cell must not undo or delay it.
  onBroadcastRead: async (email, broadcastId) => {
    const cell = await registry.ensure({ email, groups: [] });
    const res = await fetch(`http://127.0.0.1:${cell.port}/api/notifications/read-by-broadcast`, {
      method: "POST",
      // Built by hand rather than with machineHeaders(): there is no inbound
      // request to copy headers from, and the cell's bridge needs exactly the
      // shared secret (server/auth.js INTERNAL_BRIDGES matches on the child
      // guard + path, not on any identity header).
      headers: { "content-type": "application/json", [GATEWAY_SECRET_HEADER]: credentialForEmail(email) },
      body: JSON.stringify({ recipient: email, broadcastId }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`cell answered ${res.status}`);
  },
  // The /api/zhiyu/* 404 guard is deferred: fleet-room-bridge below mounts
  // more routes under this prefix. zhiyu.registerNotFound() seals the prefix
  // once all of them are mounted (before the cell-proxy catch-all).
  deferNotFound: true,
});

// The seeder needs the kernel's store, which exists only after the call above.
seederHolder.current = createAccountRoomSeeder({ store: zhiyu.store, resolveServing: servingResolver.resolve });

// Broadcast → IM face (broadcast-reaches-zhiyu). One row per recipient in the
// zhiyu in-app lane, addressed by EMAIL — the same unit the broadcast audience
// resolves to, so there is no id translation and no chance of crossing two
// people. `type: "broadcast"` is deliberately NOT in BROWSE_CLEARABLE_TYPES: a
// user opening the page has not necessarily read the notice.
broadcastImHolder.current = async ({ email, broadcast }) => {
  if (!email) return { sent: false };
  zhiyu.store.notificationAdd({
    email,
    type: "broadcast",
    roomId: null,
    payload: {
      broadcastId: broadcast?.id ?? null,
      seq: broadcast?.seq ?? null,
      title: broadcast?.title ?? "",
      body: broadcast?.body ?? "",
      action: broadcast?.action ?? null,
    },
  });
  return { sent: true };
};

// Fleet ↔ room bridge (add-zhiyu-team-memory 刀B): rooms subscribe to their
// principal's fleets; a pull tick samples the OWNER'S OWN cell overview over
// the forged-identity channel (no push into cells, no new uplink fields) and
// appends rate-merged system rows. Summon = batch-invite serving members
// through the store's existing invite handshake + the subscription.
{
  const bridgeTickMs = Number(process.env.FLEET_ROOM_BRIDGE_MS || 60_000);
  const bridge = registerFleetRoomBridge(app, {
    store: zhiyu.store,
    resolveUser,
    rejectUnauthenticated,
    sampleFleets,
    servingDeployments,
    resolveServing: servingResolver.resolve,
    // The kernel's own admission path, so a LOCAL summon seats on the spot
    // rather than minting an invite the owner must accept one by one.
    acceptSeats: zhiyu.acceptSeats,
  });
  // Self-scheduling loop (fix-zhiyu-room-lifecycle-and-bridge-watermark D3):
  // the tick awaits a cell sample (up to 15s), so a fixed 60s interval could
  // stack two rounds on the same stale baseline. Scheduling the next round
  // only after the previous one settles makes overlap structurally impossible
  // — tick() also keeps its own single-flight guard for manual invocations.
  let bridgeStopped = false;
  const bridgeLoop = async () => {
    if (bridgeStopped) return;
    try {
      await bridge.tick();
    } finally {
      if (!bridgeStopped) setTimeout(bridgeLoop, bridgeTickMs).unref?.();
    }
  };
  const bridgeTimer = setTimeout(bridgeLoop, bridgeTickMs);
  bridgeTimer.unref?.();
}

// Seal the /api/zhiyu/* prefix now that the room kernel, IM bridge and fleet
// bridge are all mounted. This MUST stay after registerFleetRoomBridge and
// before the cell-proxy catch-all: an early 404 guard swallows the fleet
// bridge's subscriptions/summon endpoints (fix-zhiyu-fleet-bridge-route-order).
zhiyu.registerNotFound();

// ── Bot webhooks: machine callers with no platform identity ────────────────
// Chat-platform servers (WeChat OA / WeCom / Feishu / Telegram) sign their own
// requests and cannot hold a Logto session; the catch-all below would 401 them
// before any cell sees the traffic. The webhook's auth domain is the per-bot
// path secret plus the adapter's signature check INSIDE the cell (the route is
// identity-exempt there by design) — the gateway's only job is routing the
// request to the owning cell, booting it if the bot's owner is idle.
const botWebhookRouter = createBotWebhookRouter({
  dataRoot: DATA_ROOT,
  openDb: (p) => new Database(p, { readonly: true }),
  registryDb: cellRegistryDb,
});
// Bot index feed (harden-cell-isolation 2.1): a cell posts the routing keys of
// a bot it just created, so the anonymous webhook doors resolve with ONE query
// instead of opening every cell's database. The owning cell — hence the owner
// email — comes from the credential, never from the body.
app.post("/api/bots/index", express.json(), (req, res) => {
  const cellId = verifyCellCredential(req.headers[GATEWAY_SECRET_HEADER], SECRET);
  if (!cellId) return res.status(401).json({ error: "Authentication required" });
  if (!cellRegistryDb) return res.status(503).json({ error: "cell registry disabled" });
  const kind = String(req.body?.kind || "");
  const keys = Array.isArray(req.body?.keys) ? req.body.keys.filter((k) => typeof k === "string" && k) : [];
  if (!["bot", "binding", "website"].includes(kind) || !keys.length) {
    return res.status(400).json({ error: "kind (bot|binding|website) and non-empty keys[] are required" });
  }
  const ownerEmail = cellRegistryDb.get(cellId)?.ownerEmail || registry.cells.get(cellId)?.email || null;
  // A key already registered to another cell is that cell's routing identity;
  // overwriting it would silently re-point its inbound traffic (DoS / hijack).
  // fix-cross-tenant-machine-credential-exposure 3.1.
  const foreign = keys.filter((key) => {
    const existing = cellRegistryDb.botIndexGet(key);
    return existing && existing.cellId !== cellId;
  });
  if (foreign.length) return res.status(409).json({ error: "key already owned by another cell", keys: foreign });
  for (const key of keys) cellRegistryDb.botIndexPut({ key, kind, cellId, ownerEmail });
  res.json({ indexed: keys.length });
});

app.all("/api/bots/webhook/:botId/:secret", async (req, res) => {
  const target = await botWebhookRouter.resolve(req.params.botId);
  if (!target.email) {
    // Logged: a bot the gateway cannot attribute may be a typo'd path in the
    // platform's console — a silent 404 is indistinguishable from "the
    // platform never called" (fd-prod lesson, add-user-questions).
    console.warn(`[gateway] webhook for unknown bot ${req.params.botId} from ${req.ip}`);
    return res.sendStatus(404);
  }
  try {
    // groups stay empty: the cell's demo flag and bindings were pinned at its
    // first authenticated spawn; this only re-targets an existing owner.
    const cell = await registry.ensure({ email: target.email, groups: [] });
    proxyHttp(req, res, {
      host: "127.0.0.1",
      port: cell.port,
      // The caller's own headers pass through (minus hop-by-hop and identity):
      // content-type/content-length are load-bearing for the cell's body
      // parsers. No identity headers — the webhook path is exempt in the cell;
      // the gateway secret still attributes origin.
      headers: machineHeaders(req, credentialForEmail(target.email)),
    });
  } catch (err) {
    console.error(`[gateway] webhook cell start failed for ${target.email}: ${err.message}`);
    res.status(503).json({ error: "Your workspace failed to start" });
  }
});

// ── fd-bot subscriber push: the envelope names its own cell ─────────────────
// fd-bot is ONE external service for the whole deployment; it pushes a
// normalized envelope to a subscriber URL that is identical for every cell
// (there is no per-cell path to route on — and a binding's subscriber URL is
// fixed when the binding is created, so it cannot carry an id fd-bot has not
// minted yet). The binding id therefore rides INSIDE the JSON body, which means
// this route must read the body to route — unlike trial-exec, which only pipes.
//
// Read is bounded (64kb, the cell's own parser limit) and the EXACT bytes are
// replayed to the cell, so its parser sees what fd-bot sent. Auth stays the
// cell's: the inbound `authorization` header passes through machineHeaders
// untouched and the cell re-verifies BOTS_EVENTS_TOKEN itself — the gateway
// secret only attributes origin. BOTS_EVENTS_TOKEN is a DEPLOYMENT-WIDE shared
// secret: one env var on the platform Deployment, inherited by the gateway and
// by every cell (spawner baseEnv spreads process.env).
app.all("/api/bots/events", async (req, res) => {
  let body;
  try {
    body = await readBodyBounded(req);
  } catch (err) {
    return res.status(err.code === "TOO_LARGE" ? 413 : 400).json({ error: "Malformed request body" });
  }
  let bindingId = "";
  try {
    bindingId = String(JSON.parse(body.toString("utf8"))?.bindingId ?? "");
  } catch {
    /* not JSON → the cell answers the honest 400; there is nothing to route on */
  }
  const target = bindingId ? await botWebhookRouter.resolveByBinding(bindingId) : { email: null };
  if (!target.email) {
    // Same lesson as the webhook route: "fd-bot never called" and "we could not
    // attribute the binding" must be distinguishable in the log.
    console.warn(`[gateway] events for unknown binding ${bindingId || "(none)"} from ${req.ip}`);
    return res.sendStatus(404);
  }
  try {
    const cell = await registry.ensure({ email: target.email, groups: [] });
    proxyBufferedBody(req, res, body, {
      host: "127.0.0.1",
      port: cell.port,
      headers: machineHeaders(req, credentialForEmail(target.email)),
    });
  } catch (err) {
    console.error(`[gateway] events cell start failed for ${target.email}: ${err.message}`);
    res.status(503).json({ error: "Your workspace failed to start" });
  }
});

// ── Bot relay: machine callers reach the bots owner's cell ──────────────────
// The relay route authenticates by deployment token INSIDE the cell (bot-relay
// spec: exempt from interactive identity), but the catch-all below would 401 a
// token-bearing caller before any cell sees it — machine callers (the
// agent-runner's notifier) hold no Logto session. Route the prefix to the
// configured bots-owner cell with machine headers, exactly like the webhook
// path. Without an owner configured the prefix answers 404 — the relay's own
// inert semantics, preserved at the gateway layer (add-agent-notifications 3.1
// 前置: cells 拓扑下 runner→relay 的可达性).
// Cell dirs under DATA_ROOT (CELL_DATA_ROOT already ends in /cells) — hex id
// dirs only; anything else (dotfiles, staging) is not a cell.
function listCellDirs() {
  try {
    return readdirSync(DATA_ROOT, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^[0-9a-f]{16}$/.test(d.name))
      .map((d) => d.name);
  } catch {
    return [];
  }
}

// ── Ops reads (add-pack-usage-telemetry): the aggregate lives at the plane ──
// The usage ledger is per-cell SQLite under DATA_ROOT, and the gateway is the
// only process that sees every cell — so the aggregate reads HERE (read-only
// opens of each cell's app.db, own bearer credential). In the per-user-cell
// topology a user exists in exactly one cell, so summing per-cell DISTINCT
// users is exact, not an approximation. The cell-level twin route
// (server/routes/pack-usage.js) serves single-cell dev/e2e shapes.
async function aggregateCellPackUsage(windowDays) {
  const since = Date.now() - windowDays * 86_400_000;
  const merged = new Map(); // packId(null=packless) → {turns, activeUsers, lastUsedAt}
  let cellsSeen = 0;
  for (const dir of listCellDirs()) {
    const file = path.join(DATA_ROOT, dir, "data", "data", "app.db");
    let db = null;
    try {
      db = new Database(file, { readonly: true });
      const rows = db.prepare(
        `SELECT pack_id AS packId, COUNT(*) AS turns, COUNT(DISTINCT user_email) AS activeUsers, MAX(ts) AS lastUsedAt
         FROM pack_usage_events WHERE ts >= ? GROUP BY pack_id`,
      ).all(since);
      for (const r of rows) {
        const key = r.packId ?? "";
        const cur = merged.get(key) ?? { packId: r.packId, turns: 0, activeUsers: 0, lastUsedAt: 0 };
        cur.turns += r.turns;
        cur.activeUsers += r.activeUsers;
        cur.lastUsedAt = Math.max(cur.lastUsedAt, r.lastUsedAt ?? 0);
        merged.set(key, cur);
      }
      cellsSeen += 1;
    } catch {
      // A cell without the table yet (pre-telemetry image) or a locked db
      // contributes nothing — the aggregate is best-effort per cell.
    } finally {
      try { db?.close(); } catch { /* already closed */ }
    }
  }
  const rows = [...merged.values()].sort((a, b) => b.turns - a.turns);
  return { windowDays, cells: cellsSeen, rows };
}


// ── MCP declaration drift across hosted cells ────────────────────────────────
// The callback lives on each cell's own platform server (`/api/ops/mcp-declaration-drift`,
// implemented in server/routes/monitoring.js and backed by its wake metrics).
// The hosted gateway is the only process that knows every running cell's port, so
// it fronts the same PACK_USAGE_TOKEN-protected read surface and unions the cell
// answers. A cell that never woke contributes no `at`/declared count; if no cell
// answers at all we return 503 so the probe can distinguish "cannot judge" from
// "no MCP servers declared".
async function aggregateCellMcpDeclarationDrift(token) {
  const cells = [...registry.cells.values()].filter((cell) => cell.state === "running" && cell.port);
  const answers = [];
  await Promise.all(cells.map(async (cell) => {
    try {
      const r = await fetch(`http://127.0.0.1:${cell.port}/api/ops/mcp-declaration-drift`, {
        headers: { accept: "application/json", authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5000),
      });
      if (r.ok) answers.push(await r.json());
    } catch {
      // A cell whose platform server predates this route (or is restarting) is skipped.
    }
  }));
  if (!answers.length) return null;
  const nums = (key) => answers
    .map((a) => a?.[key])
    .filter((v) => typeof v === "number" && Number.isFinite(v));
  const declared = nums("mcpDeclaredCount");
  const registered = nums("mcpRegisteredCount");
  const ats = nums("at");
  const waking = answers.filter((a) => typeof a?.at === "number" || typeof a?.mcpDeclaredCount === "number");
  const known = waking.every((a) => a?.mcpUnregisteredKnown === true);
  const unregistered = known
    ? [...new Set(answers.flatMap((a) => (Array.isArray(a?.mcpUnregistered) ? a.mcpUnregistered : [])))]
    : null;
  const ambiguous = [...new Set(answers.flatMap((a) => (Array.isArray(a?.mcpUnregisteredAmbiguous) ? a.mcpUnregisteredAmbiguous : [])))];
  return {
    at: ats.length ? Math.max(...ats) : null,
    mcpUnregistered: unregistered,
    mcpUnregisteredKnown: waking.length ? known : null,
    mcpUnregisteredAmbiguous: ambiguous,
    mcpDeclaredCount: declared.length ? declared.reduce((n, v) => n + v, 0) : null,
    mcpRegisteredCount: registered.length ? registered.reduce((n, v) => n + v, 0) : null,
  };
}

app.get("/api/ops/mcp-declaration-drift", async (req, res) => {
  const token = process.env.PACK_USAGE_TOKEN?.trim();
  if (!token) return res.status(503).json({ error: "drift read surface not configured" });
  if (req.headers.authorization !== `Bearer ${token}`) return res.status(401).json({ error: "ops credential required" });
  const body = await aggregateCellMcpDeclarationDrift(token);
  if (!body) return res.status(503).json({ error: "no running cell answered the drift read" });
  res.json(body);
});

app.get("/api/ops/pack-usage", async (req, res) => {
  const token = process.env.PACK_USAGE_TOKEN?.trim();
  if (!token) return res.status(503).json({ error: "pack usage surface not configured on this deployment" });
  if (req.headers.authorization !== `Bearer ${token}`) return res.status(401).json({ error: "ops credential required" });
  const windowDays = Math.min(Math.max(Number(req.query.days) || 7, 1), 365);
  const { cells, rows } = await aggregateCellPackUsage(windowDays);
  res.json({
    windowDays,
    cells,
    weeklyActivePacks: rows.filter((r) => r.packId && r.activeUsers >= 1).length,
    rows,
  });
});

// External turns per agent slug, from the wanxing facade's public catalog.
// Absent config or an unreachable facade degrades to null (the board then
// shows the chat lane alone) — never a fabricated zero.
// shortcut: only the public catalog is read, so a private agent's external
// turns stay invisible here; widen to an ops-gated per-pack ledger if needed.
async function wanxingCatalogAgents() {
  const base = (process.env.WANXING_FACADE_URL || "").trim().replace(/\/+$/, "");
  if (!base) return null;
  try {
    const r = await fetch(`${base}/api/wanxing/v1/agents`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return null;
    const body = await r.json();
    return Array.isArray(body?.agents) ? body.agents : null;
  } catch {
    return null;
  }
}

// ── Usage union (union-facet-wanxing-usage-telemetry): the curation board's
// usage column reads BOTH ledgers. Chat turns are the per-cell
// pack_usage_events aggregate; external turns are the wanxing catalog's
// `turns7d` (A2A + chat lanes), joined to pack ids through the deployment
// bookkeeping. A pack used only externally must not render as "no usage".
app.get("/api/ops/usage-union", async (req, res) => {
  const token = process.env.PACK_USAGE_TOKEN?.trim();
  if (!token) return res.status(503).json({ error: "pack usage surface not configured on this deployment" });
  if (req.headers.authorization !== `Bearer ${token}`) return res.status(401).json({ error: "ops credential required" });
  const windowDays = Math.min(Math.max(Number(req.query.days) || 7, 1), 365);
  const [{ cells, rows: chatRows }, deployments, agents] = await Promise.all([
    aggregateCellPackUsage(windowDays),
    servingDeployments(),
    wanxingCatalogAgents(),
  ]);
  const rows = mergeUsageRows({ chatRows, deployments: deployments ?? [], agents: agents ?? [] });
  res.json({
    windowDays,
    wanxingWindowDays: 7,
    cells,
    // null = facade unavailable, so the caller can say the external lane is
    // degraded instead of reading a zero as "no external traffic".
    wanxingAvailable: agents !== null,
    weeklyActivePacks: rows.filter((r) => r.packId && (r.chatTurns > 0 || r.wanxingTurns7d > 0)).length,
    rows,
  });
});

// ── Trial-exec service channel (add-supply-studio-migration 5.3) ────────────
// The supply domain's Studio calls the run domain headlessly over the shared
// internal credential (x-facet-token, timing-safe inside the route). Machine
// callers hold no Logto session, so the identity catch-all below would 401
// them before any route sees the request — route the prefix to the platform
// owner's cell with machine headers, exactly like the bot relay above (the
// gateway is the routing terminator: the cell-side route re-verifies the
// credential itself; the gateway secret only attributes origin). Without an
// owner configured the prefix answers 404 — the channel's inert semantics.
// NOTE: no gateway-side body parser — the raw stream must reach the cell
// intact (proxyHttp pipes req; a gateway-side express.json consumes the body
// and the cell's parser waits forever — found live, first probe).
app.all("/api/trial-exec", async (req, res) => {
  const ownerEmail = process.env.BOTS_RELAY_OWNER_EMAIL || "";
  if (!ownerEmail) return res.status(404).json({ error: "trial-exec not configured" });
  try {
    // groups stay empty: this only re-targets an existing owner (relay rule).
    const cell = await registry.ensure({ email: ownerEmail, groups: [] });
    proxyHttp(req, res, {
      host: "127.0.0.1",
      port: cell.port,
      headers: machineHeaders(req, credentialForEmail(ownerEmail)),
    });
  } catch (err) {
    console.error(`[gateway] trial-exec cell start failed for ${ownerEmail}: ${err.message}`);
    res.status(503).json({ error: "trial-exec owner workspace failed to start" });
  }
});

// ── Run-readout machine door (facet-fleet-run-readout) ──────────────────────
// The facet reads a fleet's console from the run domain over x-facet-token and
// holds no session, so the cell-proxy catch-all below would 401 it before the
// cell's own route (measured 2026-12-01 on the live pod: correct token → 401
// from the gateway). Same three rules as the mandate door: token first, the
// owner query names a RUNNING cell, never a default cell. The cell-side route
// re-verifies the same token; this door only routes. Decision lives in
// gateway/run-readout-door.js (pure, contract-tested).
const RUN_READOUT_TOKEN = String(process.env.FACET_INTERNAL_TOKEN || "");

app.all(RUN_READOUT_PATH, (req, res) => {
  const verdict = decideRunReadoutDoor({
    configuredToken: RUN_READOUT_TOKEN,
    token: req.headers[RUN_READOUT_TOKEN_HEADER],
    owner: req.query.owner,
    runningCells: registry.status(),
  });
  if (verdict.status !== 200) return res.status(verdict.status).json({ error: verdict.error });
  proxyHttp(req, res, {
    host: "127.0.0.1",
    port: verdict.cell.port,
    headers: machineHeaders(req, credentialForEmail(verdict.owner)),
  });
});

// Fleet service door (facet-agui-run-and-review): the facet's controlled
// answer/start/pause writes and its AG-UI lifecycle stream, over x-facet-token
// + x-facet-owner. next() when the token header is absent so a browser request
// to the same paths falls through to normal auth/proxy untouched.
const FLEET_SERVICE_TOKEN = String(process.env.FACET_INTERNAL_TOKEN || "");

app.all(FLEET_SERVICE_PATH_RE, (req, res, next) => {
  if (!req.headers[FLEET_SERVICE_TOKEN_HEADER]) return next();
  const verdict = decideFleetServiceDoor({
    configuredToken: FLEET_SERVICE_TOKEN,
    token: req.headers[FLEET_SERVICE_TOKEN_HEADER],
    owner: req.headers[FLEET_SERVICE_OWNER_HEADER] || req.query.owner,
    runningCells: registry.status(),
  });
  if (verdict.status !== 200) return res.status(verdict.status).json({ error: verdict.error });
  proxyHttp(req, res, {
    host: "127.0.0.1",
    port: verdict.cell.port,
    headers: machineHeaders(req, credentialForEmail(verdict.owner)),
  });
});

app.all(/^\/api\/bots\/relay\//, async (req, res) => {
  const ownerEmail = process.env.BOTS_RELAY_OWNER_EMAIL || "";
  if (!ownerEmail) return res.status(404).json({ error: "relay not configured" });
  try {
    // groups stay empty: this only re-targets an existing owner (webhook rule).
    const cell = await registry.ensure({ email: ownerEmail, groups: [] });
    proxyHttp(req, res, {
      host: "127.0.0.1",
      port: cell.port,
      headers: machineHeaders(req, credentialForEmail(ownerEmail)),
    });
  } catch (err) {
    console.error(`[gateway] relay cell start failed for ${ownerEmail}: ${err.message}`);
    res.status(503).json({ error: "relay owner workspace failed to start" });
  }
});

// ── Runner-fleet machine door: the bridge reaches the owner's cell ──────────
// add-fleet-bridge-endpoint-for-agent-runner 4.3. Same wall as the input-request
// and bot-relay lanes: the cell's `runnerFleetGate` sits BEHIND this process, so
// a bearer-authenticated runner never reached it — the catch-all answered 401
// with the identical body, and two hours went into comparing a token that
// matched byte for byte.
//
// The coordinate this door adds is the owner, not a fleet: a cell resolves the
// fleet owner from its own `ctx.cellUserEmail` (server/fleet-architect.js), so
// the only decision here is WHICH cell. The runner's row carries the owner
// (`x-fleet-bridge-owner` → satellite host → `x-fleet-owner` on this request),
// and the child reads it from a per-request argument the model cannot forge.
//
// No body parser and no identity headers: proxyHttp streams both directions
// (an MCP streamable-HTTP reply is text/event-stream), and `machineHeaders`
// deliberately drops `x-forwarded-email` — the cell's gate refuses a request
// that carries BOTH a bearer and proxied user identity.
const RUNNER_FLEET_BRIDGE_TOKEN = String(process.env.FLEET_RUNNER_BRIDGE_TOKEN || "");

app.all(RUNNER_FLEET_PATH_RE, async (req, res) => {
  const verdict = decideRunnerFleetDoor({
    configuredToken: RUNNER_FLEET_BRIDGE_TOKEN,
    authorization: req.headers.authorization,
    ownerHeader: req.headers[FLEET_OWNER_HEADER],
    runningCells: registry.status(),
  });
  if (verdict.status !== 200) {
    // Codes and bodies mirror server/auth.js `runnerFleetGate` so a caller
    // cannot tell which side refused — one contract, two mounts.
    return res.status(verdict.status).json({ error: verdict.error });
  }
  let cell = verdict.cell;
  if (!cell) {
    // A cold cell is not a refusal (webhook/bot-relay rule): start the owner's
    // cell rather than failing a machine read just because nobody has typed in
    // a while. `ensure` is idempotent and never targets another owner.
    try {
      cell = await registry.ensure({ email: verdict.owner, groups: [] });
    } catch (err) {
      console.error(`[gateway] runner-fleet cell start failed for ${verdict.owner}: ${err.message}`);
      return res.status(503).json({ error: "runner fleet bridge: owner workspace failed to start" });
    }
  }
  proxyHttp(req, res, {
    host: "127.0.0.1",
    port: cell.port,
    headers: machineHeaders(req, credentialForEmail(verdict.owner)),
  });
});

// Everything else belongs to a cell.
// One cell dispatch shared by the Logto path: ensure the user's cell, then
// proxy with the verified identity injected.
async function dispatchToCell(req, res, user) {
  // The roster is what the admin surface lists (cells are keyed by hash, so
  // this write is where a real email enters the store).
  roleStore.noteUser(user.email);
  let cell;
  try {
    cell = await registry.ensure(user);
  } catch (err) {
    // Demo capacity is a normal, expected condition (openspec: mp-demo-mode);
    // a cold-start spawn failure is a "cell down" the browser must survive, so
    // the shared branch renders the shell for navigations (see proxy.js).
    if (err.code !== "demo_capacity") {
      console.error(`[gateway] cell start failed for ${userIdFor(user.email)}: ${err.message}`);
    }
    return respondCellStartFailure(req, res, err);
  }
  proxyHttp(req, res, {
    host: "127.0.0.1",
    port: cell.port,
    headers: forwardedHeaders(req, user, credentialForEmail(user.email), {
      roleHeaders: roleStore.headersFor(user.email),
      layoutHeader: layoutStore.headerValue(),
    }),
  });
}


// 主人经营的跨机占位 (fleet-owner-surface)：坞面渲染的「机位行」读面 —
// cells-registry 的 durable 行 × 在线判定, 必须在 cell-proxy catch-all 之前
// 落, 否则请求会被转给单台 cell、永远看不到机位全局视角。
registerOwnerCellsRoute(app, { registryDb: cellRegistryDb, resolveUser, rejectUnauthenticated });

// 内存分布读面 (harden-platform-memory-carrier 1.2)：容器三层分布（cgroup
// 水位 → per-cell 进程归组 → 进程行）+ 准入阈值透出。sampler 与驻留闸共享
// 一份 TTL 缓存，读面与闸读同一份采样，数字永不打架。
registerMemoryFaceRoute(app, {
  sampler: procMemorySampler,
  registryDb: cellRegistryDb,
  resolveUser,
  rejectUnauthenticated,
  isAdminUser,
  threshold: CELL_MEMORY_FLOOR,
  browserLaneProbe,
});

// ── Disclosure-gate machine door (fix-disclosure-gate-reachability) ─────────
// The verdict endpoint is machine-to-machine: a runner asks a cell "may this
// outbound text be sent". It holds no user identity, and the cell-proxy
// catch-all below refuses anything without one — so the cell-side
// AUTH_EXEMPT_PREFIXES never runs. Measured 2026-11-11 with the token correctly
// injected on both sides: `401 Authentication required`, forever.
//
// Three things make this door safe, and all three are load-bearing:
//   * it is registered BEFORE the catch-all (precedent: bot webhooks). After it,
//     the door is dead code and the 401 comes back.
//   * the bearer is checked FIRST; the owner header is read only once it passes,
//     so an unauthenticated caller cannot name a cell at all.
//   * the target must be a RUNNING cell. No fallback to any default cell: a
//     fallback would answer A's text with B's policy, which is the one failure
//     this endpoint exists to prevent.
// No body parser here on purpose — the request is piped through unchanged, so
// the cell's own handler parses (and validates) the payload exactly once.
// The decision itself lives in gateway/mandate-door.js (pure, contract-tested).
const MANDATE_VERDICT_TOKEN = String(process.env.MANDATE_VERDICT_TOKEN || "");

app.post(MANDATE_VERDICT_PATH, (req, res) => {
  const verdict = decideMandateDoor({
    configuredToken: MANDATE_VERDICT_TOKEN,
    authorization: req.headers.authorization,
    ownerHeader: req.headers[MANDATE_OWNER_HEADER],
    runningCells: registry.status(),
  });
  if (verdict.status !== 200) return res.status(verdict.status).json({ error: verdict.error });
  proxyHttp(req, res, {
    host: "127.0.0.1",
    port: verdict.cell.port,
    headers: forwardedHeaders(req, { email: verdict.owner, groups: [] }, credentialForEmail(verdict.owner), {
      roleHeaders: roleStore.headersFor(verdict.owner),
      layoutHeader: layoutStore.headerValue(),
    }),
  });
});

// ── Input-request machine door (add-acp-input-request-owner) ────────────────
//
// The ACP lane reaches request_input over streamable HTTP with a shared bearer.
// Same wall, same answer as the disclosure gate above: without a door here, a
// correct bearer answers `401 Authentication required` and the cell never sees
// it (measured 2026-11-12 on sha-f34ed77). Same three rules, same reasons:
// bearer first, owner only names a RUNNING cell, and never a default cell —
// a fallback would land one owner's card inside another owner's session.
//
// No body parser: proxyHttp streams the request through, so the cell's own
// handler parses once AND the SSE response streams back untouched (an MCP
// streamable-HTTP reply is `text/event-stream`; buffering it would hang the
// runner's long poll).
// The decision lives in gateway/input-request-door.js (pure, contract-tested).
const INPUT_REQUEST_MCP_TOKEN = String(process.env.INPUT_REQUEST_MCP_TOKEN || "");

app.post(INPUT_REQUEST_MCP_PATH, (req, res) => {
  const verdict = decideInputRequestDoor({
    configuredToken: INPUT_REQUEST_MCP_TOKEN,
    authorization: req.headers.authorization,
    ownerHeader: req.headers[INPUT_REQUEST_OWNER_HEADER],
    runningCells: registry.status(),
  });
  if (verdict.status !== 200) {
    // Codes and bodies mirror server/input-request-http.js so a caller cannot
    // tell which side refused — one contract, two mounts.
    return res.status(verdict.status).json({ error: verdict.error });
  }
  proxyHttp(req, res, {
    host: "127.0.0.1",
    port: verdict.cell.port,
    headers: forwardedHeaders(req, { email: verdict.owner, groups: [] }, credentialForEmail(verdict.owner), {
      roleHeaders: roleStore.headersFor(verdict.owner),
      layoutHeader: layoutStore.headerValue(),
    }),
  });
});

// ── Marketing conversion collector (close-marketing-funnel) ─────────────────
// A stranger's browser on the marketing site POSTs page_view / cta_click and
// holds no identity. The cell-proxy catch-all below refuses anything without
// one, so the cell-side AUTH_EXEMPT_PREFIXES never runs for this path — same
// dead-door shape the mandate door above documents (measured 2026-11-11).
//
// This door runs BEFORE the catch-all, forwards to the machine-owned cell
// (MARKETING_EVENTS_CELL, or the default owner when unset), and lets the cell
// route be the only gate: it holds the two-name closed set and the origin
// allowlist, appends one counter row, and reads nothing back. No body parser
// here — the request is piped through unchanged so the cell parses once.
const MARKETING_COLLECT_PATH = MARKETING_COLLECT_DOOR_PATH;
// 公开咨询台（marketing us-mkt-inquiry-handoff）：落地页访客提交咨询、凭受理编号
// 查状态同样没有会话，与采集门共用同一 machine-owned cell 转发。只放
// /api/marketing/public/ 两条公开路由；运营队列与状态回写（/api/marketing/inquiries/*）
// 仍留在会话闸后面。
const forwardMarketingPublic = (req, res) => {
  // 判定在 gateway/marketing-collect-door.js（纯函数，有单测钉住三条规则）。
  // 2026-11-19 教训：第一版在这行读了 cell.email，而 registry.status() 的
  // 投影字段叫 user —— 静默传 undefined 进 forwardedHeaders，每个请求 500。
  const decision = decideMarketingCollectDoor({
    owner: process.env.MARKETING_EVENTS_CELL,
    cells: registry.status(),
  });
  if (!decision.ok) {
    // 无可用 cell：如实报未采集，不假装收下（读数侧据此区分「未采集」与「零转化」）
    return res.status(decision.status).json({ accepted: false, ok: false, reason: decision.reason });
  }
  proxyHttp(req, res, {
    host: "127.0.0.1",
    port: decision.cell.port,
    headers: forwardedHeaders(req, { email: decision.cell.user, groups: [] }, credentialForEmail(decision.cell.user)),
  });
};
app.all(MARKETING_COLLECT_PATH, forwardMarketingPublic);
app.all("/api/marketing/public/inquiries", forwardMarketingPublic);
app.all("/api/marketing/public/inquiries/:receiptNo", forwardMarketingPublic);

// ── Public read-only knowledge publication (openspec: knowledge-publication) ─
// Anonymous by construction: answered here, before the cell-proxy catch-all,
// from the explicit public snapshot (KNOWLEDGE_PUBLIC_DIR). Never reads a
// cell or the team shared bundle; the cell in this pod writes the snapshot.
const PUBLIC_KNOWLEDGE_CACHE = "public, max-age=60";
app.get("/api/knowledge/public/health", (_req, res) => {
  res.setHeader("Cache-Control", PUBLIC_KNOWLEDGE_CACHE);
  res.json({ ok: true, enabled: publicationEnabled(), published: listPublicProjections().length });
});
app.get("/api/knowledge/public/pages", (_req, res) => {
  res.setHeader("Cache-Control", PUBLIC_KNOWLEDGE_CACHE);
  res.json({ pages: listPublicProjections() });
});
app.get("/api/knowledge/public/pages/:id(*)", (req, res) => {
  const page = getPublicProjection(req.params.id);
  if (!page) return res.status(404).json({ error: "Not found" });
  res.setHeader("Cache-Control", PUBLIC_KNOWLEDGE_CACHE);
  res.json({ page });
});

// Public FACET solution-ops read faces are registered above, before the
// authenticated cell dispatch catch-all. The cell server keeps its own copy
// of the same routes for direct/local use (server.js), but the gateway never
// proxies these anonymous probes into a user cell.

app.use(async (req, res) => {
  const user = resolveUser(req);
  if (!user) return rejectUnauthenticated(req, res);
  dispatchToCell(req, res, user);
});

// WebSocket upgrades take the same identity check, then pin to the user's cell
// for the life of the socket.
server.on("upgrade", async (req, socket, head) => {
  const user = resolveUser(req);
  if (!user) {
    socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  let cell;
  try {
    cell = await registry.ensure(user);
  } catch (err) {
    if (err.code === "demo_capacity") {
      const body = JSON.stringify({ error: err.friendly, code: "demo_capacity" });
      socket.write(`HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n${body}`);
      socket.destroy();
      return;
    }
    console.error(`[gateway] WS cell start failed for ${userIdFor(user.email)}: ${err.message}`);
    socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  proxyUpgrade(req, socket, head, {
    host: "127.0.0.1",
    port: cell.port,
    headers: forwardedHeaders(req, user, credentialForEmail(user.email), {
      keepUpgrade: true,
      roleHeaders: roleStore.headersFor(user.email),
      layoutHeader: layoutStore.headerValue(),
    }),
  });
  // Book the socket against the cell BEFORE any await can lose it, and release
  // it exactly once. `close` and `error` can both fire; the `done` latch keeps
  // the count from going negative and skewing the reaper's liveness view.
  const cellId = cell.userId;
  liveSockets.set(cellId, (liveSockets.get(cellId) ?? 0) + 1);
  let done = false;
  const release = () => {
    if (done) return;
    done = true;
    const next = (liveSockets.get(cellId) ?? 1) - 1;
    if (next > 0) liveSockets.set(cellId, next);
    else liveSockets.delete(cellId);
  };
  socket.once("close", release);
  socket.once("error", release);
});

// Test seam (harden-cell-execution-reliability 3.2): GATEWAY_ASSEMBLY_ONLY=1
// assembles the full route surface but skips server.listen, so the assembly
// smoke test can import this module and read the route registry without
// binding a port. Unset — the production default (`node gateway/index.js`) —
// runtime behavior is unchanged.
// 连接中断不该打死整个 gateway（2026-11-19 一次 ECONNRESET 崩了进程，
// 所有用户的 cell 一起断）。见 gateway/process-guards.js 的取舍说明。
installProcessGuards();

if (process.env.GATEWAY_ASSEMBLY_ONLY !== "1") {
  server.listen(PORT, HOST, () => {
    console.log(`[gateway] listening on http://${HOST}:${PORT} (cells under ${DATA_ROOT})`);
    console.log(`[gateway] idle reaping: ${IDLE_REAP_SECS > 0 ? `after ${IDLE_REAP_SECS}s` : "disabled (cells stay resident)"}`);
    // Warm the shell's first-paint assets into the page cache (copilot-cold-boot
    // D4): a just-scheduled pod otherwise pays a 12s disk-cold read on the
    // first human's visit. Best-effort; never blocks the listener.
    setImmediate(() => {
      void import("../lib/static-warm.js")
        .then(({ warmStaticAssets }) => warmStaticAssets(WEB_DIST, { log: (line) => console.log(line) }))
        .catch(() => {});
    });
  });
}

// Named export for scripts/test-gateway-assembly.mjs: the assembled Express
// app, so the smoke test asserts the live route registry instead of parsing
// source. No runtime effect — the gateway itself runs as a script.
export const gatewayAppForTests = app;

// No cell outlives the gateway: a redeploy would otherwise leak one process
// per user on the host. Auxiliary closes are failure-isolated on purpose: a
// throw anywhere in this chain skips everything after it (the pack-mode
// ReferenceError did exactly that — cells then died with the pod instead of
// gracefully), and cell shutdown must not depend on any of them.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    console.log(`[gateway] ${signal} — stopping ${registry.cells.size} cell(s)`);
    try { shareRegistry.close(); } catch (e) { console.error(`[gateway] share registry close failed: ${e.message}`); }
    try { if (packRegistry) packRegistry.close(); } catch (e) { console.error(`[gateway] pack registry close failed: ${e.message}`); }
    try { zhiyu.close(); } catch (e) { console.error(`[gateway] zhiyu close failed: ${e.message}`); }
    try { cellFleetReporter?.stop(); } catch { /* telemetry timer; unref'd anyway */ }
    try { dutyRing?.stop(); } catch { /* ring timer; unref'd anyway */ }
    await registry.shutdown();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
