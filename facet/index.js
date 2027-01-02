// ── Facet — the standalone share-plane service (add-facet-platform S1) ───────
//
// The pack marketplace and its registry, extracted from the 壹座 process into
// an independently deployable service (ADR-0015 homes the registry under
// facet too). Same modules, verbatim (the mp-auth reuse pattern, third
// outing): gateway/packs.js provides the registry + routes, server/logto-auth
// the OIDC session. Two identity arrival channels, one user key:
//   1. direct — OIDC authorization code against the shared Logto tenant,
//      facet's own session cookie scoped to the facet domain;
//   2. embedded — 壹座's same-origin proxy forwards the identity it already
//      verified, over an internal shared credential (x-facet-token). Without
//      that token a forwarded-identity header is ignored and the request is
//      anonymous — the public domain must not let anyone mint identities.
// With 壹座 entirely down, everything here keeps working: browsing, detail,
// skill downloads of public packs (anonymous read face), direct login,
// publishing, deploying.
//
// Third identity channel (add-facet-publish-bridge, F3.2): a paired device's
// app token — the CLI publish bridge's door. Same pairing modules as the
// gateway (pairing.js), inert without MP_TOKEN_SECRET.

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { createServer } from "node:http";
import { createRequestMetrics } from "./request-metrics.js";
import { healthPayload } from "./runtime-info.js";
import { TURN_TIMEOUT_MS } from "./task-thread-replier.js";
import { createPackRegistry, registerPackRoutes } from "../packages/facet-market/src/packs.js";
import { createSupplyStore, registerSupplyStoreRoutes } from "../gateway/supply-store.js";
import { registerVendorRoutes } from "../gateway/vendors.js";
import { registerOnboardingRoutes } from "../gateway/vendor-onboarding.js";
import { registerMarketRoutes } from "../packages/facet-market/src/market.js";
import { createLogtoAuth } from "../packages/facet-runtime/src/index.js";
import { resolveSessionSecret } from "../packages/facet-runtime/src/index.js";
import { createResolveUser } from "./identity.js";
import { initFacetMcpCatalog } from "./mcp-catalog.js";
import { getFacadeAnnotation, getRepoAnnotation, getRepoSkillAnnotation, loadRepoAnnotations } from "../packages/facet-runtime/src/index.js";
import { bundledJson, storeDir } from "../paths.js";
import { initSupplyCatalog } from "./supply-catalog.js";
import { registerTeamConsoleProxy } from "./team-console-proxy.js";
import { registerMcpRegistryJson } from "./mcp-registry-json.js";
import { registerMarketplaceJson } from "./marketplace-json.js";
import { createFacetPairing, registerPairingRoutes, withAppBearer } from "./pairing.js";
import { attachChatGatewayWs, registerChatGatewayHttpProxy } from "./chat-gateway-proxy.js";
import { registerSameNamePublishGate } from "./publish-gate.js";
import { registerStudioRoutes } from "./studio.js";
import { configureWaveLedgerDb, getTask as ledgerGetTask, listTaskEvents as ledgerListTaskEvents } from "../packages/facet-runtime/src/index.js";
import { createFleetDatabase } from "./fleets-db.js";
import { registerFleetRoutes } from "./fleets-routes.js";
import { registerMobileDispatchRoutes } from "./mobile-dispatch-routes.js";
import { registerMobileWorkRoutes } from "./mobile-work-routes.js";
import { registerTideNodeDispatchRoutes } from "./tide-node-dispatch.js";
import "../server/content-pack.js"; // registers the content/video dispatch pack adapter
import { registerDispatchKernelRoutes } from "./dispatch-kernel-routes.js";
import { registerSolutionRoutes } from "./solution-routes.js";
import { registerAbilityRoutes } from "./ability-routes.js";
import { createAbilityStore } from "../lib/ability-store.js";
import { connectorAbilityDescriptor, listConnectorProviders } from "../lib/connector-ability.js";
import { openFacetDatabase } from "../lib/facet-pg-store.js";
import { registerObjectRoutes } from "./object-routes.js";
import { refreshDomainSolutionMcpPacks } from "./domain-mcp-pack.js";
import { refreshBuiltinPacks, BUILTIN_PACK_IDS } from "../server/builtin-pack-bootstrap.js";
import { DASHBOARD_STORE_SUBDIR, materializePackDashboards, planPackDashboards } from "../lib/pack-dashboard-spec.js";
import { sendDomainsCatalog } from "../packages/facet-runtime/src/index.js";
import { registerSessionRoutes } from "./session-routes.js";
import { registerAcpChatRoutes } from "./acp-chat.js";
import { localIdentityPosture, localIdentity, registerBoardRoutes } from "./board-dispatch.js";
import { listenWithRetry } from "./bind-retry.js";
import { registerTideOverviewRoutes, registerTideConfigRoute, tideDbPath } from "./tide-overview-routes.js";
import { registerSprintRoutes } from "./sprint-routes.js";
import { registerAssistantRoutes, readRetroFromDb } from "./assistant-routes.js";
import { registerTideTaskRoutes } from "./tide-task-routes.js";
// Tide read-face backend resolution (PG-first, SQLite fallback) — one shared
// opener so every /api/tide/* face picks the same source.
import { tideReadTarget } from "./tide-read-db.js";
import { registerTaskThreadRoutes } from "./task-thread-routes.js";
import { registerTidePlanRoutes } from "./tide-plan-routes.js";
// 交流中心读面 + 动作（add-facet-comm-center 1.1）：与 platform 同一份路由模块。
import { registerAgentMessageRoutes } from "../packages/facet-runtime/src/index.js";
// Dispatch-policy read/write face (tide-card-harness-routing 1.3): GET/PUT
// /api/tide/dispatch-policy — the card routing rule table, same posture.
import { registerDispatchPolicyRoutes } from "./dispatch-policy-routes.js";
import { createRbacStore, principalFromRequest, registerRbacRoutes, rbacMiddleware } from "./rbac-routes.js";
import { createAcpChatRbac } from "../lib/rbac-acp-gate.js";
import pg from "pg";
import { facetPgUrl } from "../packages/facet-runtime/src/index.js";
// Human-board intervention write face (openspec: add-human-tide-board 2.1).
// Mounted ONLY in the localPosture.localMode block below — route-not-present
// beats in-route gate (facet-board-hardening D1): a hosted facet must answer
// 404, never 403, for a path that can write.
import { registerTideInterventionRoutes } from "./tide-intervention-routes.js";
import { registerPackDashboardRoutes } from "./pack-dashboard-routes.js";
import { registerMypacksRoutes } from "./mypacks-routes.js";
import { registerInfraRoutes } from "./infra-routes.js";
import { registerCloudProviderRoutes } from "./cloud-provider.js";
import { registerFacetSelfOpsRoute } from "./self-ops.js";
// 跨机对外入口（openspec: cross-machine-expose）：目录 + 可插拔鉴权 + 边缘数据面。
import { createExposeCapability } from "./expose-capability.js";
import { registerAgentMonitoringRoutes } from "./agent-monitoring.js";
import { registerDomainOpsRoutes } from "../server/routes/domain-ops.js";
import { registerRuntimeRoutes } from "./runtime-status.js";
import { registerCredentialRoutes } from "./credential-routes.js";
import { registerDashboardRoutes } from "./dashboard-routes.js";
import { registerAbilityCallRoutes } from "./ability-call-routes.js";
import { registerAbilityCloudAccessRoutes } from "./ability-cloud-access-routes.js";
import { registerAbilityOpsRoutes } from "./ability-ops-routes.js";
import { opsRouteAuthorized } from "./ops-authorize.js";
import { defaultAbilityOpsProviders } from "../lib/ability-ops.js";
import { createOpsService, loadOrCreateAuthority, OPS_ABILITY } from "../lib/ops-service.js";
import { registerOpsRoutes } from "../server/routes/ops.js";
import { boardSkillOps } from "../lib/board-ops.js";
import { createAbilityCallStore } from "../lib/ability-call-store.js";
import { createMemoryCloudAccessStore, createPgCloudAccessStore } from "../lib/ability-cloud-access-store.js";
import { createAbilityWakeExecutor, createProcessWakeRunner } from "../lib/ability-wake-executor.js";
import { hostedVersionsFrom } from "../lib/ability-cloud-catalog.js";
import { createPodWakeRunner, createWorkerWakeRunner } from "../lib/ability-worker-runner.js";
import { createDashboardAuthorizer } from "./dashboard-rbac.js";
import { registerWorkbenchSpecRoutes } from "./workbench-spec-routes.js";
import { registerConnectorDashboardRoutes } from "./connector-dashboard-routes.js";
import { registerConnectorRoutes } from "../server/routes/connector.js";
import { registerWorkbenchRoutes } from "./workbench-routes.js";
import { registerCapabilityRoutes } from "./capability-routes.js";
import { registerGoalRoutes } from "./goal-routes.js";
import { registerExecutionPlanRoutes } from "./execution-plan-routes.js";
import { registerHumanBriefRoutes } from "./human-brief-routes.js";
import { registerArtifactRoutes } from "./artifact-routes.js";
import { registerPackDistributionRoutes } from "./pack-distribution-routes.js";
import { createPackDistributionReleaseStore } from "../lib/pack-distribution-release-store.js";
import { registerWorkNarrativeRoutes } from "./narrative-routes.js";
import { createCollabContextAccessStore } from "../lib/collab-context-access.js";
import { createHarnessLayerStore } from "../lib/harness-layer-store.js";
import { registerCollabStandardsRoutes } from "./collab-standards-routes.js";
import { registerCollabAttentionRoutes } from "./collab-attention-routes.js";
import { registerCollabProfilesRoutes } from "./collab-profiles-routes.js";
import { registerCollabMemoryRoutes } from "./collab-memory-routes.js";
import { registerHarnessRoutes } from "./harness-routes.js";
import { registerCollabMetricsRoutes } from "./collab-metrics-routes.js";
import { registerCollabNotificationsRoutes } from "./collab-notifications-routes.js";
import { createCollabNotificationsStore } from "../lib/collab-notifications-store.js";
import { registerStewardDutyRoutes } from "./steward-duty-routes.js";
import { registerToolkitRoutes } from "./toolkit-routes.js";
import { createBrowserBroker, registerBrowserRoutes } from "./browser-domain/broker.js";
import { createContextStore, createEnvelopeCrypto, createSqliteContextBackend } from "./browser-domain/context-store.js";
import { createSteelProvider } from "./browser-domain/providers/steel.js";
import { createCdpCloudProvider } from "./browser-domain/providers/cdp.js";
import { createPlaywrightProvider } from "./browser-domain/providers/playwright.js";
import { createRunBridgeClient } from "./run-bridge-client.js";
import { machineSurfaceGuard } from "./machine-paths.js";
import { startExportSchedule, plazaExportState } from "./plaza-export-schedule.js";
import { registerMarketExportRefreshRoute } from "./market-export-refresh.js";
import { startNarrativeProjectionSchedule } from "./narrative-projection-schedule.js";
import { getAgentEntries as getBridgeAgentEntries, getMarketEntries as getBridgeMarketEntries } from "../registry-bridge.js";
import { installProcessGuards } from "../gateway/process-guards.js";
import { createPluginHost } from "./plugin-host.js";
import { createHarnessRegistry } from "../packages/facet-kernel/src/harness.js";
import {
  createCatalogGateFacade,
  createLocalMcpCatalogSource,
  pluginCatalogGate,
  publishLocalCatalogEnvironment,
} from "./mcp-catalog-local.js";
import { createGatewayCatalogSource } from "./gateway-catalog.js";
import { readJsonOr } from "../packages/facet-runtime/src/index.js";
import * as db from "../db.js";
import { ensurePlatformPgReady } from "../lib/platform-pg-bootstrap.js";
import { createBenchKernelSupervisor } from "../lib/bench-kernel-supervisor.js";
import { explainBindFailure } from "./port-holder.js";

const PORT = Number(process.env.PORT || 8080);
// The port the socket ACTUALLY holds (filled in onListening). PORT=0 means
// "any", and /api/config must advertise the real port or the SPA's boardUrl
// points nowhere — the same lie the listening log was fixed for.
let boundPort = PORT;
// Binding is BOTH an operational fact and a security one (design D1): the
// local identity fallback is enabled only when this host is loopback. Unset
// means Node binds every interface, which is NOT loopback — so a config-less
// production facet (no HOST) never hands out a passwordless owner.
const HOST = (process.env.HOST ?? "").trim() || null;
// PLATFORM_DATA_DIR 是平台侧的统一数据根（Dockerfile ENV PLATFORM_DATA_DIR=/data
// 且该目录已 chown 给 node）。facet 之前只认 FACET_DATA_ROOT/DATA_ROOT，容器里
// 两 env 都没设 → fallback 到 /app/data（root 所有，USER node 进程 EACCES，
// 2026-12-15 image smoke 实证：facet/index.js:165 createPackRegistry mkdir
// /app/data 被拒 → 容器 5s 退出 → 全快照红）。纳入 PLATFORM_DATA_DIR 修复。
const DATA_ROOT = process.env.FACET_DATA_ROOT || process.env.DATA_ROOT || (process.env.PLATFORM_DATA_DIR ? path.join(process.env.PLATFORM_DATA_DIR, "facet") : null) || path.resolve("data");
// The wave/task ledger lives in the TIDE db (TIDE_DB or ~/.facet/tide.db) —
// the SAME file `tide status`, the gate, and the board panel read. Board
// dispatch writing DATA_ROOT/fleets.db instead made every board-dispatched
// task invisible everywhere (split-brain, measured 2026-12-11), and on a k8s
// facet $HOME lives inside the pod: a reboot wiped it. fleets.db keeps ONLY
// fleet organization data.
configureWaveLedgerDb(tideDbPath());
// Boot-time backend declaration: PG env present → shared Postgres; otherwise
// the SQLite ledger file below. Log names the backend only, never credentials.
const tideReadTargetInfo = tideReadTarget(tideDbPath());
console.log(`[tide-read] backend=${tideReadTargetInfo.backend} file=${tideReadTargetInfo.dbFile ?? "(default tide.db)"}`);
const FLEET_DB_FILE = path.join(DATA_ROOT, "fleets.db");
// The SPA shell. Default is MODULE-relative (…/web/dist beside this service),
// not cwd-relative: `facet board` starts this process from whatever directory
// the user happened to be in, and a cwd default served a 404 shell there
// (observed while spiking the board bundle). Every deploy sets FACET_WEB_DIST
// explicitly (docs/pack-marketplace.md), so production is unaffected.
const WEB_DIST =
  process.env.FACET_WEB_DIST || path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web", "dist");
const PUBLIC_BASE = (process.env.PAAS_BASE_URL || `http://127.0.0.1:${PORT}`).replace(/\/+$/, "");

const splitGroups = (v, fallback) =>
  (v || fallback)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

const logtoAuth = await createLogtoAuth({
  AUTH_MODE: process.env.AUTH_MODE || "logto",
  LOGTO_ENDPOINT: process.env.LOGTO_ENDPOINT || "",
  LOGTO_APP_ID: process.env.LOGTO_APP_ID || "",
  LOGTO_APP_SECRET: process.env.LOGTO_APP_SECRET || "",
  LOGTO_CLIENT_TYPE: process.env.LOGTO_CLIENT_TYPE || "confidential",
  LOGTO_END_SESSION: process.env.LOGTO_END_SESSION || "true",
  SESSION_TTL_HRS: process.env.SESSION_TTL_HRS || "24",
  PAAS_BASE_URL: PUBLIC_BASE,
  resolveSessionSecret: () => resolveSessionSecret({ env: process.env }),
}).catch((e) => {
  // Direct login is a production requirement, but a config-less local run
  // (anonymous face only) must still boot — say why and continue.
  console.warn(`[facet] direct login disabled (${e.message})`);
  return null;
});

const pairing = createFacetPairing({
  dataRoot: DATA_ROOT,
  tokenSecret: process.env.MP_TOKEN_SECRET || "",
  ttlHours: Number(process.env.MP_TOKEN_TTL_HOURS || 12),
});

// ── Local single-user fallback (openspec: facet-local-board, design D1) ─────
// `facet board` starts this service on loopback with no login configured; in
// that ONE posture an anonymous request IS the machine's owner (the same
// `owner@local` precedent as server.js:500's `authEnabled ? null : cellUser`).
// Every other posture — login configured, or bound to a non-loopback address —
// keeps returning null (anonymous/401). The predicate is a pure, tested
// function in board-dispatch.js: this file is a boot script, so nothing in it
// can be unit-tested directly.
const localPosture = localIdentityPosture({ loginEnabled: logtoAuth !== null, host: HOST });

// 2026-12-26: local FACET is PostgreSQL-only (no SQLite fallback). Fail fast
// with an actionable message before opening any store; test fixtures can set
// PLATFORM_ALLOW_SQLITE_TESTS=1 / NODE_TEST_CONTEXT.
await ensurePlatformPgReady({ env: process.env });

// 2026-12-26: optional local zhiyantai kernel lifecycle. With BENCH_KERNEL_CMD
// set (and no explicit BENCH_KERNEL_URL), FACET spawns uvicorn under its own
// trust secret and stops it on SIGTERM/SIGINT; the bench pack proxy uses the
// injected BENCH_KERNEL_URL/BENCH_KERNEL_SECRET. No config = no-op.
const benchKernel = createBenchKernelSupervisor();
await benchKernel.start();

// `/api/mypacks`, `/api/dashboards` and `/api/toolkits` read `installed_packs`
// through db.js. The cell process initializes this database in server.js; the
// standalone facet process never did, so locally those faces always answered
// `store_not_ready` and installed packs could not surface their boards or
// toolkits. Initialize it once at boot (idempotent; degrades gracefully when
// the store is unavailable, keeping the read faces' honest not-ready state).
try {
  await db.initDb();
  // 内置 pack（knowledge / memory / zhiyu / ciyuan）的安装/刷新与 server.js 保持同一条
  // refresher：独立 facet 进程此前只刷新领域 MCP 声明，导致新内置 pack（如词元）
  // 在 canonical facet/index.js 路径下永远进不了 installed_packs。
  refreshBuiltinPacks({ db, appDir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..") });
  // 内置 pack 的静态看板也物化到 PLATFORM_DATA_DIR/pack-dashboards，否则
  // /api/dashboards 已经列出 pack:<id>:<dashboard> 但 /api/pack-dashboard/... 会 404。
  // 只处理内置包（固定四个），避免触碰市场/用户自装的看板资产。
  // 物化范围 = 所有「已装且声明了看板」的 pack，不只是固定内置包：市场/自装 pack
  // 装进 installed_packs 后 /api/dashboards 已经列出它的 board，若不物化，
  // /api/pack-dashboard/... 会 404（模型训练看板就踩过这个）。写入全程只落在
  // PLATFORM_DATA_DIR/pack-dashboards/<packId>/，不碰 pack 源码。
  let installedForBoards = [];
  try {
    installedForBoards = db.listInstalledPacks() ?? [];
  } catch (err) {
    console.warn(`[packs] installed list unreadable; dashboard materialize limited to builtins: ${err?.message || err}`);
    installedForBoards = BUILTIN_PACK_IDS.map((packId) => ({ packId, manifest: db.getInstalledPack(packId)?.manifest }));
  }
  for (const row of installedForBoards) {
    const packId = row?.packId ?? row?.pack_id ?? row?.id;
    if (!packId) continue;
    try {
      const manifest = row?.manifest ?? db.getInstalledPack(packId)?.manifest;
      if (!manifest) continue;
      const plan = planPackDashboards(manifest);
      if (plan.ok && plan.dashboards.length > 0) {
        materializePackDashboards({ baseDir: storeDir(DASHBOARD_STORE_SUBDIR), packId, plans: plan.dashboards });
      }
    } catch (err) {
      console.warn(`[packs] dashboard materialize '${packId}' skipped: ${err?.message || err}`);
    }
  }
  // 领域能力方案技能依赖的 MCP 声明（packs/domain-mcp-*）跟着镜像启动刷新；
  // 共享 refresher 的 tombstone/provenance 规则保持不变，卸载后不会被重启装回。
  refreshDomainSolutionMcpPacks({ db });
} catch (err) {
  if (err?.code === "PLATFORM_PG_REQUIRED") throw err;
  console.warn(`[facet] db init failed; installed-pack faces stay not-ready: ${err?.message ?? err}`);
}

const baseResolveUser = withAppBearer(
  createResolveUser({
    expectedToken: process.env.FACET_INTERNAL_TOKEN || "",
    // Read-only session resolution: the facet never owns the browser cookie,
    // so there is no res to slide it on — authenticate(req) would reach
    // slideCookie with an undefined res and CRASH every authenticated
    // request whose cookie sits inside the renewal half-window (live
    // 2026-10-22: pack publish/validate 502'd on a 1h-signed cookie).
    sessionAuth: logtoAuth ? (req) => logtoAuth.userFromCookie(req.headers.cookie) : null,
  }),
  pairing.appAuth,
);

// One resolver for EVERY route: the fallback is applied here, not sprinkled
// through route modules — a route that forgot it would 401 the local owner.
const resolveUser = (req) => baseResolveUser(req) ?? (localPosture.localMode ? localIdentity() : null);

function rejectUnauthenticated(_req, res) {
  return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
}

const registry = createPackRegistry({
  file: path.join(DATA_ROOT, "packs.db"),
  // Publish fan-out reaches direct registry calls too (scripts, ops sessions),
  // not just POST /api/packs. `plazaExport` is declared further down; any
  // publish happens long after module init, so the closure is safe.
  onPublished: () => plazaExport?.trigger?.(),
});
const creatorGroups = splitGroups(process.env.PACK_CREATOR_GROUPS, "creators");
const adminGroups = splitGroups(process.env.ADMIN_GROUPS, "");

const app = express();
// Same process-survival backstop as the gateway (unify-facet-run-domain-clients):
// a leaked unhandled rejection must be logged, not kill the facet service.
installProcessGuards();
app.set("trust proxy", 1);
app.disable("x-powered-by");
// 跨机对外入口：对外域名（<slug>.<FACET_EXPOSE_DOMAIN>）的请求按 Host 分流到
// expose 边缘（授权裁决 + node-agent 隧道 + 逐次审计）。必须挂在 express.json
// 之前——代理请求的 body 由边缘流式读走，不经 FACET 的 JSON 解析；非对外域名
// 的请求原样 next()，不改变 FACET 既有路由。
const exposeCapability = createExposeCapability({ dataRoot: DATA_ROOT, env: process.env });
exposeCapability.mountEdge(app);
// conversation-multi-agent-ux 2.4: facet's `#/chat` mounts 壹座's ChatPage,
// whose socket + conversation REST live in the platform gateway (one cell per
// user). Mount the relay BEFORE express.json() so proxied bodies stream
// unparsed; inert when PLATFORM_INTERNAL_URL / MP_TOKEN_SECRET are unset.
registerChatGatewayHttpProxy(app, {
  resolveUser,
  upstream: process.env.PLATFORM_INTERNAL_URL,
  tokenSecret: process.env.MP_TOKEN_SECRET,
});
// add-packaged-skills D2: publishes may carry inline skill packages (~21MiB
// manifests). This GLOBAL parser must allow it or the publish route's own
// jsonLimit is shadowed — Express runs this one first.
app.use(express.json({ limit: "24mb" }));
// 跨机对外入口的管理 API（/api/expose/*）与登录入口（/api/expose/auth/*）：
// 自带账号边界（whoami），不依赖 FACET 旧的 Logto/local 身份回退。
exposeCapability.registerRoutes(app);

// L1-platform request metrics recorder (ring buffer of /api/* responses; no external deps).
const requestMetrics = createRequestMetrics();
app.use(requestMetrics.middleware());

// Agent RBAC（agent-rbac us-rbac-single-decision-point 地基）：策略读写面 + 决策
// 记录面 + /api 写方法闸。默认档 allow，策略 mode=shadow 只记录不拦——现存链路
// 不配任何策略照旧跑，配了 enforce 才真拦。DB 不可用时熔断 30s 走默认档并在
// 决策记录里写明原因，绝不让库抖动变成静默放行/拒绝。
// 复用 facet 自己的 PG URL 解析（离散 PG_* 变量拼 URL），不走 tide-pg 的
// DAAS_DATABASE_URL 专属默认值——那条默认值是 30432 的旧台账库，连不上本机 tide。
// URL 来源：facet 车道 → TIDE_PG_* 离散变量（本机 facet-broker 的 plist 只注入
// TIDE_PG_*，没有 PG_*/FACET_PG_*）。两者都没有才判定未配置。
const rbacDbUrl = facetPgUrl() || (() => {
  const host = process.env.TIDE_PG_HOST || process.env.PG_HOST;
  const db = process.env.TIDE_PG_DATABASE || process.env.PG_DATABASE;
  if (!host || !db) return null;
  const port = process.env.TIDE_PG_PORT || process.env.PG_PORT || "5432";
  const user = process.env.TIDE_PG_USER || process.env.PG_USER || "";
  const pass = process.env.TIDE_PG_PASSWORD || process.env.PG_PASSWORD || "";
  const auth = user ? `${encodeURIComponent(user)}${pass ? `:${encodeURIComponent(pass)}` : ""}@` : "";
  return `postgresql://${auth}${host}:${port}/${db}`;
})();
const rbacPool = rbacDbUrl ? new pg.Pool({ connectionString: rbacDbUrl, max: 4, connectionTimeoutMillis: 3000 }) : null;
// 永忆页库（fd_memory）与 facet 台账是同一个 PG 实例的两个库：连接参数照抄，
// 只换库名。永忆的主体（memory.pages / writes / page_links）在这个库里，看板
// 报"记忆页"时必须读它——读 facet 库里的协作摘要会把 1,183 报成 11。
// FD_MEMORY_PG_URI 可显式覆盖（另一台机器上永忆单独部署时）。
const memoryDbUrl = (() => {
  if (process.env.FD_MEMORY_PG_URI) return process.env.FD_MEMORY_PG_URI;
  if (!rbacDbUrl) return null;
  try {
    const url = new URL(rbacDbUrl);
    url.pathname = "/fd_memory";
    return url.toString();
  } catch {
    return null;
  }
})();
const memoryPool = memoryDbUrl ? new pg.Pool({ connectionString: memoryDbUrl, max: 3, connectionTimeoutMillis: 3000 }) : null;
// 运维能力（establish-tide-ops-capability）读面连的是 fleet 共享账本：work_nodes 心跳 +
// node_identities/node_events（同一 PG 实例、另一个库 facet_work、schema fleet）。
// 只认显式配置（OPS_LEDGER_PG_URL / FACET_WORK_STORE_URL），否则不接线——宁可直接说
// "运维能力未接线"，也不拿另一个库的数据冒充机器现状。
const opsDbUrl = (() => {
  const raw = process.env.OPS_LEDGER_PG_URL || process.env.FACET_WORK_STORE_URL || null;
  if (!raw) return null;
  try {
    // FACET_WORK_STORE_URL 的形态是 postgres://…:5432/facet_work?schema=fleet。node-postgres
    // 会把不认识的 query 参数当启动参数发给服务端（服务端不认 schema），所以 schema 必须
    // 翻译成 search_path 的 options，而不是原样留在连接串里。
    const url = new URL(raw);
    const schema = url.searchParams.get("schema") || process.env.OPS_LEDGER_SCHEMA || "fleet";
    url.searchParams.delete("schema");
    url.searchParams.set("options", `-c search_path=${schema},public`);
    return url.toString();
  } catch {
    return null;
  }
})();
const opsPool = opsDbUrl ? new pg.Pool({ connectionString: opsDbUrl, max: 4, connectionTimeoutMillis: 3000 }) : null;
const opsLedger = opsPool
  ? {
      query: (sql, params) => opsPool.query(sql, params),
      exec: (sql, params) => opsPool.query(sql, params),
    }
  : null;
// CA 必须跨重启稳定：换了 CA，所有已签发凭据同时验签失败，表现出来就是"机器集体掉线"。
// 启动期 PG 可能瞬时超时（机队同时上报、巡检压着、PG 刚起），一次失败就永久关掉运维能力
// 等于"这次起得慢就再也看不见机器"。所以这里退避重试；仍失败才如实说未接线。
const opsAuthority = opsLedger
  ? await (async () => {
      const delays = [1000, 2000, 4000, 8000, 15000];
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await loadOrCreateAuthority({ query: opsLedger.query, exec: opsLedger.exec });
        } catch (e) {
          if (attempt >= delays.length) {
            console.warn("[ops] CA 载入失败，运维能力不接线（不放行任何签发）:", e.message);
            return null;
          }
          console.warn(`[ops] CA 载入失败第 ${attempt + 1} 次，${delays[attempt]}ms 后重试:`, e.message);
          await new Promise((r) => setTimeout(r, delays[attempt]));
        }
      }
    })()
  : null;
const opsService =
  opsLedger && opsAuthority
    ? createOpsService({ query: opsLedger.query, exec: opsLedger.exec, authority: opsAuthority.authority })
    : null;
if (opsService) {
  console.log(`[ops] CA 来源 ${opsAuthority.source}（keyId=${opsAuthority.keyId}）`);
  // 心跳缺口与动作超时要有机制去扫，而不是等某个会话想起来：
  // 一次调度失败只记一条 gap；超时动作按 expired 收尾并留事件。
  const sweep = async () => {
    try {
      await opsService.sweepHeartbeatGaps();
      await opsService.sweepExpiredActions();
    } catch (e) {
      console.warn("[ops] 巡检降级:", e.message);
    }
  };
  opsService
    .ensureSchema()
    .then(sweep)
    .catch((e) => console.warn("[ops] 账本建表降级（读面会如实报 SOURCE_UNAVAILABLE）:", e.message));
  const timer = setInterval(sweep, 60_000);
  if (typeof timer.unref === "function") timer.unref();
}
if (!rbacPool) console.warn("[rbac] 未配置 PG（facetPgUrl() 为空）：策略面会以 500 呈现，闸走默认档");
const rbacStore = createRbacStore({
  query: async (sql, params) => {
    if (!rbacPool) throw new Error("RBAC 未配置 PG（facetPgUrl() 为空）");
    return rbacPool.query(sql, params);
  },
  // 生产默认档：Agent/服务默认拒绝（FACET_RBAC_DEFAULT_EFFECT=allow 可显式退回）；
  // 人类账号在中间件里始终默认放行，由登录/管理员组鉴权，显式 deny 策略仍可拦。
  defaultEffect: process.env.FACET_RBAC_DEFAULT_EFFECT === "allow" ? "allow" : "deny",
});
let acpChatRoutes = null;
registerRbacRoutes(app, {
  resolveUser,
  store: rbacStore,
  getSessionSnapshots: () => acpChatRoutes?.snapshots?.() ?? [],
  // us-rbac-pack-layering：/api/rbac/toolface 带 packId 时从已安装 pack 的 manifest 推导生效工具面。
  getInstalledPack: (packId) => db.getInstalledPack(packId),
});
app.use(rbacMiddleware({
  resolveUser,
  store: rbacStore,
  channel: "facet-api",
  // 云端能力接入面自己有登录门（ability_login_required + loginUrl）。匿名 POST 交给它回话，
  // 不要让 RBAC 先答"凭证非法"——两条门都说 401，但客户需要看到"请先登录"。
  // 导出刷新端点自带门（x-facet-internal-token；未配 token 即 403 endpoint_closed）。
  // 运维脚本/流水线没有 RBAC 身份，匿名 POST 若先被 RBAC 判成"凭证非法"，
  // 这条门就永远走不到——交回路由自己答（403 reason 与 202 都在那里）。
  anonymousFallThroughPaths: ["/api/abilities/cloud-access/", "/api/market/export/refresh"],
  onError: (e) => console.error("[rbac] policy read degraded:", e.message),
}));
// ACP 会话的目录读改闸：fs 请求走同一颗裁决点 evaluateDirAccess（默认拒绝、
// 读≠写），决策记录落库并保留降级声明的 reason/policyId（us-rbac-local-directory）。
const acpChatRbac = createAcpChatRbac({
  store: rbacStore,
  channel: "acp-chat",
  principal: () => ({
    kind: "agent",
    id: process.env.FACET_ACP_AGENT_ID || "acp-chat",
    teamId: process.env.FACET_ACP_TEAM_ID || null,
    roleId: process.env.FACET_ACP_ROLE_ID || null,
  }),
});

app.get("/api/health", (_req, res) => res.json(healthPayload()));
// 本地 runtime 状态读面（仅有 FACET_RUNTIME_DIR 时存在）：人看 /runtime，智能体读 /api/runtime/status。
registerRuntimeRoutes(app);
// 凭据能力读面：人看 /credentials，机器读 /api/credentials，明文走 owner 审批（us-credentials-web-face）。
registerCredentialRoutes(app, { resolveUser });
// Agent/Pack 监控读面（匿名只读聚合）与本地事件写面：先注册，运行时也注入 ACP 对话回合。
const agentMonitoring = registerAgentMonitoringRoutes(app, { dataRoot: DATA_ROOT, resolveUser });
// FACET 自身的领域 solution-ops 读面（匿名、只读、仅聚合计数），挂在 RBAC 闸之前。
registerFacetSelfOpsRoute(app);
// 平台托管领域（智语 / 营销 / 万星 / 投研）的匿名 solution-ops 读面。
registerDomainOpsRoutes(app);
// 云端 remote provider 声明 + 连接状态（public：匿名壳层也要能决定显隐云端入口）。
registerCloudProviderRoutes(app);
app.get("/api/metrics", (_req, res) => res.json({ ok: true, service: "facet", ...requestMetrics.snapshot(), uptimeSec: Math.round(process.uptime()), rssBytes: process.memoryUsage().rss }));

// Identity probe for the SPA header. `creator`/`admin` are computed HERE —
// the group-name envs (PACK_CREATOR_GROUPS / ADMIN_GROUPS) are server
// config the client must not duplicate (add-facet-content-management).
// `accessMode` (add-opening-gates) exposes the effective publish/deploy
// posture (closed = creator group required; open = any authenticated user).
const accessMode = String(process.env.PACK_ACCESS_MODE || "").toLowerCase() === "open" ? "open" : "closed";
// Whether THIS deployment can actually start a login. `logtoAuth` is null when
// the Logto config is missing (see the createLogtoAuth catch above), and the
// shell must not offer a login entry it cannot honour — the link would 404.
// Reported in every branch, signed in or not: the shell decides before it knows
// who you are.
const loginEnabled = Boolean(logtoAuth);
app.get("/api/whoami", (req, res) => {
  const user = resolveUser(req);
  if (!user) return res.json({ email: null, groups: [], creator: false, admin: false, accessMode, loginEnabled, vendors: [] });
  const groups = user.groups ?? [];
  res.json({
    email: user.email,
    groups,
    creator: creatorGroups.some((g) => groups.includes(g)),
    admin: adminGroups.some((g) => groups.includes(g)),
    accessMode,
    loginEnabled,
    // Vendor supply-open: active bindings for the SPA's publish attribution
    // picker and the onboarding console. Capability stays server判定 — this
    // is a display projection only (design D1).
    vendors: (registry.vendors?.bindingsFor(user.email) ?? []).map((b) => ({ slug: b.slug, displayName: b.displayName, role: b.role })),
  });
});

// Auth-state probe for the shared web frontend (web/src/hooks/useAuth.ts).
// Facet is anonymous-browsable, but when Logto is configured the same hook
// must read login state — without this route it 404s and blocks the whole SPA.
app.get("/api/auth/me", (req, res) => {
  const user = resolveUser(req);
  const groups = user?.groups ?? [];
  res.json({
    mode: loginEnabled ? "logto" : "none",
    email: user?.email ?? null,
    groups: user ? groups : [],
    adminGroups,
    isAdmin: user ? adminGroups.some((g) => groups.includes(g)) : false,
    authenticated: Boolean(user?.email),
    loginUrl: loginEnabled ? "/auth/login" : "",
    logoutUrl: loginEnabled ? "/api/auth/logout" : "",
    ssoConfigured: false,
    ssoAuthenticated: false,
    ssoEmail: null,
  });
});

// MyPacks read face (openspec: add-facet-pack-dashboard-ia 1.1): GET
// /api/mypacks is mounted BEFORE the 501 stubs below so authenticated reads
// get the read-only projection; non-GET still falls through to the stub.
// HEAD is claimed by the stub FIRST (R1 in mypacks-routes.js): HEAD is not a
// 200 read and must not hit the read face.
app.head("/api/mypacks", rejectUnauthenticatedSoft);
registerMypacksRoutes(app, { resolveUser });

// Unified dashboard discovery (Facet dashboard platform): built-in Facet boards
// + dashboards declared by installed packs. Read-only, same auth posture as
// /api/mypacks; no board link needs hard-coding in product views.
registerDashboardRoutes(app, { resolveUser, rbacStore });
// Workbench spec 读面（add-workbench-runtime）：FACET 与壹座的 /workbench/:specId 读同一目录。
registerWorkbenchSpecRoutes(app);
// Ability op 读面（add-dashboard-spec-migration / us-dashboard-read-honest）：统一 read envelope。
registerAbilityOpsRoutes(app, {
  // 12 条 builtin/layer 平台看板的数据 op（真实本地台账）+ 通用读面 op。
  providers: {
    ...defaultAbilityOpsProviders,
    ...boardSkillOps({
      query: rbacPool ? (sql, params) => rbacPool.query(sql, params) : null,
      queryMemory: memoryPool ? (sql, params) => memoryPool.query(sql, params) : null,
    }),
    // 运维岗读面（establish-tide-ops-capability）：会话用 ops.nodes / ops.verdict /
    // ops.nodeEvents / ops.identities / ops.actions 直接问机器现状，不经任何网页。
    ...(opsService ? opsService.providers() : {}),
  },
});
// 运维 HTTP 面（机器 enroll/report/rotate 自证；join/view/act 过 RBAC 闸）。
// 无 service 时该面 fail-closed 503，不会退化成"看不见就不上报"。
registerOpsRoutes(app, {
  service: opsService,
  authorize: async ({ req, action }) => {
    const remoteAddress = req.socket?.remoteAddress;
    const principal = principalFromRequest(req, resolveUser);
    // 读面（ops.view）Agent 可以看——AI 看不见机器就等于人看不见机器。
    // 「签发机器凭据」和「给机器下发动作」只允许回环 + 人类账号：本机 owner 免登录
    // 的语义只在回环成立，而端口绑所有接口（HOST 默认为空）。实测不判这一条时，
    // 未认证的 POST /api/ops/join 会拿到 201 + 明文 token。
    // RBAC 只对"远程/Agent"这半边负责：本机人类写面不该被默认 deny 挡死（见 ops-authorize.js）。
    if (!rbacStore) return opsRouteAuthorized({ action, remoteAddress, principal, rbacAllowed: false });
    const verb = action === "ops.act" ? "run" : "read";
    const verdict = await createDashboardAuthorizer({ store: rbacStore }).authorize({
      req,
      resolveUser,
      action: verb,
      resource: `ability:${OPS_ABILITY}`,
    });
    return opsRouteAuthorized({ action, remoteAddress, principal, rbacAllowed: verdict?.allowed === true });
  },
});
// Ability call telemetry (bind-ability-to-dashboard): widget 取数与动作的留痕 +
// 统计读面。写入口按事件种类过 dashboard.read / dashboard.run gate（rbacStore 可用时）。
if (rbacPool) {
  registerAbilityCallRoutes(app, {
    store: createAbilityCallStore({ query: (sql, params) => rbacPool.query(sql, params) }),
    resolveUser,
    authorizer: rbacStore ? createDashboardAuthorizer({ store: rbacStore }) : null,
  });
}
// 云端能力访问门（ability-hosting）：设备配对、撤销、授权五元组、短期收窄令牌、调用裁决、计量。
// 有 PG 就落库（设备/授权/用量/计量样本四张表，首次写入建表），没有就退回内存口子并告警——
// 内存版行形状与 PG 版一致，换后端不动调用方；但"重启即丢"必须让人看见，不能默默降级。
const cloudAccessStore = rbacPool
  ? createPgCloudAccessStore({ query: (sql, params) => rbacPool.query(sql, params) })
  : createMemoryCloudAccessStore();
if (!rbacPool) console.warn("[ability-cloud-access] 未配置 PG：设备/授权/用量只在内存里，重启即丢");
// 按需唤醒执行器：默认关（FACET_ABILITY_WAKE=1 才开）。开了也不是"常驻池"——
// 槽位只在被调用时起，idle 到点由路由侧 sweep 真停；runner 可换 pod/沙箱而不改契约。
// runner 三档，都实现同一个 ability-worker-runner/1 契约（换通道不改调用方）：
//   1. FACET_ABILITY_POD 给了目标 pod → `kubectl exec -i` 进 pod 跑 worker（云端托管形态，
//      进程活在 pod 的 cgroup 里，pod 回收即结束，不占宿主常驻）；
//   2. FACET_ABILITY_WORKER 给了脚本路径 → 本机子进程跑同一个 worker（单机自托管）；
//   3. 都没有 → 只起进程的 runner：支持 wake 但不支持 invoke，/invoke 会明说 503 unsupported，
//      不会假装执行过。
const abilityPodTarget = process.env.FACET_ABILITY_POD || "";
const abilityWakeRunner = abilityPodTarget
  ? createPodWakeRunner({
      pod: abilityPodTarget,
      namespace: process.env.FACET_ABILITY_POD_NS || null,
      context: process.env.FACET_ABILITY_KUBE_CONTEXT || null,
      container: process.env.FACET_ABILITY_POD_CONTAINER || null,
      script: process.env.FACET_ABILITY_WORKER || "/app/ability-worker.mjs",
      spawn,
      timeoutMs: Number(process.env.FACET_ABILITY_WORKER_TIMEOUT_MS || 0) || 30_000,
    })
  : process.env.FACET_ABILITY_WORKER
    ? createWorkerWakeRunner({
        script: process.env.FACET_ABILITY_WORKER,
        spawn,
        timeoutMs: Number(process.env.FACET_ABILITY_WORKER_TIMEOUT_MS || 0) || 15_000,
      })
    : createProcessWakeRunner({ spawn });
if (abilityPodTarget) console.log(`[ability-cloud-access] runner=pod ${abilityPodTarget}${process.env.FACET_ABILITY_POD_NS ? `@${process.env.FACET_ABILITY_POD_NS}` : ""}`);
const abilityWake = process.env.FACET_ABILITY_WAKE === "1"
  ? createAbilityWakeExecutor({
      runner: abilityWakeRunner,
      policy: {
        idleReleaseSeconds: Number(process.env.FACET_ABILITY_WAKE_IDLE_SEC || 120),
        warmHoldSeconds: Number(process.env.FACET_ABILITY_WAKE_WARM_SEC || 600),
        maxLive: Number(process.env.FACET_ABILITY_WAKE_MAX_LIVE || 2),
        maxWarm: Number(process.env.FACET_ABILITY_WAKE_MAX_WARM || 2),
      },
    })
  : null;
if (!abilityWake) console.warn("[ability-cloud-access] 未开启按需唤醒（FACET_ABILITY_WAKE=1 开启）；/wake 将返回 503 而不是假装能起");
// Versioned Ability registry (ability layer): packs/agents bind abilityRefs;
// the runtime resolves them into immutable mount snapshots, so abilities can
// be updated independently of pack releases.
let abilityStore = null;
try {
  const abilityDb = openFacetDatabase({ file: path.join(DATA_ROOT, "packs.db"), label: "packs" }).db;
  abilityStore = createAbilityStore({ db: abilityDb });
} catch (err) {
  console.warn(`[facet] ability registry unavailable: ${err?.message || err}`);
}

registerAbilityCloudAccessRoutes(app, {
  store: cloudAccessStore,
  resolveUser,
  authorizer: rbacStore ? createDashboardAuthorizer({ store: rbacStore, channel: "facet-cloud-access" }) : null,
  wake: abilityWake,
  // 目录：只列"云端真能承担"的能力 = 有版本、且 manifest 声明了驻留档；服务面声明自洽。
  // 取数口径在 lib/ability-cloud-catalog.js 的 hostedVersionsFrom 里（纯函数，可单测）：
  // "上架成功 ≠ 云端承担"，目录只列声明了驻留档的稳定版。
  listHosted: hostedVersionsFrom(abilityStore),
});
// Personal workbench (per-principal overlay + team-template publish gate).
registerWorkbenchRoutes(app, {
  resolveUser,
  rbacStore,
  rbacQuery: rbacPool ? (sql, params) => rbacPool.query(sql, params) : null,
  webDist: WEB_DIST,
  adminGroups,
});
registerCapabilityRoutes(app, { resolveUser });
registerGoalRoutes(app, { resolveUser });
registerExecutionPlanRoutes(app, { resolveUser });
registerHumanBriefRoutes(app, { resolveUser });
registerArtifactRoutes(app, { resolveUser, env: process.env });
// pack.distribute 发布台账（pack-distribution-api/1）：真实发布后的记录、
// 列表、详情与撤回登记，落在共享 PG（与 artifact 台账同一 rbacPool）。
registerPackDistributionRoutes(app, {
  resolveUser,
  env: process.env,
  createStore: rbacPool
    ? () => createPackDistributionReleaseStore({ query: (sql, params) => rbacPool.query(sql, params) })
    : undefined,
});
registerWorkNarrativeRoutes(app, {
  resolveUser,
  createContextAccessStore: () => createCollabContextAccessStore({ env: process.env }),
  createNotificationsStore: () => createCollabNotificationsStore({ env: process.env }),
});
registerCollabStandardsRoutes(app, { resolveUser });
registerCollabAttentionRoutes(app, {
  resolveUser,
  createNotificationsStore: () => createCollabNotificationsStore({ env: process.env }),
});
registerCollabProfilesRoutes(app, {
  resolveUser,
  createNotificationsStore: () => createCollabNotificationsStore({ env: process.env }),
});
registerCollabMemoryRoutes(app, { resolveUser });
registerHarnessRoutes(app, {
  resolveUser,
  createStore: () => createHarnessLayerStore({ env: process.env }),
});
registerCollabMetricsRoutes(app, { resolveUser });
registerCollabNotificationsRoutes(app, { resolveUser });
registerStewardDutyRoutes(app, { resolveUser });

// Named toolkit discovery: one pack may declare several `manifest.toolkits[]`
// bundles; this read face lists all of them for downstream team builders.
registerToolkitRoutes(app, { resolveUser });

// Cell-side install surface: subscribing records at the market (works here),
// but materializing into a cell is a 壹座 surface by design (browser-mediated
// install, D8). The SPA dialog surfaces this message verbatim.
app.all("/api/mypacks", rejectUnauthenticatedSoft);
app.all("/api/mypacks/*", rejectUnauthenticatedSoft);
function rejectUnauthenticatedSoft(_req, res) {
  res.status(501).json({
    error: "安装/卸载由壹座统一管理（installed_packs 写入在壹座）；FACET 只读已安装状态。请在壹座 → Pack（发现 Pack / 管理已安装）中操作。",
    code: "INSTALL_IS_A_BASE_SURFACE",
  });
}

if (logtoAuth) logtoAuth.register(app);

// Pairing doors (bindcode + pair/challenge/login + device management) before
// the pack routes — the CLI publish bridge's login rides them.
registerPairingRoutes(app, {
  appAuth: pairing.appAuth,
  mpBindings: pairing.bindings,
  resolveUser,
  rejectUnauthenticated,
});

// Same-name publish gate (add-mixed-fleet-packs-and-market-consolidation D5):
// a pre-route ahead of the publish handler — registration order is what makes
// it run first. One author, one name: a same-name republish is a structured
// 409 naming the existing pack and the upgrade path; nothing is stored.
registerSameNamePublishGate(app, { registry, resolveUser });

// Facet-owned fleet organization plane (facet-owns-its-fleets): the fleet
// list, organization detail and console read/write against this process's own
// fleets.db — no platform proxy. Organization only: nothing here dispatches a
// turn or starts an executor. Mounted BEFORE registerPackRoutes so the more
// specific `/api/fleets/*` paths match first.
const fleetDb = createFleetDatabase({ file: FLEET_DB_FILE });
// One run-domain client for the whole process: the organization readout and
// the mobile dispatch plane hold the SAME credential + owner discipline, so a
// second instance would only be a second place for them to drift.
const runClient = createRunBridgeClient();
registerFleetRoutes(app, {
  resolveUser,
  dataRoot: DATA_ROOT,
  fleetDb,
  adminGroups,
  registry,
  // Read-only run-domain client: pulls run blocks for a linked fleet. Unset
  // env leaves it a no-op (status "unconfigured"), so the console degrades
  // honestly to organization-only — the facet stays readable with 壹座 down.
  runClient,
});

// Local board dispatch face (openspec: facet-local-board, design D3): wave
// dispatch through the in-process tide engine and single-post assignment
// through the SAME ACP substrate the CLI uses — both against THIS fleets.db.
//
// Write face ONLY in local mode (loopback + no login). A dispatch route spawns
// worker turns on the host; exposing it on the public facet domain would let
// any logged-in visitor run a process. Outside local mode these paths simply
// 404, which is the honest answer — there is no board there.
//
// The READ face (tide progress panel) is mounted SEPARATELY below, behind
// authentication: a hosted deployment shows its own ledger to any logged-in
// user, while the write face stays strictly local (facet-board-hardening D1:
// route-not-present beats in-route gate — the write code path must be
// unreachable, not merely refused).
if (localPosture.localMode) {
  registerBoardRoutes(app, {
    resolveUser,
    fleetDb,
    dataRoot: DATA_ROOT,
    adminGroups,
  });
  // POST /api/tide/intervene — 「要求返工」/「追加指令」 from the human board.
  // Inside this block on purpose: the module ALSO refuses non-local postures,
  // so a hosted deployment has no handler at all (404) and a mistaken second
  // mount still cannot open the write path.
  registerTideInterventionRoutes(app, {
    resolveUser,
    dbFile: tideDbPath(),
    posture: localPosture,
  });
}

// Tide progress panel (user: "tide 的看板看不到进度"): the wave/task ledger
// lives in ~/.facet/tide.db, NOT DATA_ROOT/fleets.db, so the fleet console can
// never show it. READ-ONLY projection, mounted in BOTH postures:
//   local (loopback, no login)  → anonymous resolves to owner@local → open
//   hosted (login configured)   → registerTideOverviewRoutes 401s anonymous,
//                                  any logged-in user reads this deployment's
//                                  own ledger (facet-board-hardening D1/D2)
// Writing is impossible here: the module only ever calls `db.prepare(...).all()`.
//
// The posture is injected (add-human-tide-board 2.1): the attention face reports
// `intervention.available` from THIS process's posture, not from whatever
// identity the request happened to resolve. Local ⇒ true; hosted ⇒ false with
// the honest mount reason. The write face above exists only in the localMode
// block, so the read face and the write face agree by construction.
registerTideOverviewRoutes(app, { resolveUser, posture: localPosture, fleetDb });
// Tide fast-sprint read face (human board /sprint + agent-readable JSON).
registerSprintRoutes(app, { resolveUser, writeEnabled: localPosture.localMode });
registerAssistantRoutes(app, {
  resolveUser,
  readSlotsSnapshot: async () => {
    const { readSlotsSnapshot } = await import("./tide-slots.js");
    return readSlotsSnapshot({ target: Number(process.env.TIDE_SLOT_TARGET || 18) || 18 });
  },
  getMetrics: () => ({ ok: true, service: "facet", ...requestMetrics.snapshot(), uptimeSec: Math.round(process.uptime()), rssBytes: process.memoryUsage().rss }),
  readRetro: ({ days = 7 } = {}) => readRetroFromDb(tideDbPath(), days),
});

// Task detail / lanes surface (facet-task-dashboard-interaction 1.1): the
// board could READ cards but had no detail or action face. Same two-posture
// contract as the overview face — reads mount in both, writes answer
// write_face_hosted unless posture.localMode === true.
registerTideTaskRoutes(app, {
  resolveUser,
  dbFile: tideDbPath(),
  posture: localPosture,
});

// ── Task-thread hosted turn seam (task-conversation-surface 2.1) ────────────
//
// The replier's hosted fallback (D2/D4): a worker worktree only exists on the
// machine that dispatched the card, so in the pod the recorded runCwd never
// resolves. When it is missing, runThreadTurn hands the turn to this seam,
// which runs ONE turn through the SAME kernel session runtime /api/session
// uses (createSession from packages/facet-kernel/src/session.js, the dsh
// lane) — a NEW session whose prompt already carries the task context
// (buildTaskContextPrompt in the replier).
//
// Provider comes from the PROCESS env (LLM_BASE_URL / LLM_API_KEY / LLM_MODEL,
// the platform lane the image injects), never a per-request BYOK key: a task
// turn has no request scope. Missing any part is a structured `no_provider` —
// the route records it as a system row; honest degradation, never a silent
// platform credential. The turn is bounded by the same 180s as the CLI path.

function createHostedTurn({ env = process.env } = {}) {
  const baseUrl = String(env.LLM_BASE_URL ?? "").trim();
  const apiKey = String(env.LLM_API_KEY ?? "").trim();
  const model = String(env.LLM_MODEL ?? "").trim();
  const missing = [];
  if (!baseUrl) missing.push("LLM_BASE_URL");
  if (!apiKey) missing.push("LLM_API_KEY");
  if (!model) missing.push("LLM_MODEL");
  if (missing.length) {
    return async () => ({ ok: false, code: "no_provider", reason: `进程未配置模型 provider（缺 ${missing.join("、")}）` });
  }
  // The sidecar (and every upstream it fronts) speaks the OpenAI-compatible
  // wire: Bearer auth + /v1/chat/completions. The earlier dsh-Messages route
  // (api:"deepseek" → x-api-key + /messages) 403'd against it and every turn
  // landed as `emptyTurn` — measured 2026-12-16 on the production pod. One
  // plain HTTP call keeps the seam behaviourally identical ({ok,text,...}).
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  return async function runHostedTurn({ prompt }) {
    const sessionId = crypto.randomUUID();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TURN_TIMEOUT_MS);
    try {
      const resp = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: String(prompt ?? "") }],
          max_tokens: 2048,
        }),
        signal: controller.signal,
      });
      const body = await resp.text();
      if (!resp.ok) {
        return { ok: false, code: "session_failed", reason: `LLM ${resp.status}: ${body.slice(0, 300)}` };
      }
      let doc = null;
      try { doc = JSON.parse(body); } catch { /* fallthrough to the honest failure */ }
      const text = doc?.choices?.[0]?.message?.content;
      if (typeof text !== "string" || !text.trim()) {
        return { ok: false, code: "session_failed", reason: `turn ended without assistant text (model=${model})` };
      }
      return { ok: true, text, sessionId, harness: `llm:${model}` };
    } catch (err) {
      const code = err?.name === "AbortError" ? "turn_timeout" : "session_failed";
      return { ok: false, code, reason: String(err?.message ?? err).slice(0, 500) };
    } finally {
      clearTimeout(timer);
    }
  };
}

// Task conversation threads (openspec: facet-task-conversations): one message
// thread per card, stored in facet's own threads.db (the tide ledger is a
// snapshot-pushed read-only projection). Reads in both postures; writes are
// local-only, same wall as the ask/cancel face. The AI reply turn resumes the
// task's recorded worker session through `facet chat --json`; when the
// recorded runCwd is missing (pod ≠ dispatch machine), the injected
// runHostedTurn seam runs the turn in-process instead (task-conversation-surface 2.1).
registerTaskThreadRoutes(app, {
  resolveUser,
  posture: localPosture,
  adminGroups,
  dbFile: tideDbPath(),
  dataRoot: DATA_ROOT,
  getTask: (taskId) => ledgerGetTask(taskId),
  listEvents: (taskId) => ledgerListTaskEvents(taskId),
  runHostedTurn: createHostedTurn({ dataRoot: DATA_ROOT }),
});

// Plan review face (change-proposal-review-gate 1.3): GET
// /api/tide/changes/:id/plan — the solution's card chain / acceptance /
// file face for the human review gate. Pure read, same posture as above.
registerTidePlanRoutes(app, { resolveUser });
registerDispatchPolicyRoutes(app, { resolveUser });

// 交流中心读面 + 动作（add-facet-comm-center 1.1；2026-12-25 接入 facet 可见面）：
// 与 platform 同一份 server/routes/agent-messages.js，状态机/表都不复制。
// DB 口径取 FACET_PG_URI（facet 库）——facet 角色对 tide 库无权限，
// 而 TIDE_PG_URI 会被 lib/tide-pg-url 的 pgUrl 优先选中，所以显式钉死。
registerAgentMessageRoutes(app, {
  resolveUser,
  // authEnabled: true 让「resolveUser 判不出人 = 401」而不是回落到 cell 主人。
  authEnabled: true,
  env: process.env.FACET_PG_URI
    ? { ...process.env, FACET_AGENT_MSG_DATABASE_URL: process.env.FACET_PG_URI }
    : process.env,
});

// Same-origin discovery for the SPA (tide-portable-onboarding 3.3): GET
// /api/config answers { tideBoardUrl } with THIS service's base, so a local
// `facet dashboard` shows its own ledger with zero configuration instead of
// the honest "not connected" block. Read-only with no operator data, so it is
// reachable before login — the same posture as the gateway's anonymous answer.
registerTideConfigRoute(app, {
  publicBase: (process.env.PAAS_BASE_URL || "").trim(),
  getPort: () => boundPort,
});

// Pack-native dashboards (openspec: pack-native-dashboards 3.3): one read-only
// route serving the static assets an installed pack declared in its manifest
// `dashboard` section, always under `CSP: sandbox allow-scripts` (no
// allow-same-origin) and with zero credential injection. Mounted in BOTH
// postures on purpose — the bytes are public static files with no data access,
// so there is no operator data to keep behind a local-only gate; the DATA
// endpoints the dashboard reads keep their own auth/CORS. Unknown or
// uninstalled pack ⇒ 404, which is what makes uninstall close the URL.
registerPackDashboardRoutes(app, {
  getInstalledPack: (packId) => db.getInstalledPack(packId),
  resolveUser,
  // No PG pool = explicit test/local SQLite fixture: pack dashboards are public
  // static bytes, so there is no RBAC store to ask (the SQLite fixture has no
  // rbac_policies table and the authorizer would fail-closed every dashboard).
  rbacStore: rbacPool ? rbacStore : null,
});

// My chart packs (add-facet-pack-dashboard-ia): the "我的" dashboard lists the
// packs this owner published; read-only, owner-scoped through resolveUser.

// Mobile work mode (openspec: facet-mobile-dispatch): the phone's dispatch,
// AG-UI stream proxy, owner-only inbox and answer lane. Same app-token identity
// as the rest of the facet; no cell is ever reachable from the phone directly.
registerMobileDispatchRoutes(app, { resolveUser, fleetDb, runClient, registry, adminGroups });

// Mobile multi-machine work control plane: machines / projects / work over the
// shared facet work book (same store the `facet work up --node` machines pull
// from). Pack-agnostic: a project is a project, whatever pack consumes it.
registerMobileWorkRoutes(app, { resolveUser });

// Facet cross-node tide card dispatch (us-mm-facet-dispatch): choose a node
// from the shared work registry and put a tide card on it. The node-side
// worker claims as that node id and commits in its own worktree; an offline
// node or missing harness keeps the card offered with a named reason.
registerTideNodeDispatchRoutes(app, { resolveUser });

// FACET dispatch kernel visible surface: registered pack adapters + shared
// slot pool/landing lock status. Pack adapters (Tide first) plug into the
// generic kernel in packages/facet-runtime/src/dispatch.js.
registerDispatchKernelRoutes(app, { resolveUser });

// Solution projection API (read-only domain details + install state + evidence placeholder).
registerSolutionRoutes(app, {
  resolveUser,
  dataRoot: DATA_ROOT,
  webDist: WEB_DIST,
  rbacStore,
});

if (abilityStore) {
  registerAbilityRoutes(app, { store: abilityStore, resolveUser, rbac: { store: rbacStore } });
}

// Connector is a FACET global Ability with a pluggable provider (default
// OpenConnector). Read-only provider descriptors live on the FACET host so the
// ability page and local runtime can see the selected provider without
// exposing credentials or reaching into the cell-only connector routes.
app.get("/api/connector/providers", (_req, res) => {
  res.setHeader("cache-control", "no-store");
  res.json({ ok: true, providers: listConnectorProviders() });
});
app.get("/api/connector/ability", (_req, res) => {
  try {
    res.setHeader("cache-control", "no-store");
    res.json({ ok: true, ...connectorAbilityDescriptor() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.code || "connector_ability_unavailable", message: String(err?.message || err) });
  }
});
// Connector Ability board (FACET-native view): local ability/account/ledger
// snapshot + tenant-scoped runtime overview (connections, runs, catalog).
registerConnectorDashboardRoutes(app, { resolveUser });
// Credential lifecycle for the FACET-native connector panel (local-first vault
// or explicit cloud custody). Uses the same resolveUser identity as the board
// so a loopback local owner defaults to local custody. Note: these are shared
// with the platform server; authEnabled makes unresolved requests 401.
registerConnectorRoutes({ app, db, resolveUser, authEnabled: true });

// Versioned object documents live read face (`/api/object-documents`):
// templates + instances + mode document plans are read per request so a new
// template version or upgraded instance is visible without a rebuild. The
// store is FACET_OBJECTS_ROOT > <DATA_ROOT>/objects > bundled ./objects.
registerObjectRoutes(app, {
  dataRoot: DATA_ROOT,
  webDist: WEB_DIST,
  installedPacksFn: () => (db.isDbReady() ? db.listInstalledPacks() : []),
});

// Hosted session endpoints (facet-hosted-runtime 1.x): start / streamed turn /
// stop, executed by the SAME kernel session runtime local `facet chat` uses.
// BYOK provider passes through per session (process memory only, never a DB);
// no provider is a structured refusal, never a silent platform credential.
// The handle's stopAll() runs on SIGTERM so no runtime child outlives the
// process and every in-memory provider dies with its session record.
const sessionRoutes = registerSessionRoutes(app, { resolveUser, dataRoot: DATA_ROOT });

// Multi-harness ACP conversation surface (2026-12-24): #/chat runs on ACP with
// a selectable harness (doubao / claude-code / codex / opencode …), streaming
// markdown, thinking and tool trails, and cwd-scoped persisted sessions.
acpChatRoutes = registerAcpChatRoutes(app, { resolveUser, dataRoot: DATA_ROOT, rbac: acpChatRbac, rbacStore, agentMonitoring });

// Browser capability domain (openspec: facet-browser-capability-domain). The
// broker is armed only when a Steel (or CDP) endpoint is configured; unset env
// leaves `/api/browser/*` unmounted, so the facet boots and degrades honestly.
const browserProviders = {};
if (process.env.STEEL_BASE_URL) {
  browserProviders.steel = createSteelProvider({
    baseUrl: process.env.STEEL_BASE_URL,
    apiKey: process.env.STEEL_API_KEY ?? null,
  });
}
if (process.env.BROWSER_CDP_ENDPOINT) {
  browserProviders["cdp-cloud"] = createCdpCloudProvider({ cdpEndpoint: process.env.BROWSER_CDP_ENDPOINT });
}
// playwright 是内置运行时 provider（ability-cloud-split 1.4）：总是接线，运行时
// （@playwright/mcp 的 playwright-core + chromium）缺失时由 provider 自己如实报
// unavailable（拆薄后的 platform 镜像不再烘浏览器运行时，它随 tool-browser 镜像走）。
browserProviders.playwright = createPlaywrightProvider();
if (Object.keys(browserProviders).length > 0) {
  // Login-state store. Backends: memory (v1/local default) or a persistent
  // SQLite file when CONTEXT_STORE_FILE is set (survives restarts, replica-shared
  // on a mounted volume — the online path, design D3.1). When
  // CONTEXT_ENCRYPTION_KEY is set (the online secret), values are encrypted at
  // rest. A pg backend drops in the same way (createContextStore({ backend })).
  const storeFile = (process.env.CONTEXT_STORE_FILE || "").trim();
  const storeBackend = storeFile ? createSqliteContextBackend({ file: storeFile }) : null;
  const browserContextStore = createContextStore({
    backend: storeBackend,
    crypto: createEnvelopeCrypto(process.env.CONTEXT_ENCRYPTION_KEY ?? null),
  });
  const browserBroker = createBrowserBroker({
    providers: browserProviders,
    contextStore: browserContextStore,
    order: ["steel", "cdp-cloud", "playwright"],
  });
  registerBrowserRoutes(app, { resolveUser, broker: browserBroker, rejectUnauthenticated });
}

// In-service plaza export (unify-supply-spine-lineage D2): one run shortly
// after boot, a bounded periodic run, and a debounced publish trigger. The
// exporter is the same scripts/plaza-export.mjs the retired cron used; this
// only schedules it and swaps the generated family atomically.
const SITE_ROOT = (process.env.FACET_SITE_ROOT || "").trim();
const plazaExport = startExportSchedule({
  siteRoot: SITE_ROOT,
  base: (process.env.FACET_SELF_BASE_URL || `http://127.0.0.1:${PORT}`).replace(/\/+$/, ""),
  siteBase: process.env.PLAZA_SITE_BASE || "https://facet.finddatatech.cloud",
  exportScript: path.resolve(process.cwd(), "scripts", "plaza-export.mjs"),
  // 门厅静态物随镜像走（D2 的另一半）：机器面由导出产出，首页是代码。
  frontHallSource: path.resolve(process.cwd(), "site-plaza"),
  intervalSecs: Number(process.env.PLAZA_EXPORT_INTERVAL_SECS || 86400),
});

// 发布出口的另一半：跨进程写入（脚本 / kubectl exec / 外部流水线）不经过任何
// 调用方钩子，写完必须显式敲门。端点默认关闭（没配 FACET_INTERNAL_TOKEN 就 403），
// 打开后是一次 immediate（不去抖）的导出，结果去导出状态读面看。
registerMarketExportRefreshRoute(app, { trigger: (opts) => plazaExport.trigger(opts) });

// Work Narrative auto projection: one run shortly after boot, then every
// FACET_NARRATIVE_PROJECTION_INTERVAL_MS (default 30s). Runs inside the broker
// so the narrative board stays fresh without a manual sync; failures and retry
// state are persisted in PG and shown by GET /api/work-narratives/projection.
const narrativeProjection = startNarrativeProjectionSchedule({ env: process.env });

// Supply-domain Studio (add-supply-studio-migration W2 1.x): the creation
// surface moves here from the 壹座 face — document store (studio-docs.db,
// blueprint schema byte-compatible for the migration), lifecycle/validation/
// cast routes reused verbatim, in-process publish through the pack registry's
// gate sequence, deferred trial channel (run-domain pending, task 5.3).
// Mounted always; the web face routes in facet/web (task 1.6, single release
// with the 壹座-side teardown). Registered AFTER the export schedule so a
// cast's publish feeds the same debounced export trigger as POST /api/packs.
registerStudioRoutes(app, {
  resolveUser,
  registry,
  dataRoot: DATA_ROOT,
  onPublished: () => plazaExport.trigger(),
});

registerPackRoutes(app, {
  registry,
  resolveUser,
  rejectUnauthenticated,
  creatorGroups,
  adminGroups,
  anonymousRead: true,
  vendors: registry.vendors,
  market: registry.market,
  // Publish → machine surfaces (D2): a publish makes the plaza's inventory
  // stale, so it triggers a debounced export rather than waiting for the
  // periodic run.
  onPublished: () => plazaExport.trigger(),
  // Official showcase (add-official-pack-showcase): the facet market is
  // anonymous-first, so the badge rides its rows too — same roster env as the
  // gateway mount, one deployment one truth.
  officialAuthors: (process.env.OFFICIAL_AUTHOR_EMAILS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
});

// Vendor supply-open (add-vendor-supply-open): identity + 供方上牌闸 — both
// marketplace-plane, mounted BEFORE the SPA fallback so /api/vendors is real.
registerVendorRoutes(app, { vendors: registry.vendors, resolveUser, rejectUnauthenticated, adminGroups });
registerOnboardingRoutes(app, {
  vendors: registry.vendors,
  onboarding: registry.onboarding,
  resolveUser,
  rejectUnauthenticated,
  adminGroups,
});

// Market revenue share (add-market-revenue-share): 成交/结算/收益读面 —
// 同 packs.db 生命周期单元, sub2api 客户端内置默认（SUB2API_* env）。
registerMarketRoutes(app, {
  registry,
  vendors: registry.vendors,
  market: registry.market,
  resolveUser,
  rejectUnauthenticated,
  adminGroups,
});

// Team console share page (add-pack-console): the read-only proxy lives in its
// own module so its posture (no identity forwarded, status passed through,
// unreachable ⇒ 503 never an empty console) is unit-testable.
registerTeamConsoleProxy(app, { baseUrl: process.env.PLATFORM_INTERNAL_URL });

// Pack usage aggregate (add-facet-content-management): read-only proxy to the
// platform gateway's ops aggregate over an in-cluster service credential —
// the curation board reads supply-side numbers (weekly actives, turns) next
// to the packs they belong to. Admin-session-gated here, bearer-gated there.
// An unconfigured or unreachable source degrades honestly (503); curation
// itself never depends on it, and this surface never writes.
app.get("/api/ops/pack-usage", async (req, res) => {
  const user = resolveUser(req);
  if (!user || !adminGroups.some((g) => (user.groups ?? []).includes(g))) {
    return res.status(401).json({ error: "admin session required" });
  }
  const base = (process.env.PLATFORM_INTERNAL_URL || "").replace(/\/+$/, "");
  const token = process.env.PACK_USAGE_TOKEN?.trim() || "";
  if (!base || !token) return res.status(503).json({ error: "usage source not configured" });
  const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 365);
  try {
    const r = await fetch(`${base}/api/ops/pack-usage?days=${days}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    res.status(r.status).type("json").send(await r.text());
  } catch (err) {
    res.status(503).json({ error: `usage source unreachable (${err?.message || err})` });
  }
});

// Claude plugin-marketplace face (add-ecosystem-bridge 2.5): the same public
// read face, shaped as a native Claude Code marketplace.
registerMarketplaceJson(app, {
  registry,
  resolveUser,
  // Official roster — the same env/owner as the gateway mount above. Passed
  // explicitly because registry.list() summaries do not carry `official`
  // (the route layer injects it), and this face renders the adopted mark.
  officialAuthors: (process.env.OFFICIAL_AUTHOR_EMAILS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
});

// MCP catalog cards (S2, design D6): read-only aggregation from the registry
// via registry-bridge — same env (REGISTRY_URL + MARKET_REGISTRY_TOKEN), same
// registry-groups visibility mapping, no registry writes ever.
//
// add-supply-store-unification: the spine store (same packs.db, new tables) is
// the one physical registration store for the skill/MCP species. When
// SUPPLY_STORE_CATALOG=1 the card face reads the spine store instead of the
// bridge snapshot — the cutover switch; default keeps the bridge until the
// migration window flips it. The store routes (projection pull source +
// write gate) mount regardless, so the registry can pull and the facade can
// forward writes before the read face switches.
const supplyStore = createSupplyStore({
  file: path.join(DATA_ROOT, "packs.db"),
  gatewayBase: (process.env.REGISTRY_URL || "").trim(),
});
registerSupplyStoreRoutes(app, {
  store: supplyStore,
  projectionToken: (process.env.SUPPLY_STORE_PROJECTION_TOKEN || "").trim(),
  writeToken: (process.env.SUPPLY_STORE_WRITE_TOKEN || "").trim(),
});
// Repo annotation source rides the spine path too (finddata-supply-
// annotations, the curated 23-entry track with source="finddata-supply-
// annotations"): the bridge merges registry metadata.annotations + the repo
// file per entry, and spine rows only carry the metadata half — the curated
// repo file must be loaded and handed to catalogMcpEntries/catalogSkillEntries
// through the same repoAnnotationFn seams the bridge contract fills. Skills
// pass the `.annotation` unwrap, matching mapSkill's merge shape. Missing or
// corrupt file → empty map → entries render unannotated, never a failure.
loadRepoAnnotations(bundledJson("market-annotations.json"));

// ── MCP 目录的数据源组合（openspec: decouple-local-from-registry，ADR-0007 D5）──
//
// 此前这里只有一条来源：`initFacetMcpCatalog` 的默认 entriesFn 读 registry-bridge 的
// 远程快照。未配置 REGISTRY_URL 时那条是空的——于是「本地不依赖我们的服务器」在目录面
// 上不成立（断网 = 没有可装清单）。现在改成**本地优先**：
//
//   installed（已装 pack 的 mcpServers 声明）> snapshot（market-catalog.json）
//   > registry（可选增强：只有配置了 REGISTRY_URL 才并入，失败降级为前两者）
//
// 未配置时的**零请求**由结构保证：「有没有网络请求」只取决于这里传不传 remoteEntriesFn，
// 而它只在 REGISTRY_URL 非空时才传。探针 `scripts/probe-local-zero-dependency.mjs`
// 就是这条判据的执行体（ac-lzd-1/ac-lzd-2）。
const REGISTRY_BRIDGE_URL = (process.env.REGISTRY_URL || process.env.MARKET_REGISTRY_URL || "").trim();
// 网关目录源（fd-mcp-gateway）：设了 FD_GATEWAY_URL 就把远程层换成它（本地优先：本地 pack/快照照旧在前）。
// 与 REGISTRY_URL 同时设时 registry 仍是老大——切换要显式（不悄悄改别人的配置）。
const GATEWAY_CATALOG_URL = REGISTRY_BRIDGE_URL ? "" : (process.env.FD_GATEWAY_URL || "").trim();
const gatewayCatalogSource = createGatewayCatalogSource({
  gatewayUrl: GATEWAY_CATALOG_URL,
  token: (process.env.FD_GATEWAY_TOKEN || "").trim(),
});
if (gatewayCatalogSource.configured) {
  void gatewayCatalogSource.refresh();
  setInterval(() => void gatewayCatalogSource.refresh(), 30_000).unref?.();
}
const MCP_CONFIG_PATH = path.resolve(process.env.MCP_CONFIG_PATH || "mcp.json");
// 取数环境：核心与 mcp-local 插件读的是**同一份**（插件 import 的就是这份库）。
const localCatalogEnv = {
  // 已装 pack 是「最真实的」那层：它们在跑。DB 没起来时它返回 []，不阻断目录面。
  installedPacksFn: () => (db.isDbReady() ? db.listInstalledPacks() : []),
  // 随包 pack（镜像自带、尚未安装）也在本地：干净机器上「目录面非空」不依赖已装状态。
  bundledPacksDir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "packs"),
  // 快照先到先得：catalog.json 的 mcp 物种（platform-blueprint-catalog 落地后启用），
  // 现行由 market-catalog.json 兜底（30 条，导出闸产物，带 _meta.as_of）。
  snapshotPaths: [bundledJson("catalog.json"), bundledJson("market-catalog.json")],
  // 操作者层：mcp.json 的 mcpServers 是「本地实际怎么连」的唯一真源（同 catalog.js）。
  operatorServersFn: () => readJsonOr(MCP_CONFIG_PATH, {}, { label: "mcp-config" }).mcpServers || {},
  registryUrl: REGISTRY_BRIDGE_URL || GATEWAY_CATALOG_URL,
  // 远程层来源 id：接网关时报 "gateway"（report.sources.gateway），接 registry 时保持 "registry"。
  remoteSourceId: GATEWAY_CATALOG_URL ? "gateway" : undefined,
  remoteEntriesFn: () => {
    if (GATEWAY_CATALOG_URL) {
      // 网关目录源：last-good 快照（ensureFresh 过 ttl 顺手刷新一次，读面不阻塞）。
      const st = gatewayCatalogSource.ensureFresh();
      return { entries: st.entries, error: st.entries.length ? undefined : new Error(st.reason ?? "gateway catalog is empty") };
    }
    // bridge 的 TTL 快照（initFacetMcpCatalog 里已 init，这里只读）。空快照 = unavailable，
    // 不是「成功但没数据」——last-good 纪律要求把这两种情况分开说。
    const entries = getBridgeMarketEntries().mcpServers ?? [];
    return { entries, error: entries.length ? undefined : new Error("registry snapshot is empty") };
  },
};
// 发布给同进程的插件（openspec: local-plugin-set D1）：
//   · mcp-local 的 entry import 的就是这份库，它读到的环境与核心逐项相同——同一份
//     取数，不复制投影、不开第二真源；
//   · FACET_CORE_DIR 只用来让被装进插件仓的 entry 找到这份库（它不在插件仓里猜路径）。
// 插件没装时没人读这两样，核心自己的路径不受影响。
process.env.FACET_CORE_DIR = process.env.FACET_CORE_DIR || path.dirname(fileURLToPath(import.meta.url));
publishLocalCatalogEnvironment(localCatalogEnv);

// 目录源的**门面**：每次取数先问宿主「谁装着 surface `mcp-local-catalog`」。三态
// （active / failed / absent）由库里的 pluginCatalogGate 定义：未装 ⇒ entries 恒为 []
// 且 report 三个源都 absent、理由写明「未装 mcp-local」——空态诚实，不拿快照计数冒充目录。
const mcpCatalogSource = createCatalogGateFacade({
  source: createLocalMcpCatalogSource(localCatalogEnv),
  gate: () => pluginCatalogGate(pluginHost.list()),
});

// 同一份取数函数同时喂给 MCP 目录面与基础层观测面，避免两套口径。
const supplyCatalogOn = process.env.SUPPLY_STORE_CATALOG === "1";
const mcpEntriesFn = () =>
  supplyCatalogOn
    ? supplyStore.catalogMcpEntries({ repoAnnotationFn: getRepoAnnotation })
    : mcpCatalogSource.entries();
const skillsEntriesFn = () =>
  supplyCatalogOn
    ? supplyStore.catalogSkillEntries({
        repoAnnotationFn: (name) => getRepoSkillAnnotation(name)?.annotation,
      })
    : getBridgeMarketEntries().skills ?? [];

await initFacetMcpCatalog(app, {
  resolveUser,
  entriesFn: mcpEntriesFn,
  skillsFn: skillsEntriesFn,
});

// 来源读面（spec「空态诚实」「远程标 unavailable」的可判落点）：目录为空时读者能看见
// **为什么**空（没有 pack、没有快照、远程 skipped/unavailable），而不是一个假空列表。
// 路径不与 `/api/mcp-catalog/:name` 同段，不会被深度视图的 404 吃掉。
app.get("/api/mcp-catalog-sources", (_req, res) => {
  const sources = mcpCatalogSource.report();
  let agentCount = 0;
  try {
    agentCount = getBridgeAgentEntries().length;
  } catch {
    agentCount = 0;
  }
  res.json({
    sources,
    // agent 那条腿在未配置时本来就是零请求（bridge 直接返回空快照）；这里把「为什么空」
    // 也说出来，免得读者把它当成 registry 掉线。
    agents: {
      count: agentCount,
      state: !REGISTRY_BRIDGE_URL ? "skipped" : agentCount > 0 ? "ok" : "unavailable",
      reason: !REGISTRY_BRIDGE_URL ? "REGISTRY_URL not configured" : agentCount > 0 ? null : "registry snapshot is empty",
    },
    registryConfigured: Boolean(REGISTRY_BRIDGE_URL),
    gatewayConfigured: Boolean(GATEWAY_CATALOG_URL),
  });
});

// Facet 基础层观测面（facet-infra-observability）：知库 / 永忆 / RBAC / MCP /
// Skills / Packs 六层共用一份快照，人类页面与 Agent JSON/Markdown 同源；只读观测，
// 写操作仍由各层原有管理面承接。
registerInfraRoutes(app, {
  resolveUser,
  rbacStore,
  mcpEntriesFn,
  skillsEntriesFn,
  mcpSourcesFn: () => mcpCatalogSource.report(),
  acpAgentId: process.env.FACET_ACP_AGENT_ID || "acp-chat",
});

// Unified supply catalog (add-supply-catalog-unification W1): the facade and
// data-anchor species' own source faces, projected with the production
// annotation shape. Absent config degrades to an honest empty face — the two
// TTL sources never block boot and never fabricate rows.
initSupplyCatalog(app, {
  resolveUser,
  // 策展注释轨：此前 facade 物种完全没有注释轨道，zhFallbackAnnotation 把中文
  // 灌进五个语言槽，英文界面下 56 支 agent 全中文。轨在
  // market-annotations.json 的 `facades` 键（按 slug 索引，大小写不敏感）——
  // 不放进 `entries`：那张表的键是 MCP registry 名，有 key-shape 闸守着。
  facadeAnnotationFn: (slug) => getFacadeAnnotation(slug),
  registry: {
    ...registry,
    // Registry AgentCards ride the bridge's agents leg (unify-supply-spine-
    // lineage 5.2). Mapped to the card shape the projector reads: bridge gives
    // {id, name, url, type, mode, deploymentState?}; the catalog wants
    // {slug, name, description, tags}.
    agentEntries: () => {
      try {
        return getBridgeAgentEntries().map((a) => ({
          slug: String(a.id ?? "").replace(/^registry-/, ""),
          name: a.name,
          // 硬编码空串会让「上游有描述」变成「目录里没有说明」。取 bridge 映射
          // 出来的那一个（见 registry-bridge.js mapAgent）。
          description: typeof a.description === "string" ? a.description : "",
          tags: Array.isArray(a.tags) ? a.tags : [],
          deploymentState: a.deploymentState ?? null,
        }));
      } catch {
        return [];
      }
    },
  },
});

// MCP Registry projection (add-marketplace-projection-fanout): the same public
// server set, projected to the official server.json format for mcp-publisher.
// Reads the bridge snapshot the catalog init just wired — same source, same
// visibility rule (imported, not restated), read-only.
{
  const registryBridge = await import("../registry-bridge.js");
  registerMcpRegistryJson(app, {
    entriesFn: () => registryBridge.getMarketEntries().mcpServers ?? [],
  });
}

// Machine surfaces and the front hall belong to this host (unify-supply-spine-
// lineage D2/D3, 2026-11-21). FACET_SITE_ROOT (defined above, next to the
// export schedule) is where the front hall's static assets and the generated
// machine surfaces live; unset means the deployment has not wired them yet,
// and the guard answers 503 rather than letting the SPA catch-all return a
// soft 200 carrying index.html — a soft success is indistinguishable from a
// real machine face to a crawler.

// Domain solution catalog: one runtime-mounted file (DOMAINS_CATALOG_FILE)
// serves both platform and FACET; bundled FACET dist file is the fallback.
// Mounted before SITE_ROOT / WEB_DIST static so the runtime file always wins
// and edits land without an image rebuild or pod restart.
app.get("/domains.json", (_req, res) => {
  sendDomainsCatalog(res, { fallbackFile: path.join(WEB_DIST, "domains.json") });
});

// The guard is mounted before the static handlers and the catch-all so nothing
// below can mask a machine path. When SITE_ROOT is set, it serves the four
// machine surfaces itself; the front hall's human pages fall through to the
// static handler below.
app.use(machineSurfaceGuard({ siteRoot: SITE_ROOT }));
if (SITE_ROOT) {
  // 站点根只供**非根路径**的资产：生成物（generated/、materials/）与门厅的
  // 样式/语种文件。**根路径归 SPA**（merge-plaza-into-facet-entry D1）。
  //
  // 2026-11-21 的回归就出在这一行：原来写 `index: "index.html"`，而 seedFrontHall
  // 又把广场页铺成了站点根的 index.html，于是 `GET /` 被它吃掉，千面 SPA 的
  // hash 视图（我的发布 / 运营板 / 创作台）全部不可达——产品失去操作界面。
  //
  // 两道保险都要在：
  //   ① `index: false` —— 本挂载永不把任何文件当作目录索引；
  //   ② seedFrontHall 不铺 index.html 且删残留 —— 让站点根根本没有那个文件。
  // 只做①，残留文件仍可能被某个具体路径命中；只做②，将来谁放进一个
  // index.html 就重演。用文件存在性做路由是隐式的，所以两处都显式关掉。
  app.use(express.static(SITE_ROOT, { index: false }));
}

// Export owner (unify-supply-spine-lineage D2): the retired host chain asks
// this to decide whether to stand down. It answers what the process is actually
// doing, not what it is configured to do — an unset FACET_SITE_ROOT means the
// process is NOT producing surfaces, and the host chain must keep going.
//
// This is a liveness fact, not a secret: it names no paths, no credentials, and
// no inventory.
app.get("/api/supply-export-owner", (_req, res) => {
  res.json({
    owner: SITE_ROOT ? "facet" : "unconfigured",
    siteRoot: SITE_ROOT ? "configured" : "absent",
    lastRun: plazaExportState.lastResult ?? null,
    intervalSecs: Number(process.env.PLAZA_EXPORT_INTERVAL_SECS || 86400),
  });
});

// ── 插件宿主（openspec: facet-plugin-host，ADR-0007）─────────────────────────
//
// 核心的 14 组路由上面已经全部注册完了。插件路由挂在这之后的**一个**中间件里：
// 路由表在宿主内存中，所以装卸/启停不需要重启进程，也不需要从 express 上摘任何
// 东西（详见 facet/plugin-host.js 头注）。
//
// adr-0007 的实际含义在这几行里：这个文件**不认识任何插件**——没有插件名、没有
// 插件模块引用、没有「线上/本地」分支。差异只在插件清单（registry.json）里，
// 「装了什么、哪些 enabled」就是全部差异。核心不读插件私有存储：插件只拿到宿主
// 注入的 (req,res) 与 harness registry。
//
// 读面只有两个，都在 /api/ 下（核心命名空间，插件永远不能占）：列表与事件史。
// 写面不存在——CLI 写同一份注册表，本进程按 mtime 在下一次请求时同步。
const pluginRoot = (process.env.FACET_PLUGIN_ROOT || "").trim() || path.join(DATA_ROOT, "plugins");
// 执行适配器只经 facet-kernel 的 harness registry 见面：核心持接口，形态归插件
// （本地 spawn / 集群调度都是 provides.exec 的一个值，不是一个 if）。
const pluginHarness = createHarnessRegistry({});
const pluginHost = createPluginHost({
  root: pluginRoot,
  harness: pluginHarness,
  operator: process.env.FACET_OPERATOR || null,
  resolveUser,
});
app.get("/api/plugins", (_req, res) => {
  // 不报 `root`：这是未鉴权的公开面（同 `/api/mcp-catalog-sources` 刻意不报路径）。
  // 绝对插件仓路径等于把部署目录布局交给匿名调用方（review should-fix #5）。
  res.json({ plugins: pluginHost.list(), core: pluginHost.coreVersion });
});
app.get("/api/plugins/events", (_req, res) => {
  res.json({ events: pluginHost.events() });
});
// 启起来（失败只记 warn，坏插件不让核心起不来——见 2.1「卸载后核心健康」）。
// The try/catch is the comment made real: a plugin whose activation hangs on an
// unavailable runtime must not keep `/api/tide/*` from serving (measured
// 2026-12-11: a broken local dsh profile made pluginHost.open() never resolve,
// and the build smoke's first boot hung on it until timeout).
try {
  await pluginHost.open();
} catch (err) {
  console.warn(`[facet-plugins] open failed, core continues without plugins: ${err?.message ?? err}`);
}
// 目录源的三态必须被看见（openspec: local-plugin-set；spec「卸即目录面诚实为空」）：
// 未装 mcp-local 不是错误，但静默的空目录会被当成 bug 查半天。装载失败与「未装」
// 分开说——前者要日志里带宿主的错误原文。这一行在 listen 之前，启动输出即可判读。
{
  const startupGate = pluginCatalogGate(pluginHost.list());
  console.log(
    startupGate.state === "active"
      ? `[facet] local mcp catalog served by plugin '${startupGate.pluginId}'`
      : `[facet] ${startupGate.reason}`,
  );
}
// 挂在 SPA 静态之前：归属某个已装插件的路径必须是 404 或插件的面，不能掉进
// index.html 拿一个软 200。
app.use(pluginHost.middleware());

// Static thin SPA + fallback (non-API, non-auth GETs land in the app shell).
// `/dashboards` is the product-level bookmark for the unified dashboard hub;
// hash routes inside the SPA stay the canonical view target.
app.get(["/dashboards", "/dashboards/"], (_req, res) => {
  res.redirect(302, "/#/dashboards");
});

// `/tide` is the product-level bookmark for the local Tide board. The SPA is
// hash-addressed, so send path visitors to the board view instead of falling
// through to the default landing page (which looked like "there is no Tide").
app.get(["/tide", "/tide/"], (req, res) => {
  const q = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "";
  res.redirect(302, `/#/tide${q}`);
});

// 持续工作叙事看板：独立静态页（无需经过 SPA 路由），与 /api/work-narratives 同源。
app.get(["/work-narratives", "/work-narratives/", "/work-narratives.html"], (_req, res) => {
  const distFile = path.join(WEB_DIST, "work-narratives.html");
  res.sendFile(distFile, (err) => {
    if (err && !res.headersSent) {
      res.sendFile(path.join(path.dirname(fileURLToPath(import.meta.url)), "web", "public", "work-narratives.html"));
    }
  });
});
// Tide 快速冲刺看板：独立静态页，与 /api/tide/sprint 同源。
app.get(["/sprint", "/sprint/", "/sprint.html"], (_req, res) => {
  const distFile = path.join(WEB_DIST, "sprint.html");
  res.sendFile(distFile, (err) => {
    if (err && !res.headersSent) {
      res.sendFile(path.join(path.dirname(fileURLToPath(import.meta.url)), "web", "public", "sprint.html"));
    }
  });
});
// 本地 runtime 看板：独立静态页，与 /api/runtime/status 同源。
app.get(["/runtime", "/runtime/", "/runtime.html"], (_req, res) => {
  const distFile = path.join(WEB_DIST, "runtime.html");
  res.sendFile(distFile, (err) => {
    if (err && !res.headersSent) {
      res.sendFile(path.join(path.dirname(fileURLToPath(import.meta.url)), "web", "public", "runtime.html"));
    }
  });
});
// 产出物看板（人侧协作面）：独立静态页，与 /api/artifacts 同源。
app.get(["/artifacts", "/artifacts/", "/artifacts.html"], (_req, res) => {
  const distFile = path.join(WEB_DIST, "artifacts.html");
  res.sendFile(distFile, (err) => {
    if (err && !res.headersSent) {
      res.sendFile(path.join(path.dirname(fileURLToPath(import.meta.url)), "web", "public", "artifacts.html"));
    }
  });
});
// pack.distribute 发布台账管理面（人侧协作面）：独立静态页，与 /api/pack-distribute/releases 同源。
app.get(["/pack-distributions", "/pack-distributions/", "/pack-distributions.html"], (_req, res) => {
  const distFile = path.join(WEB_DIST, "pack-distributions.html");
  res.sendFile(distFile, (err) => {
    if (err && !res.headersSent) {
      res.sendFile(path.join(path.dirname(fileURLToPath(import.meta.url)), "web", "public", "pack-distributions.html"));
    }
  });
});
// 连接器中枢：FACET Connector Ability 的自有看板，与 /api/connector/dashboard、
// /api/connector/tenant-overview 同源（只读投影，不代理上游控制台）。
app.get(["/connector", "/connector/", "/connector.html"], (_req, res) => {
  const distFile = path.join(WEB_DIST, "connector.html");
  res.sendFile(distFile, (err) => {
    if (err && !res.headersSent) {
      res.sendFile(path.join(path.dirname(fileURLToPath(import.meta.url)), "web", "public", "connector.html"));
    }
  });
});
app.use(express.static(WEB_DIST, { index: "index.html" }));
app.get(/^\/(?!api\/|auth\/).*/, (_req, res) => res.sendFile(path.join(WEB_DIST, "index.html")));

await pairing.bindings.load();

function onListening() {
  // The ACTUAL bound port, not the configured one: PORT=0 means "any" and the
  // old log printed `:0` while the server listened elsewhere — a build smoke
  // parsing this line (and anyone running a second instance) read a lie.
  const addr = server.address();
  boundPort = addr && typeof addr === "object" ? addr.port : PORT;
  console.log(`[facet] listening on http://${HOST ?? "0.0.0.0"}:${boundPort} (public base ${PUBLIC_BASE})`);
  console.log(
    `[facet] registry at ${path.join(DATA_ROOT, "packs.db")}; login ${logtoAuth ? "enabled" : "DISABLED"}; ` +
      `proxy channel ${process.env.FACET_INTERNAL_TOKEN ? "armed" : "closed"}; pairing ${pairing.appAuth.configured ? "armed" : "closed"}; ` +
      `site root ${SITE_ROOT || "UNSET (machine surfaces 503)"}`,
  );
  console.log(
    `[facet] local board ${localPosture.localMode ? `ENABLED (owner ${localIdentity().email}, /api/fleets/*/wave/dispatch armed)` : `disabled (${localPosture.reason})`}`,
  );
}
// HOST is explicit when set (facet board pins 127.0.0.1); otherwise the historical
// every-interface bind stays, and the identity fallback stays OFF with it.
// hostNetwork 单副本（strategy: Recreate）：旧进程只要还占着 PORT 几十秒，直接崩就会
// 被 kubelet 反复重启，把端口交接放大成几分钟 502。这里改成「等端口」，超时才退出。
const server = createServer(app);
listenWithRetry(server, {
  port: PORT,
  host: HOST,
  retryMs: Number(process.env.FACET_BIND_RETRY_MS || 90000),
  intervalMs: Number(process.env.FACET_BIND_RETRY_INTERVAL_MS || 2000),
  onListening,
  onFatal: (err) => {
    // 一句 EADDRINUSE 不带上下文，值班的人只能猜（2027-01-02 本机实证）。
    // 先问一句"占着我这个端口的是不是另一个 FACET"，再退出。
    void explainBindFailure(err, { port: PORT, host: HOST })
      .then((line) => console.error(line))
      .catch(() => console.error(`[facet] bind ${HOST ?? "0.0.0.0"}:${PORT} 失败：${err?.message}`))
      .finally(() => process.exit(1));
  },
});
// 跨机对外入口的节点代理隧道（/agent 的 WS upgrade）。要先于 chat relay 注册：
// 它接管 /agent 并在 socket 上打标记，chat relay 见标记后不再销毁非 "/" 的 upgrade。
exposeCapability.attachUpgrade(server);
// Same relay for the chat socket: root WS upgrade → platform gateway as the
// authenticated facet user (session-eligible app bearer minted per request).
attachChatGatewayWs(server, {
  resolveUser,
  upstream: process.env.PLATFORM_INTERNAL_URL,
  tokenSecret: process.env.MP_TOKEN_SECRET,
});

// Signal shutdown (facet-local-board 2.4: "Ctrl-C 后端口释放"). The old handler
// stopped the scheduler and the hosted sessions but never closed the socket，
// so the process outlived its own SIGTERM and `facet board`'s Ctrl-C left the
// port held — the next `facet board` then failed on EADDRINUSE. Close the
// server, drop idle keep-alive sockets, and exit; the timer is the backstop
// for a connection that refuses to die.
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[facet] ${signal}: stopping`);
  plazaExport.stop();
  narrativeProjection.stop();
  try {
    await benchKernel.stop();
  } catch {
    /* kernel shutdown must not block the exit either */
  }
  try {
    await pluginHost.close();
  } catch {
    /* 插件摘面失败不阻止进程退出：它们本来就没有能被写坏的盘上状态 */
  }
  try {
    await sessionRoutes?.stopAll?.();
  } catch {
    /* best-effort: an unstopable session must not block the exit */
  }
  try {
    await acpChatRoutes?.stopAll?.();
  } catch {
    /* best-effort: ACP children must not outlive the facet process */
  }
  try {
    server.closeAllConnections?.();
  } catch {
    /* older runtimes simply wait for close() */
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3_000).unref?.();
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
