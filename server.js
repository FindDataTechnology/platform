import 'dotenv/config';
import express from "express";
import { WebSocketServer } from "ws";
import http from "http";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import multer from "multer";
import compression from "compression";
import * as chatHistory from "./chat-history.js";
import * as documents from "./documents.js";
import * as resources from "./resources.js";
import * as db from "./db.js";
import * as trace from "./server/trace.js";
import { resolvePersistedEffort } from "./server/effort-gate.js";
import { maybeFailDshInitOnce } from "./server/init-fault-injection.js";
import { startUsagePruneTimer } from "./server/usage-telemetry.js";
import { startChatRetentionTimer } from "./server/chat-retention.js";
import { startCustodyBackupTimer } from "./server/custody-backup.js";
import { matchPackListing } from "./server/pack-manifest-source.js";
import { refreshBuiltinPacks } from "./server/builtin-pack-bootstrap.js";
import { ensureBuiltinFleetPacks } from "./server/builtin-fleet-pack-bootstrap.js";
import { installPack as installPackFromImage } from "./pack-store.js";
import * as bots from "./server/bots.js";
import { attachCronRunner } from "./server/cron-runner.js";
import * as migrate from "./migrate.js";
import * as cron from "./cron.js";
import * as extensionStore from "./extension-store.js";
import * as catalog from "./catalog.js";
import { initRegistryBridge, stopRegistryBridge, getMarketEntries, refreshRegistry } from "./registry-bridge.js";
import { resolveBundleSafe } from "./bundle-manifest.js";
import { createAppContext } from "./server/context.js";
import { registerAuth, normalizeAuthPath, FLEET_BRIDGE_PATHS, RUNNER_FLEET_EMAIL, internalBridgeEmail } from "./server/auth.js";
import { createLogtoAuth, healthIdentity } from "./server/logto-auth.js";
import { resolveSessionSecret } from "./server/session.js";
import { createMpAuth } from "./gateway/mp-auth.js";
import { createAppAuth } from "./gateway/app-auth.js";
import { createMpBindings } from "./gateway/mp-bindings.js";
import { PLATFORM_DATA_DIR, storeDir } from "./paths.js";
import { cellMemoryConfig, memberTokenFor, personTokenFor } from "@finddatatechnology/yongyi-client";
import { describeFleetMemoryCoordinate, memberMountFrom } from "./lib/fleet-memory-coordinate.js";
import { configureWaveLedgerDb, linkClaimSession } from "./lib/wave-ledger.js";
import { createClaimSessionObserver, flotillaIdentityBootNotice, createFlotilla, openFlotillaStore, createLeaseEventListener } from "./agent-runner/flotilla/index.mjs";
import { resolveReadPolicy, applyReadPolicy } from "./lib/pack-memory.js";
import { resolveMemberMemoryMechanism } from "./lib/team-memory.js";
import { registerDocumentRoutes } from "./server/routes/documents.js";
import { registerKnowledgeRoutes, isKnowledgeInprocEnabled, knowledgeMountLogLine } from "./server/routes/knowledge.js";
import { registerOfficeDocRoutes } from "./server/routes/office-docs.js";
import { registerLegalTextRoutes } from "./server/routes/legal-text.js";
import { registerMiscRoutes, registerStaticAndFallback } from "./server/routes/misc.js";
import { registerFacetProxy, registerFacetHostedSurfaces } from "./gateway/facet-proxy.js";
import { registerLlmRoutes } from "./server/routes/llm.js";
import { registerExtensionRoutes } from "./server/routes/extensions.js";
import { registerChatHistoryRoutes } from "./server/routes/chat-history.js";
import { registerChatMentionRoutes } from "./server/routes/chat-mentions.js";
import { registerCustodyRoutes } from "./server/routes/custody.js";
import { registerMarketingEventRoutes } from "./server/routes/marketing-events.js";
import { registerMarketingCampaignReviewRoutes } from "./server/routes/marketing-campaign-review.js";
import { registerMarketingInquiryRoutes } from "./server/routes/marketing-inquiries.js";
import { registerMarketingDataCoverageRoutes } from "./server/routes/marketing-data-coverage.js";
import { registerMarketConceptReadRoutes } from "./server/routes/market-concept-read.js";
import { registerMarketVerticalDirectoryRoutes } from "./server/routes/market-vertical-directories.js";
import { registerDomainOpsRoutes } from "./server/routes/domain-ops.js";
import { registerTraceRoutes } from "./server/routes/trace.js";
import { registerUserBindingRoutes } from "./server/routes/user-bindings.js";
import { registerChannelRoutes } from "./server/routes/channels.js";
import { registerCronRoutes } from "./server/routes/cron.js";
import { registerTaskRoutes } from "./server/routes/tasks.js";
import { registerWanxingFleetRoutes } from "./server/routes/wanxing-fleet.js";
import { convergeLocalCluster, createLocalAgentFeed, LOCAL_FEED_BASE } from "./server/local-agent-feed.js";
import { registerDelegationRoutes } from "./server/routes/delegation.js";
import { registerFleetArchitectRoutes } from "./server/fleet-architect.js";
import { registerStewardRoutes } from "./server/routes/steward.js";
import { registerHostedWorkspaceRoutes } from "./server/routes/hosted-workspace.js";
import { registerWorkspaceInviteRoutes } from "./server/routes/workspace-invites.js";
import { createWorkspaceInviteStore } from "./server/workspace-invite-store.js";
import { attachDelegationAggregator } from "./server/delegation-aggregator.js";
import { attachWorkerPool } from "./server/worker-slots.js";
import { createRunWorkbenchHost } from "./server/run-workbench-host.js";
import { attachMcBridge } from "./server/mc-bridge.js";
import { registerMpRoutes } from "./server/routes/mp.js";
import { registerAppRoutes } from "./server/routes/app.js";
import { registerRecruitmentRoutes } from "./server/routes/recruitment.js";
import { createCellReportDoor, createDesiredFleetDoor } from "./gateway/cell-report.js";
import { createFleetMachinesStore } from "./gateway/fleet-machines-store.js";
import { registerFleetMachineRoutes } from "./gateway/fleet-machines-routes.js";
import { startDesiredMergeLoop, readDesiredBeacon } from "./server/fleet-desired-merge.js";
import { registerRegistryRoutes } from "./server/routes/registry.js";
import { registerConnectorRoutes } from "./server/routes/connector.js";
import { registerConnectorBindingRoutes } from "./server/routes/connector-bindings.js";
import { registerFacetMarketRoutes } from "./server/routes/facet-market.js";
import { registerLineCredentialRoutes } from "./server/routes/line-credentials.js";
import { registerPaperTradingRoutes } from "./server/routes/paper-trading.js";
import { registerSecuritiesReplayRoutes } from "./server/routes/securities-replay.js";
import { registerSecuritiesFillReceiptRoutes } from "./server/routes/securities-fill-receipts.js";
import { registerSecuritiesLimitOrderRoutes } from "./server/routes/securities-limit-orders.js";
import { registerSecuritiesOrderHistoryRoutes } from "./server/routes/securities-order-history.js";
import { registerProductBlueprintRoutes } from "./server/routes/product-blueprints.js";
import { registerSecuritiesQuantRoutes } from "./server/routes/securities-quant.js";
import { registerInvestmentAlertBacktestRoutes } from "./server/routes/investment-alert-backtest.js";
import { registerInvestmentAlertDeliveryLogRoutes } from "./server/routes/investment-alert-delivery-log.js";
import { registerInvestmentAlertSubscribeRoutes } from "./server/routes/investment-alert-subscribe.js";
import { registerInvestmentCaliberDiffRoutes } from "./server/routes/investment-caliber-diff.js";
import { registerInvestmentDashboardCaliberRoutes } from "./server/routes/investment-dashboard-caliber.js";
import { registerInvestmentSeriesRegistryRoutes } from "./server/routes/investment-series-registry.js";
import { registerInvestmentReadonlyGuardRoutes } from "./server/routes/investment-readonly-guard.js";
import { registerVideoCreationAssetRoutes } from "./server/routes/video-creation-assets.js";
import { registerVideoCreationPipelineRoutes } from "./server/routes/video-creation-pipeline.js";
import { registerCiyuanAccountRoutes } from "./server/routes/ciyuan-account.js";
import { registerVoiceRoutes } from "./server/routes/voice.js";
import { registerZhiyuRoutes } from "./gateway/zhiyu/index.js";
import { createVoiceRoute } from "./gateway/zhiyu/voice-route.js";
import { zhiyuPgUrl } from "./lib/zhiyu-pg-store.js";
import { registerPackUsageRoutes } from "./server/routes/pack-usage.js";
import { registerEnvironmentRoutes } from "./server/routes/environments.js";
import { registerFileRoutes } from "./server/routes/files.js";
import { registerResourceRoutes } from "./server/routes/resources.js";
import { registerMemoryRoutes } from "./server/routes/memory.js";
import { registerBotRoutes, WEBHOOK_PREFIX } from "./server/routes/bots.js";
import { registerBotRelayRoutes, RELAY_PREFIX } from "./server/routes/bot-relay.js";
import { registerBotEventRoutes, EVENTS_PREFIX } from "./server/routes/bot-events.js";
import { createClusterRoutes, startAutoTerminationJob } from "./server/routes/clusters.js";
import { createCapabilityDomainTeamRoutes } from "./server/routes/capability-domain-teams.js";
import { createFleetRoutes, resolveFleetTarget } from "./server/routes/fleets.js";
import { createObjectRoutes } from "./server/routes/objects.js";
import { createRoleGuidanceRoutes } from "./server/routes/role-guidance.js";
import { membershipActive } from "./lib/membership.js";
import {
  registerInputRequestRoutes,
  startInputRequestExpiryJob,
} from "./server/routes/input-requests.js";
import { mountInputRequestMcp } from "./server/input-request-http.js";
import { registerTeamCardRoutes } from "./server/routes/team-cards.js";
import { registerCredentialDegradationRoutes } from "./server/routes/credential-degradation.js";
import { registerFleetCredentialPackRoutes } from "./server/routes/fleet-credential-pack.js";
import { createKfRoutes } from "./server/archive/kf/routes.js";
import { maybeStartKfSyncJob } from "./server/archive/kf/scheduler.js";
import { getKfDatabase } from "./server/archive/kf/db.js";
import {
  isTransientRuntimeInitError,
  resolveBootRetryPolicy,
  scheduleRuntimeBootRetries,
} from "./server/runtime-boot.js";
import { registerPackAuthorRoutes } from "./server/pack-author.js";
import { createSkillEvolutionRoutes } from "./server/skill-evolution-routes.js";
import { createTuningVerdictRoutes } from "./server/tuning-verdict-routes.js";
import { createPersonaEvolutionRoutes } from "./server/persona-evolution-routes.js";
import { createSurfaceRoutes } from "./server/surface-routes.js";
import { createShareRoutes } from "./server/share-routes.js";
import { registerOwnerInboxRoutes } from "./server/routes/owner-inbox.js";
import { registerNotificationRoutes } from "./server/routes/notifications.js";
import { registerAgentMessageRoutes } from "./server/routes/agent-messages.js";
import { registerNotifyBridgeRoutes } from "./server/routes/notify-bridge.js";
import { createBroadcastPuller } from "./lib/broadcast-pull.js";
import { cellSourceFor } from "./lib/turn-claim.js";
import { sendMail, smtpConfigFromEnv } from "./lib/mailer.js";
import { getFleetDatabase, isPersonaBackedTargetKind } from "./server/routes/fleets-db.js";
import { reconcileAllFleets, deriveMemberStatus } from "./server/fleet-reconcile.js";
import { buildFleetContext } from "./server/fleet-context.js";
import { fleetIdentityFor, fleetModelFor } from "./server/fleet-reports.js";
import { renderChatFleetContext } from "./server/fleet-chat-context.js";
import { recordTurnEvent } from "./server/fleet-events.js";
import { setEffortDeclarations } from "./server/fleet-model.js";
import { createFleetTurnLedger } from "./server/fleet-runs.js";
import { createTurnClaimStore } from "./lib/turn-claim-store.js";
import { writebackTurnVerdict } from "./lib/bench-turn-writeback.js";
import { contractEpochMs } from "./lib/turn-claim.js";
import { fleetMemoryFor, createFleetMemoryCapture, createHealthFlipTracker } from "@finddatatechnology/yongyi-client";
import { igniteFleetEdges } from "./server/fleet-handoffs.js";
import { triggerFleetEventWake } from "./server/fleet-event-wake.js";
import { readSignalPolicy, revalidateMandate, recordDisposition } from "./server/fleet-turn-mandate.js";
import * as engine from "./task-engine.js";
import { renderDecisionSegment } from "./server/fleet-decisions.js";
import { attachFleetOnFinished } from "./server/fleet-onfinished.js";
import { runDueDeputyDigests } from "./server/fleet-delegation-digest.js";
import { runDueDigests } from "./server/fleet-digest.js";
import { memoryRefClientFor } from "./server/memory-refs.js";
import { rosterPresetId, auditorFacesByPreset, targetPaths, catalogPresetDefinitions } from "./dsh-profile.js";
import { fingerprintForCell } from "./lib/cell-fingerprint.js";
import { registerRevisionRoutes, resolveRevisionOwner } from "./server/routes/revisions.js";
import { auditorMcpFace } from "./lib/auditor-tool-face.js";
import { formatWakeLine } from "./lib/wake-metrics.js";
import * as lineTokenRenewal from "./server/line-token-renewal.js";
import * as lineCredentialsLib from "./line-credentials.js";
import { createCredentialDelivery, createMcpRosterVerifier, createStalePatchReloader, mcpPatchDeliveryDecision, sharedChildBusy } from "./server/dsh-mcp-delivery.js";
import { buildLaneLookup } from "./server/llm-lane.js";
import * as turnPricing from "./server/turn-pricing.js";
import { createMonitoringRoutes } from "./server/routes/monitoring.js";
import { createAdminRoutes } from "./server/routes/admin.js";
import { registerExternalServiceRoutes } from "./server/routes/external-services.js";
import { registerPackRoutes as registerCellPackRoutes } from "./server/routes/packs.js";
import { registerBindingMintRoutes } from "./server/routes/binding-mint.js";
import { registerGatewayTurnRoutes } from "./server/routes/gateway-turn.js";
import { createTrialExecRoutes } from "./server/routes/trial-exec.js";
import { createFleetBridgeRoutes } from "./server/routes/fleet-bridge.js";
import { registerOverlayRoutes } from "./server/routes/overlay.js";
import { registerAgentRosterRoutes } from "./server/routes/agent-roster.js";
import { registerCustomPresetRoutes } from "./server/routes/custom-presets.js";
import { registerPluginSupplyRoutes } from "./server/routes/plugin-supply.js";
import { createPackRegistry, registerPackRoutes as registerMarketPackRoutes } from "./packages/facet-market/src/packs.js";
import { attachDshEvents } from "./server/dsh-events.js";
import { attachRuntimeBindings } from "./server/runtime-bindings.js";
import { attachAgentSession, resolveBootWorkspace } from "./server/agent-session.js";
import { attachTurnDispatch } from "./server/turn-dispatch.js";
import { attachWebSocket } from "./server/ws.js";
import { matrixGate } from "./lib/dsh-matrix-verify.js";
import { registerActionsRoutes } from "./server/routes/actions.js";
import { startActionExpiryJob } from "./lib/action-expiry.js";
import { recordRejection, prune, summarizeRejections } from "./lib/report-rejection-log.js";
import { pickMemberIdentity, describeCandidates } from "./lib/member-identity.js";
import { registerBoardRoutes } from "./server/routes/boards.js";
import { registerFlowRoutes } from "./server/routes/flows.js";
import { startTaskCostStamper } from "./server/task-cost-stamper.js";
// ERP 纵向 REST 服务面同源代理（add-erp-supply-chain-gateway-proxy）：
// 客户端 X-ERP-* 一律剥离、服务端按会话注入、无会话 401（fail-closed）。
import { ERP_PROXY_PREFIX, SHOP_PROXY_PREFIX, registerErpProxyRoutes } from "./server/routes/erp-proxy.js";
import { registerTradeGrantRoute } from "./server/routes/trade-grant.js";

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || "localhost";
const MCP_CONFIG_PATH = path.resolve(process.env.MCP_CONFIG_PATH || "mcp.json");

// ── Optional forward-auth (AUTH_MODE=forward_auth) ───────────────────────────
// Identity = proxy-injected X-Forwarded-Email / X-Forwarded-Groups headers
// (Caddy forward_auth → oauth2-proxy → Logto). TRUST BOUNDARY: enabling this
// asserts the server is reachable ONLY through the forward-auth proxy — bind
// to localhost / firewall it, otherwise these headers are attacker-controlled.

// ── Custom provider config (Volces / 火山引擎) ────────────────────────────────

// Volces (火山引擎) chat provider is optional: an unset LLM_API_KEY means the
// provider is not registered and the server starts with no chat provider (chat
// non-functional, logged) — the project's graceful-degrade convention.
// The document library no longer consumes any LLM provider config (local
// extraction only); LLM_API_KEY here feeds chat exclusively.

// Default chat model. When set, the dsh session starts on this model id;
// otherwise the first declared profile model is used. See initDshAgent().

// LiteLLM proxy removed — dsh-llm manages LLM natively via settings.yaml +
// .credentials.yaml hot-reload (no child process, no management-UI reverse
// proxy). The dsh LLM profile (dsh-profile.js writeLlmProfile, loaded from .env
// by dotenv/config above) now writes only the Volces route; chat falls back to
// the Volces gateway (when LLM_API_KEY is set) or starts with no chat provider
// (logged, graceful degrade).

// ── Bundle manifest (packaged component selection + pre-installed extensions) ─
// Resolved once at startup. In the packaged app platform.bundle.json sits next
// to this file (Resources/app/); in dev it is the repo root. resolveBundleSafe
// never throws — a corrupt manifest falls back to all-components defaults.
const bundle = resolveBundleSafe();

const app = express();
const server = http.createServer(app);
// noServer + manual handleUpgrade so WS upgrades pass the same forward-auth
// gate as HTTP requests (missing identity ⇒ handshake rejected with 401).
//
// permessage-deflate: the transcript first frame is a JSON blob dominated by
// collapsed tool payloads (a 50-turn window measured 1.0–1.35 MB, of which
// 99.2% is `blocks` the UI renders folded). Compression is negotiated by the
// browser natively and relayed opaquely by the gateway's byte pipe, so the
// payload shrinks on the wire with no protocol or client change. The
// threshold skips small frames (no zlib context is created for them);
// no-context-takeover bounds per-connection memory.
const wss = new WebSocketServer({
  noServer: true,
  perMessageDeflate: {
    threshold: 1024,
    clientNoContextTakeover: true,
    serverNoContextTakeover: true,
  },
});

// Shared application context: config + services + agent-session state.
// Every handler below reads/writes through ctx (see server/context.js).
const ctx = createAppContext({
  PORT,
  HOST,
  AUTH_MODE: process.env.AUTH_MODE || "none",
  SSO_ENABLED: process.env.SSO_ENABLED === "true",
  // Hosted-cell mode. Set by the cloud gateway's spawner, never by a human:
  // it turns on the active identity-trust gate in server/auth.js (see
  // CLOUD_MODE / CELL_GATEWAY_SECRET in .env.example).
  CLOUD_MODE: process.env.CLOUD_MODE === "1" || process.env.CLOUD_MODE === "true",
  CELL_GATEWAY_SECRET: process.env.CELL_GATEWAY_SECRET || "",
  // Owner-issued secret that lets a NON-browser caller (another machine's
  // `facet`, a scheduler) speak to this cell's team a2a door. Empty = the door
  // only accepts real platform sessions, exactly as before.
  TEAM_A2A_TOKEN: process.env.TEAM_A2A_TOKEN || "",
  // This cell's own id (harden-cell-isolation 1.1) — the spawner pins it so a
  // token can be checked against "which cell am I", not just "some cell".
  CELL_ID: process.env.CELL_ID || "",
  // Accountless demo sandbox (openspec: mp-demo-sandbox): a dedicated
  // deployment-wide mode — every connection is demo-capped, uploads are
  // rejected and chat sessions are wiped periodically. Never set on the
  // account deployment.
  DEMO_SANDBOX: process.env.DEMO_SANDBOX === "true",
  DEMO_SANDBOX_WIPE_SECS: Number(process.env.DEMO_SANDBOX_WIPE_SECS || 7200),
  AUTH_LOGIN_PATH: normalizeAuthPath(process.env.AUTH_LOGIN_PATH, "/oauth2/start"),
  AUTH_LOGOUT_PATH: normalizeAuthPath(process.env.AUTH_LOGOUT_PATH, "/oauth2/sign_out"),
  PAAS_BASE_URL: process.env.PAAS_BASE_URL || "",
  LOGTO_ENDPOINT: process.env.LOGTO_ENDPOINT || "",
  LOGTO_APP_ID: process.env.LOGTO_APP_ID || "",
  LOGTO_APP_SECRET: process.env.LOGTO_APP_SECRET || "",
  LOGTO_CLIENT_TYPE: process.env.LOGTO_CLIENT_TYPE || "confidential",
  LOGTO_END_SESSION: process.env.LOGTO_END_SESSION || "false",
  SESSION_TTL_HRS: process.env.SESSION_TTL_HRS || "24",
  // Degraded-boot discovery retry cadence (platform-idp-degraded-boot item 2).
  // Empty → the logto-auth default (60s); set it to retime the hot-switch poll.
  LOGTO_RETRY_INTERVAL_MS: process.env.LOGTO_RETRY_INTERVAL_MS || "",
  resolveSessionSecret: () => resolveSessionSecret({ env: process.env }),
  LLM_API_KEY: process.env.LLM_API_KEY?.trim(),
  // Unset stays null: supervisor must not hand the child a third-party default
  // (retire-volces-naming D1).
  LLM_BASE_URL: process.env.LLM_BASE_URL?.trim() || null,
  DEFAULT_MODEL: process.env.DEFAULT_MODEL || "",
  bundle,
});
ctx.app = app;
ctx.server = server;
ctx.wss = wss;
ctx.upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
});

// Document collection: JSON bodies for text/url submissions; multipart file
// uploads are kept in memory (LlamaIndex readers read the buffer directly).
// Bot webhooks are excluded: they need the RAW request bytes (WeCom/WeChat send
// XML, and every platform signs the body exactly as sent), so they mount their
// own express.raw parser. Consuming the stream here would leave them with an
// empty body and break signature verification.
// The bot relay is excluded for a different reason: its bearer token must be
// verified before the payload is parsed, so it mounts its own JSON parser
// inside the route, behind that check.
// Pack surfaces (add-packaged-skills) get the raised parser: the in-process
// market's publish route, creator drafts carrying skill packages, and the
// install endpoint's rolling-window body-manifest shape all legitimately
// exceed the default 100kb.
const jsonBodyParser = express.json();
const packJsonBodyParser = express.json({ limit: "24mb" });
const PACK_BODY_PREFIXES = ["/api/packs", "/api/pack-drafts", "/api/mypacks"];
app.use((req, res, next) => {
  if (req.path.startsWith(WEBHOOK_PREFIX) || req.path.startsWith(RELAY_PREFIX) || req.path.startsWith(EVENTS_PREFIX)) return next();
  // ERP 代理转发的是「原始请求」：body 若先被 json parser 吃掉，代理只能拿到
  // 重新序列化的对象（丢字节、丢重复键）。故该前缀跳过解析，由 erp-proxy.js
  // 自己读原始流（add-erp-supply-chain-gateway-proxy）。
  // 店面反代同理（establish-ai-native-trade-discovery）：body 已被消费的流
  // 再交给 fetch 会抛 "Response body object should not be disturbed or
  // locked"，POST 全部 502 —— 网关形态没有这个全局 parser 所以没踩到，
  // cell（server.js）形态必踩（2026-11-26 实测）。
  if (req.path.startsWith(ERP_PROXY_PREFIX) || req.path.startsWith(SHOP_PROXY_PREFIX)) return next();
  const parser = PACK_BODY_PREFIXES.some((p) => req.path === p || req.path.startsWith(p + "/"))
    ? packJsonBodyParser
    : jsonBodyParser;
  parser(req, res, next);
});
// HTTP compression for static assets + API JSON (the entry chunk ships ~600KB
// raw). Must mount before express.static (registered in routes/misc.js).
app.use(compression());

// Forward-auth/Logto HTTP gate + ctx.requireAdmin (WS upgrade gate below).
// The wave/task ledger: ONE account shared with tide CLI and facet board
// (TIDE_DB). Historically each host kept a private fleets.db — three writers,
// three files (split-brain, 2026-12-11): a wave started on one host was
// invisible to the others, and this host's copy still carried 13 stale
// open waves from 12-06. A deployed host MUST set TIDE_DB explicitly (the
// platform pod's $HOME is ephemeral); the fallback below serves dev only.
configureWaveLedgerDb(
  process.env.TIDE_DB || path.join(storeDir("data"), "fleets.db"),
);
// Mini-program identity (openspec: miniprogram-auth) — the same bind-code
// path the gateway serves, shared modules imported verbatim. Inert until
// MP_APPID/MP_SECRET/MP_TOKEN_SECRET are set: login endpoints report
// not-configured and Bearer tokens never verify, so browser flows are
// unchanged. Bindings persist in this deployment's data dir, same file
// format as the gateway's <CELL_DATA_ROOT>/mp-bindings.json.
ctx.mpBindings = createMpBindings({ file: path.join(storeDir("data"), "mp-bindings.json") });
await ctx.mpBindings.load();
ctx.mpAuth = createMpAuth({
  appid: process.env.MP_APPID || "",
  mpSecret: process.env.MP_SECRET || "",
  tokenSecret: process.env.MP_TOKEN_SECRET || "",
  ttlHours: Number(process.env.MP_TOKEN_TTL_HOURS || 12),
  codeUrl: process.env.MP_JS_CODE_URL || "https://api.weixin.qq.com/sns/jscode2session",
  bindings: ctx.mpBindings,
  // Demo mode stays gateway-only even if MP_DEMO_MODE leaks into this env: a
  // single-process deployment has ONE shared runtime, so an anonymous demo
  // identity would land in the owner's data (openspec: mp-demo-mode —
  // self-hosted deployments never serve anonymous WeChat users).
  demoMode: false,
});
// App device pairing (openspec: add-device-pairing-auth) — the universal
// client's identity path, same shared module as the gateway. Shares the
// binding store, bind-code pool and token secret with the mini program; an
// app Bearer token verifies exactly like an MP token. Inert until
// MP_TOKEN_SECRET is set.
ctx.appAuth = createAppAuth({
  tokenSecret: process.env.MP_TOKEN_SECRET || "",
  ttlHours: Number(process.env.MP_TOKEN_TTL_HOURS || 12),
  bindings: ctx.mpBindings,
});
ctx.logtoAuth = await createLogtoAuth(ctx);
ctx.logtoAuth?.register(app);
// Identity face health (platform-idp-degraded-boot item 3): a degraded boot no
// longer 502s the whole site, so edge and monitors need to tell "platform dead"
// from "login only down". Read-only, never a 503 itself — the process IS up in
// both states; only `identity` distinguishes them. `ok` when auth is off (no
// IdP dependency to degrade).
app.get("/api/health", (_req, res) => {
  res.status(200).json({ ok: true, ...healthIdentity(ctx.logtoAuth) });
});
// The browser fires an intent pre-warm on mount/focus. Hosted deployments
// handle it in the gateway (it wakes the user's cell); a single-process
// deployment has no cell to wake, so answer the same best-effort 202 instead
// of letting the call land on the SPA fallback as a 404 console error.
app.post("/api/warm", jsonBodyParser, (_req, res) => {
  res.status(202).json({ ok: true, warmed: false, reason: "single-process" });
});
// FACET domain solution-ops read model (anonymous, sanitized aggregates only).
// Mounted before the session gate for the same reason /api/health is: it is
// a public read-only projection consumed by FACET's public ops endpoint, never
// business data or an authenticated write surface.
registerDomainOpsRoutes(app, ctx);
registerAuth(ctx);

// Route registration. Order is semantic: app /api routes first, then the
// static SPA + deep-link fallback and /external/:appId.
registerDocumentRoutes(ctx);
// Knowledge in-process mount is OFF by default (openspec: knowledge-standalone-deploy
// 2.1): knowledge is served by the standalone fd-knowledge deployment. Set
// PLATFORM_KNOWLEDGE_INPROC=1 to re-enable this mount as a rollback switch
// (never alongside the standalone pod writing the same store). The boot-log
// line comes from the same switch helper (knowledgeMountLogLine) so the
// registration face and the log assertion cannot drift apart.
registerKnowledgeRoutes(ctx);
console.log(knowledgeMountLogLine());
registerOfficeDocRoutes(ctx);
// 法律文本按文书口径检索（product-blueprints/legal-text.yaml
// us-lt-caliber-retrieval）：命中带 caliber 三维度，零命中返回口径空态。
registerLegalTextRoutes(ctx);
// ERP 代理必须早于静态 SPA 兜底（registerMiscRoutes 里挂 express.static +
// 深链 fallback）：否则 GET /erp/... 会被前端 fallback 抢走返回 index.html。
// 它自带会话闸（无会话 401），不依赖全局闸对 /erp 的判断。
registerErpProxyRoutes(ctx);
// 交易委托桥（establish-ai-native-trade-discovery 5.x）：agent 的委托票由服务端
// 用部署的 registry 机器凭据签，额度上限由运维设定，act=会话主人。
registerTradeGrantRoute(ctx);
registerMiscRoutes(ctx);
// Credential-owner door for deployment bindings (fix-deploy-binding-mint-process):
// registered before the SPA fallback like every other /api family. In the split
// topology the gateway forwards here; single-process deployments never see it.
registerBindingMintRoutes(app);
// Room seats need a SYNCHRONOUS turn (gateway/zhiyu/index.js calls callAgent and
// awaits { text }); the dispatch face only enqueues. See server/routes/gateway-turn.js.
registerGatewayTurnRoutes(app, ctx);
registerLlmRoutes(ctx);
registerExtensionRoutes(ctx);
registerChatHistoryRoutes(ctx);
registerChatMentionRoutes(ctx);
registerCustodyRoutes(ctx);
// 营销转化埋点（close-marketing-funnel）：两个事件 + 一个内部读数面。
registerMarketingEventRoutes(ctx);
// 战役可回查（marketing us-mkt-campaign-review）：线索按战役归组 + 复盘读数。
registerMarketingCampaignReviewRoutes(ctx);
// 访客咨询进对接队列（marketing us-mkt-inquiry-handoff）：公开提交/查状态 + 运营队列/回写。
registerMarketingInquiryRoutes(ctx);
// 公开数据覆盖浏览（marketing us-mkt-data-coverage-browse）：匿名访客先看已核验概念清单，
// 再看按概念分项的覆盖计数（rows / latest_date / last_fetch）与实体名录实际行数。
registerMarketingDataCoverageRoutes(ctx.app, ctx);
// 已核验概念读数（marketing us-mkt-verified-value-read）：按实体与概念读日期值/窗口序列，
// 只接受已核验且未废弃的概念；未核验/已废弃明确拒绝，缺数留空不插值。
registerMarketConceptReadRoutes(ctx.app, ctx);
// 三垂类名录与序列闸门（marketing us-mkt-vertical-directories）：餐饮/花卉/酒店
// 上市公司名录按 list_entities 实体口径返回；名录外实体明确拒绝并提示改用通用 read / read_series。
registerMarketVerticalDirectoryRoutes(ctx.app, ctx);
registerTraceRoutes(ctx);
registerUserBindingRoutes(ctx);
registerChannelRoutes(ctx);
// Cron REST bridge (loopback MCP child; clients use the WS cron_* messages).
registerCronRoutes(ctx);
// Action gate routes (add-line-boards-and-action-gate): propose/approve/reject/query.
registerActionsRoutes(ctx);
// Action expiry sweeper (24h fail-closed, broadcast action_expired).
startActionExpiryJob(ctx);
// Board routes (add-line-boards-and-action-gate): GET /api/boards/:line.
registerBoardRoutes(ctx);
// Input-request lane (add-input-request-cards): create/read/wait/answer/cancel
// + the TTL sweeper that applies the unattended policy.
registerInputRequestRoutes(ctx);
startInputRequestExpiryJob(ctx);
// The same tool over streamable HTTP, for harnesses whose MCPs are mounted as
// http rows (ACP). Inert unless INPUT_REQUEST_MCP_TOKEN is set.
mountInputRequestMcp(ctx.app);
// Task stats lane (unify-wanxing-management-plane): read-only counts for the
// gateway's fleet relay; standard cell auth, no loopback exemption.
registerTaskRoutes(ctx);
// Task flow (add-task-flow): flow declarations + the four card verbs + the
// board read. Its data lives in its own sqlite file beside fleets.db, not in
// app.db's migration chain (design D6). The persona resolver is the fleet
// dispatch face's own — the live catalog lookup — so a station naming a roster
// persona resolves here exactly as it does from /api/fleets/:id/dispatch.
registerFlowRoutes({ ...ctx, fleetTargetResolver: resolveFleetTarget, chatHistory });
// Completion cost is stamped in the background; the board reads local rows.
// TASK_COST_STAMPER=0 disables it (tests, single-shot tooling).
if (process.env.TASK_COST_STAMPER !== "0") startTaskCostStamper();
// Desktop fleet console lane (add-desktop-fleet-console): local runner live
// snapshot + public registry catalog, both proxied behind standard cell auth.
registerWanxingFleetRoutes(ctx);
// Local roster feed (add-local-fleet-control-plane): registry-shaped entries
// composed from this machine's deployments × installed packs, so the LOCAL
// agent-runner polls its roster from loopback instead of the public registry.
// Own Bearer (WANXING_LOCAL_FEED_TOKEN); mounted outside /api so the session
// gate never sees it (see AUTH_EXEMPT_PREFIXES).
ctx.app.use(
  LOCAL_FEED_BASE,
  createLocalAgentFeed({
    env: ctx.env ?? process.env,
    runnerId: process.env.WANXING_PLUGIN_RUNNER_ID ?? null,
    // Shared disk declared for this machine (land-fleet-workspace-on-run-domain):
    // composed into every deployed member's descriptor, not just echoed.
    workspace: readDesiredBeacon(ctx.env ?? process.env)?.workspace ?? null,
    // 这个 cell 的主人 —— 裁决通道的路由键（fix-disclosure-gate-reachability D2 修订）。
    // 本 cell 自己的事实，由读面报出，runner 不再靠 env 猜。
    ownerEmail: ctx.cellUserEmail ?? null,
  }),
);
// Convergence on boot (add-desktop-residency-hardening 4.x): the cell is what
// the resident steward starts, so a login / wake / post-update restart lands
// here — and the local cluster is put back on its declared state (orphan
// deployments pruned, the expectation re-derived) before the runner polls it.
convergeLocalCluster({ env: ctx.env ?? process.env });
// Desired-state merge + detail beacon (add-unified-fleet-console): the cell's
// single-writer merge of the steward's desired beacon, plus the detail beacon
// the steward relays as cell_detail. Degrade-open; no-op without a data dir.
startDesiredMergeLoop({ env: ctx.env ?? process.env });
// Delegation REST bridge (loopback delegation MCP child; manual-trigger tasks).
registerDelegationRoutes(ctx);
registerFleetArchitectRoutes(ctx);
registerFleetArchitectRoutes(ctx, { mount: "/api/runner-fleet/architect", readOnly: true });
// Steward loopback bridge (optimize-steward-default-agent 2.2/2.3): business
// memory read/merge + coarse market search for the steward MCP child. Writes
// only the user's own business-memory doc — never team structure or installs.
registerStewardRoutes(ctx);
// Hosted workspace volumes + claim forwarding (hosted-workspace-on-platform):
// POST /api/workspaces/hosted creates a per-owner volume under WORKSPACE_ROOT;
// claim/renew/release/status forward to the fd-workspace-mcp host. Both faces
// return 501 when their env is unset, so an unconfigured deployment is
// byte-identical to before this change.
registerHostedWorkspaceRoutes(ctx);
// 内部试用 workspace 邀请门（product-blueprints/yizuo.yaml us-yz-invite-gated-entry）：
// 未获邀请 → 403 WORKSPACE_INVITE_REQUIRED + 邀请流程指针；未登录 → 401；
// 已登录但无该 workspace 权限 → 403 且不返回 workspace 任何字段（不渲染半截工作台）。
// workspace / 邀请 / 邀请申请 与 mp-bindings.json 同约定落在部署 data 目录。
{
  ctx.workspaceInviteStore = createWorkspaceInviteStore({
    file: path.join(storeDir("data"), "workspace-invites.json"),
  });
  registerWorkspaceInviteRoutes(ctx);
}
// Team directory, cell side (add-agent-team-directory): the owner's publish /
// patch / withdraw face plus `GET /api/teams/cards`, the payload the platform
// gateway samples. Truth stays here in `team_cards`; the gateway holds no copy.
registerTeamCardRoutes(ctx);
// Mini-program identity endpoints (bindcode mint / login / login-bindcode /
// unbind) — mounted with the other /api routes, before the static SPA fallback.
registerMpRoutes(ctx);
// App device-pairing endpoints (pair / challenge / login / devices / revoke).
registerAppRoutes(ctx);
// Recruitment write routes (§6.6): verify-mark endpoint. Inert until
// ctx.recruitmentStore is wired (§2.1 migration — returns 501).
registerRecruitmentRoutes(ctx);
// Steward doors + machines console (add-unified-fleet-console): single-process
// deployments mount the same shared doors the gateway serves — reporting
// (presence/manifest/detail) and the self-scoped desired-state pull — plus the
// web machines routes. The store rides the same JSON-file convention as
// mp-bindings.json in this deployment's data dir.
{
  ctx.fleetMachinesStore = createFleetMachinesStore({ file: path.join(storeDir("data"), "fleet-machines.json") });
  await ctx.fleetMachinesStore.load();
  const cellReportDoor = createCellReportDoor({ appAuth: ctx.appAuth, machines: ctx.fleetMachinesStore });
  app.post("/api/gateway/cell-report", (req, res) => void cellReportDoor.handle(req, res));
  const desiredFleetDoor = createDesiredFleetDoor({ appAuth: ctx.appAuth, machines: ctx.fleetMachinesStore });
  app.get("/api/gateway/desired-fleet", (req, res) => void desiredFleetDoor.handle(req, res));
  registerFleetMachineRoutes({
    app,
    appAuth: ctx.appAuth,
    machines: ctx.fleetMachinesStore,
    callerEmail: (req) =>
      req.user?.email ??
      ctx.appAuth.accountFromToken(String(req.headers.authorization || "").startsWith("Bearer ") ? req.headers.authorization.slice(7) : "")?.email ??
      // Auth-off (desktop / standalone) has no req.user: the requester IS the
      // machine owner — the same convention requireAdmin and the market routes
      // above already use. Without it the whole machines surface 401s on every
      // desktop install, which is this console's primary consumer.
      (ctx.authEnabled ? null : ctx.cellUserEmail || "owner@local"),
    isAdmin: (req) => (ctx.authEnabled ? (ctx.isAdminUser ? ctx.isAdminUser(req.user ?? {}) : false) : true),
  });
}
registerRegistryRoutes(ctx);
registerPackUsageRoutes(ctx);
// Environment pool read face (virtualized-agent-environments). Read-only,
// fail-closed: no `environmentPool` in ctx ⇒ the route answers 503.
registerEnvironmentRoutes(ctx);
// 万星 connector PAT (connector-credentials) — same route family as the
// registry credential endpoints.
registerConnectorRoutes(ctx);
// Connector BINDINGS (add-connector-bindings): the per-binding status face, the
// declarative one-dialog grant, the progressive grant-off-a-rejection, revoke.
registerConnectorBindingRoutes(ctx);
// Dynamic cluster management (agent-cluster-platform): REST API for creating,
// managing, and operating dynamic agent clusters assembled from pack agents.
createClusterRoutes(app, ctx);
// Capability-domain teams (yizuo-cluster · us-yzc-compose-team): compose
// capability domains into a role-bound team and start it into on-duty.
createCapabilityDomainTeamRoutes(app, ctx);
// Agent fleets (agent-fleet-core): fleet/post CRUD + materialization
// reconcile over the task engine. Same auth semantics as clusters.
createFleetRoutes(app, ctx);
// Unified object address (object-lens-foundation): mounted AFTER the fleet
// routes so /api/fleets/... keeps its own answer and nothing is shadowed.
// GET only; readers project existing lane reads and never write.
createObjectRoutes(app, ctx);
// Role versions + guidance patches (agent-as-employee-model 2.x).
createRoleGuidanceRoutes(app, ctx);
// Runner lane (add-fleet-bridge-endpoint-for-agent-runner 2.1): the SAME router
// registered a second time under `/api/runner-fleet/fleets`, where a
// bearer-authenticated runner pod reaches it. The guard narrows that mount to
// the bridge verbs only — the router also carries owner-facing routes (create /
// patch fleet, members, cadence) a runner token must never reach.
const runnerFleetVerbs = (req, res, next) => {
  const bridged = `/api/fleets${req.path}`;
  if (!FLEET_BRIDGE_PATHS.has(bridged)) return res.status(404).json({ error: "not found" });
  return next();
};
createFleetRoutes(app, ctx, { mount: "/api/runner-fleet/fleets", guard: runnerFleetVerbs });
// Runner-hosted fleet MCP host 的统一 RBAC 裁决面（统一权限内核 v1.1）：
// 身份只认服务端在飞回合表里的 turn_token（或 ACP 行上可信岗位头），策略取
// fleet_members.rbac 编译结果，默认 deny；裁决落 fleet_rbac_decisions。
app.post("/api/runner-fleet/rbac/authorize", async (req, res) => {
  try {
    if (req.user?.email !== RUNNER_FLEET_EMAIL) return res.status(403).json({ error: "runner only" });
    const { authorizeRunnerToolCall } = await import("./lib/rbac-runner-bridge.js");
    const db = getFleetDatabase();
    const out = authorizeRunnerToolCall({
      body: req.body ?? {},
      turnByToken: (token) => ctx.fleetTurnLedger?.lookupByToken?.(token) ?? null,
      getMember: (id) => db.getMember(id),
      getFleet: (id) => db.getFleet(id),
    });
    if (out.status >= 400) return res.status(out.status).json({ error: out.error });
    if (out.record && out.member) {
      try {
        db.appendRbacDecision({ fleetId: out.member.fleetId, memberId: out.member.id, record: out.record });
      } catch (err) {
        console.warn(`[runner-fleet-rbac] decision append failed: ${err?.message || err}`);
      }
    }
    return res.json({
      ok: true,
      allowed: out.allowed,
      verdict: out.verdict,
      reason: out.reason,
      policyId: out.policyId ?? null,
      projectionOnly: out.projectionOnly === true,
    });
  } catch (err) {
    console.error("[runner-fleet-rbac] authorize error:", err?.message || err);
    return res.status(500).json({ error: "runner rbac authorize failed" });
  }
});
// 微信客服通道（add-wecom-kf-ingest）：只读查询面 —— 会话、消息、检索、待回复队列、
// 附件完成率。**只有 GET**：拉取会打外部接口、回复会真发给客户，两者都必须显式
// （CLI 的 sync / reply --confirm），不能挂在这条读路径上。库是独立的 data/kf.db。
createKfRoutes(app, ctx);
// Blueprint studio routes RETIRED (add-supply-studio-migration 4.6, W2): the
// creation surface moved to the facet host (facet/studio.js mounts the same
// modules there). 壹座 keeps only the promotion channel (fleets /promote) and
// the fleet-detail source chip; the blueprint-author bridge retired with the
// endpoints (the pack-author bridge is unmounted separately per d5784e8e).
registerPackAuthorRoutes(app, ctx);
// Skill self-evolution (add-skill-self-evolution): the propose face for the
// in-cell MCP child (loopback bridge) + the owner's evaluate/promote/reject
// REST face. Candidates live outside custom_skills; promotion is the only
// bridge and it is human-only.
createSkillEvolutionRoutes(app, ctx);
// Verdict-ledger scorecard for the tuning page (add-bench-verdict-read-face).
// Read-only; behind the same identity gate as the skill-evolution routes above.
createTuningVerdictRoutes(app, ctx);
// Persona self-evolution (add-persona-self-evolution): the role-bucket twin —
// persona_amend lands candidates; promotion SPLITS (preset materializes, pack
// persona forks); sessions never hot-touch (D4).
createPersonaEvolutionRoutes(app, ctx);
// Surface composition (flexible-surface-composition): propose is reachable by
// the in-cell MCP child; accept/lock/fork are owner-only REST gestures.
createSurfaceRoutes(app, ctx);
// 分享包 + 场景卡投影（memory-share-package / memory-scene-projection）：
// /api/share/* 在真实产品 HTTP 面上可达。db 故意传 null —— ctx.db 是 db 模块
// 命名空间而非句柄，传 null 让路由在首次请求时懒取 dbModule.getDb()（此刻
// initDb 尚未执行）；场景卡清单懒读 SHARE_SCENE_CARDS_DIR 或缺省 scene-cards/。
createShareRoutes(app, { db: null });
// Owner inbox (openspec: owner-inbox): one read-only aggregation over every
// lane that parks work for a human. Actions ride back as data pointing at each
// lane's own endpoint — this route adds no write path.
registerOwnerInboxRoutes(app, ctx);
// Broadcast notification inbox (add-broadcast-and-notification-inbox): the
// standalone read + mark-read. /api/inbox gains a `notification` lane over the
// same table; this route exists so the lane's declared action has a target.
registerNotificationRoutes(app, ctx);
// 交流中心读面 + 动作 (add-facet-comm-center 1.1): projection over the single
// agent_messages ledger; actions reuse store.transition()/reply() state machine.
registerAgentMessageRoutes(app, ctx);
// Notify bridge (add-broadcast-and-notification-inbox 3.1): the loopback REST
// half of the `notify` MCP child. Only that child can call it (INTERNAL_BRIDGES),
// and the notice's action runs through the action gate, never a path of its own.
registerNotifyBridgeRoutes(app, ctx);
// Notification channels (memory-plugin-system): wire the six transports to the
// cell's real delivery surfaces — inbox rows into app.db, WebSocket through
// ctx.broadcast, SSE through ctx.eventSubscribers, email/IM/webhook over their
// configured endpoints. Unconfigured transports answer honestly (skipped), so
// this call is safe on every deployment.
{
  const { configureChannelRuntime } = await import("./lib/notification-channels/index.js");
  const { createNotificationStore } = await import("./lib/broadcast-store.js");
  const notifyStore = db.isDbReady() ? createNotificationStore({ db: db.getDb() }) : null;
  configureChannelRuntime({
    notifyStore,
    broadcastWs: (message) => {
      const before = Array.isArray(ctx.clients) ? ctx.clients.filter((ws) => ws.readyState === ws.OPEN).length : 0;
      ctx.broadcast(message);
      return before;
    },
    sseClients: null, // SSE subscribers remain per-route; the route layer can inject its registry
  });
}
// Cluster monitoring (agent-cluster-platform). The Phase 4/5/8/10 siblings
// this shipped with (model-binding provider routes, the hardcoded template
// "marketplace", the optimization endpoints with fabricated cache metrics)
// were removed 2026-10-21: zero consumers, fabricated data — the cluster
// market is pack cluster metadata (catalog.js), model binding is the deploy
// form's modelOverrides (gateway/packs.js).
createMonitoringRoutes(app);
// The rejection counter lives on ctx (it is written by the report lane); the
// monitoring route reads it through app.locals so the route module needs no
// import cycle back into server.js.
app.locals.reportRejectionStats = () => ctx.reportRejectionStats();
// Wake segments for the health face (cut-cold-wake-latency C5): last wake's
// values plus p50/p95 over the recent ring. A missing value stays null — the
// health surface must not report a fabricated 0 for "never measured".
app.locals.wakeMetrics = () => {
  const percentile = (values, p) => {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
  };
  const history = ctx.wakeHistory || [];
  const totals = history.map((h) => h.totalMs).filter((v) => Number.isFinite(v));
  const profiles = history.map((h) => h.profileMs).filter((v) => Number.isFinite(v));
  const w = ctx.wakeMcp || {};
  return {
    at: ctx.wakeAt ?? null,
    totalMs: ctx.wakeTotalMs ?? null,
    profileMs: ctx.wakeProfileMs ?? null,
    spawnHandshakeMs: ctx.wakeSpawnHandshakeMs ?? null,
    mcpReadyMs: ctx.wakeSpawnHandshakeMs ?? null,
    mcpDeclared: w.declared ?? null,
    mcpUnreachable: w.unreachable ?? null,
    mcpTimeoutCount: w.timeoutCount ?? null,
    mcpBudgetMs: w.budget ?? null,
    // surface-mcp-declaration-drift: name-level declared-vs-registered gap.
    // `null` (never measured / read failed) stays null — the probe turns that
    // into "cannot judge", never into a hollow "0 drift".
    mcpUnregistered: w.declarationDrift?.mcpUnregistered ?? null,
    mcpUnregisteredKnown: w.declarationDrift?.mcpUnregisteredKnown ?? null,
    mcpUnregisteredAmbiguous: w.declarationDrift?.mcpUnregisteredAmbiguous ?? null,
    mcpDeclaredCount: w.declarationDrift?.mcpDeclaredCount ?? null,
    mcpRegisteredCount: w.declarationDrift?.mcpRegisteredCount ?? null,
    tiered: w.tiered ?? null,
    deferred: w.deferred ?? null,
    firstTokenMs: ctx.wakeFirstTokenMs ?? null,
    recent: {
      samples: history.length,
      totalP50Ms: percentile(totals, 0.5),
      totalP95Ms: percentile(totals, 0.95),
      profileP50Ms: percentile(profiles, 0.5),
      profileP95Ms: percentile(profiles, 0.95),
    },
  };
};
// Admin dashboard (agent-cluster-platform Phase 8)
createAdminRoutes(app);
// FACET 市场设备凭据 (facet-market-credentials, C1.1-B) — same family again:
// pair-by-bind-code, silent relogin, injection via credentialRef.
registerFacetMarketRoutes(ctx);
// 各线操作 MCP 凭据 (line-credentials): wire-customer / lex (browser silent
// mint ID tokens) + wanxing-caller (pasted sk-) — same family.
registerLineCredentialRoutes(ctx);
// 凭据降级读面（converge-line-identity-and-keys 4.2）：只读、按人；
// 数据源是 profile 写入时落的 federated.degraded.<owner>.<ref>。
registerCredentialDegradationRoutes(ctx);
// 舰队级凭据包（4.1）：只读规划，不写库、不新增状态读面。
registerFleetCredentialPackRoutes(ctx);
// 词元账号 (ciyuan-account-lane): zero-paste bind — server-side 词元 login →
// key mint → stored key; serves the cell model lane + the wanxing-caller ref.
registerCiyuanAccountRoutes(ctx);
// 语音车道 (voice-lane): ASR/TTS forwarded to the 词元 audio lane over the
// fixed OpenAI audio protocol; the key follows the model lane (user's bound
// 词元 key first, deployment key second) and never reaches the browser.
registerVoiceRoutes(ctx);
// 本地单机智语 (local install): a desktop/self-hosted single process has no
// gateway, so `/api/zhiyu/*` (rooms, topics, capture-ingest) would 404 and a
// finished recording could never be sent to a topic. When the zhiyu PostgreSQL
// store is configured on a non-cloud host, mount the SAME kernel here. Hosted
// cells (CLOUD_MODE) never enter this path; ZHIYU_LOCAL_ROUTES=0 opts out.
if (!ctx.CLOUD_MODE && process.env.ZHIYU_LOCAL_ROUTES !== "0" && zhiyuPgUrl(process.env)) {
  try {
    const localZhiyuSecret = process.env.CELL_GATEWAY_SECRET || process.env.ZHIYU_LOCAL_SECRET || randomUUID();
    const localZhiyuUser = () => ({ email: (ctx.cellUserEmail || "owner@local").toLowerCase() });
    const localZhiyu = registerZhiyuRoutes(app, {
      dataRoot: process.env.ZHIYU_DATA_ROOT || path.join(storeDir("data"), "zhiyu"),
      resolveUser: (req) => {
        if (req.user?.email) return req.user;
        // Auth off = the machine owner (same identity the local voice capture
        // routes use). With auth on, an unauthenticated request returns null.
        if (ctx.authEnabled) return null;
        return localZhiyuUser();
      },
      rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "Authentication required" }),
      env: process.env,
      secret: localZhiyuSecret,
      webDist: null,
      callAgent: null,
      settleTurn: null,
      // Background plugin polling / sweep timers are gateway concerns; the
      // local kernel only needs rooms, topics and capture ingest.
      startTimers: false,
      voiceRoute: createVoiceRoute(),
    });
    ctx.zhiyuLocal = localZhiyu;
    ctx.zhiyuLocalCaptureIngest = localZhiyu.captureIngest;
    console.log(
      `[zhiyu-local] in-process zhiyu kernel enabled (/api/zhiyu/*, schema=${process.env.ZHIYU_PG_SCHEMA || "zhiyu"})`,
    );
  } catch (err) {
    console.warn(`[zhiyu-local] mount skipped: ${err?.message || err}`);
  }
} else if (!ctx.CLOUD_MODE && process.env.ZHIYU_LOCAL_ROUTES === "1" && !zhiyuPgUrl(process.env)) {
  console.warn(
    "[zhiyu-local] ZHIYU_LOCAL_ROUTES=1 but no ZHIYU_DATABASE_URL/ZHIYU_PG_* configured — /api/zhiyu/* stays disabled",
  );
}
// 柏讯模拟交易 token (paper-trading-credentials) — fourth in the same family:
// paste an fdt_ token, advisory liveness probe, injection via credentialRef.
registerPaperTradingRoutes(ctx);
// 证券策略确定性重放（product-blueprints/securities-trading.yaml
// us-sec-deterministic-replay）：同一输入两次重放逐笔全等；行情缺失 409 列出缺失区间。
registerSecuritiesReplayRoutes(ctx);
// 证券成交回执与对账（product-blueprints/securities-trading.yaml us-sec-fill-receipt）：
// 市价单即成交逐笔机读回执（order_id/price/quantity/ts/fee），与账户摘要逐笔对账。
registerSecuritiesFillReceiptRoutes(ctx);
// 投研告警规则历史回放（product-blueprints/investment-research.yaml
// us-inv-alert-backtest）：启用前回放历史，报触发次数/时点/摘要；缺数据报缺失区间并标「基于不完整数据」；不产生通知。
registerInvestmentAlertBacktestRoutes(ctx);
// 投研订阅告警投递回执日志（product-blueprints/investment-research.yaml
// us-inv-alert-delivery-log）：触发记录、渠道回执状态、失败原因与补投记录。
registerInvestmentAlertDeliveryLogRoutes(ctx);
// 投研数据系列告警订阅（product-blueprints/investment-research.yaml
// us-inv-alert-subscribe）：建订阅返回 subscription_id；系列异常评估命中时账本先行推送，带系列标识；
// GET status 读回每个订阅系列的当前告警状态。
registerInvestmentAlertSubscribeRoutes(ctx);
// 投研同一指标两口径并排对比（product-blueprints/investment-research.yaml
// us-inv-caliber-diff）：登记对账/快报口径读数，按指标并排返回两口径数值、差值与各自出处/时点；
// 某口径缺数据时明示「该口径缺报」，不以零值参与对比。
registerInvestmentCaliberDiffRoutes(ctx);
// 投研看板读数与 fd-daas-mcp 系列取数同口径（product-blueprints/investment-research.yaml
// us-inv-dashboard-caliber）：看板由 alerts_list_series 系列刷新，读数带 source/latest_date/
// 刷新时间；FilterBar 按指标/来源筛选；对照最新系列逐点校准 latest_date/refresh_time/source。
registerInvestmentDashboardCaliberRoutes(ctx);
// 投研数据系列登记册（product-blueprints/investment-research.yaml us-inv-series-registry）：
// 浏览所有可用数据系列（名称/口径说明/更新频率/来源），可按关键词过滤；来源停更或
// 超过 stale_after_days 未更新的系列标注「来源停更」与最后更新时间，不显示成正常在架。
registerInvestmentSeriesRegistryRoutes(ctx);
// 投研只读访问守卫（product-blueprints/investment-research.yaml us-inv-readonly-write-guard）：
// 默认只读凭证可查系列/读订阅告警状态且无写入副作用；任何写入在调用上游前被拒（403
// WRITE_REQUIRES_AUTHORIZATION「写入需要单独授权」）并留带日期拒绝回执，单独写授权才放行。
registerInvestmentReadonlyGuardRoutes(ctx);
// 证券限价单挂单/改单/撤单（product-blueprints/securities-trading.yaml us-sec-limit-order）：
// 未达价资金保持占用，改单返回旧/新状态对照，撤单释放冻结并记账，未知订单号 404 明确报错。
registerSecuritiesLimitOrderRoutes(ctx);
// 证券订单生命周期回查（product-blueprints/securities-trading.yaml us-sec-order-history）：
// 按订单号回查各状态带时间戳的完整生命周期（终态 FILLED/CANCELLED 可判定）；
// 时间范围 from/to 分页回查，总量 total 可见、跨页订单 id 不重复。
registerSecuritiesOrderHistoryRoutes(ctx);
// 证券确定性量化工具带计算证据（product-blueprints/securities-trading.yaml
// us-sec-quant-evidence）：compute_sma 等工具返回 value/params/warmup 与含计算步骤与参数的
// evidence 数组；工具清单可读且不裁决 52 vs 58 的计数冲突。
registerSecuritiesQuantRoutes(ctx);
// 产品蓝图故事状态只读面（product-blueprints/mobile-clients.yaml S-mobile-control-plane-read）：
// 手机控制面读 /api/product-blueprints 拿蓝图版本与每条故事的 status/verdict/验收条数；
// 没写 status 的故事是 unknown（不默认成 ready），没有 product-blueprints 目录是 absent=true。
registerProductBlueprintRoutes(ctx);
// 剧创产物按批次回查与重下载（product-blueprints/video-creation.yaml us-jc-asset-list）：
// 批次列表逐条带 asset_id/file_path/生成时点与可用性标注；存储侧清理标「产物不可取回」，
// 下载返回 410 ASSET_UNAVAILABLE；可取回条目按 file_path 原字节重下载。
registerVideoCreationAssetRoutes(ctx);
// 剧创生成任务提交/轮询/取回（product-blueprints/video-creation.yaml us-jc-job-submit-poll /
// us-jc-quota-honest）：POST /api/v1/pipeline/generate 未登录 401 LOGIN_REQUIRED、车道不可用/
// 额度不足 422（missing=login/lane/quota，不建任务不写流水）；受理时计费一次；
// 轮询/取产物只读不烧额度；完成后按 asset 取回。
registerVideoCreationPipelineRoutes(ctx);
// The relay must register BEFORE the bots routes: POST /api/bots/relay/send
// would otherwise match POST /api/bots/:id/send with id = "relay", and the
// admin-gated handler there would answer a machine caller.
registerBotRelayRoutes(ctx);
registerBotEventRoutes(ctx);
registerBotRoutes(ctx);
// Read-only introspection of the running dsh child's tool registry
// (`debug/toolRegistry`). Admin-only and GET-only: it exists so a server that
// is healthy at every probeable layer yet reports "server is disconnected"
// can be answered from the registry itself, which nothing else can reach.
app.get("/api/debug/tool-registry", async (req, res) => {
  // INTERNAL_BRIDGES registers registry-bridge@internal for this read-only GET;
  // that identity carries no admin role, so requireAdmin alone would 403 it in
  // every auth-enabled deployment. Admit exactly that bridge here, and keep the
  // admin gate for everyone else.
  if (internalBridgeEmail(req) !== "registry-bridge@internal" && !ctx.requireAdmin(req, res)) return;
  if (!ctx.dshBridge) return res.status(503).json({ error: "dsh runtime not started" });
  try {
    const filter = typeof req.query.filter === "string" ? req.query.filter : "";
    res.json(await ctx.dshBridge.toolRegistry({ filter }));
  } catch (err) {
    res.status(502).json({ error: err?.message || String(err) });
  }
});
// Read-only: the resolved memory coordinates for one fleet member, so "the
// digest cannot see what the member wrote" is answered by comparing the two
// roots instead of reading code (align-fleet-member-memory-coordinate 2.1).
app.get("/api/debug/fleet-memory-coordinate", (req, res) => {
  if (!ctx.requireAdmin(req, res)) return;
  const fleetId = typeof req.query.fleetId === "string" ? req.query.fleetId : "";
  const memberId = typeof req.query.memberId === "string" ? req.query.memberId : "";
  if (!fleetId || !memberId) return res.status(400).json({ error: "fleetId and memberId are required" });
  if (typeof ctx.fleetMemoryCoordinate !== "function") return res.status(503).json({ error: "fleet memory not initialized" });
  res.json(ctx.fleetMemoryCoordinate(fleetId, memberId));
});
// Preview drawer file serving — mounted with the other /api routes, BEFORE the
// static SPA fallback, so the catch-all cannot shadow /api/files.
registerFileRoutes(ctx);
// Resource library (charts + saved files) — same placement rule as /api/files.
registerResourceRoutes(ctx);
// 记忆读面（add-unified-memory-and-outputs 3.3/4.1）：owner 面板 + 部署者视角。
registerMemoryRoutes(ctx);
// Pack marketplace cell side (drafts + subscribe/upgrade/uninstall) — a plain
// /api route family, before the static fallback.
registerCellPackRoutes(ctx);
// Trial-exec service channel (add-supply-studio-migration 5.3): the run-domain
// half of the cross-domain trial lane — facet's Studio trial route forwards
// here over the shared internal credential (x-facet-token); the report returns
// in one body and the doc of record stays on the facet side (D1).
createTrialExecRoutes(app);
// Fleet bridge (facet-agui-run-and-review): FACET's AG-UI-typed run lifecycle
// SSE, resolved by (owner, packId). Same service credential as trial-exec.
// Read-only — never a write, never a dispatch.
createFleetBridgeRoutes(app, ctx);
// Revision governance (harden-agent-runtime-spine, runtime-revision 5.3–5.5):
// promote/rollback a deployment's running CONFIGURATION. The owner gate is the
// same one the fleet surface uses; the fingerprint is never minted here — the
// compose seam owns that, and this layer refuses when it cannot prove one.
// `fingerprintForCell` IS that prover: it re-materializes and hashes, so a
// rollback target that no longer reproduces is refused rather than trusted.
registerRevisionRoutes({
  app,
  getDb: () => getFleetDatabase(),
  // Auth off: the requester IS the machine owner. Auth on: identity must come
  // from the request — a constant runtime owner made the gate always pass.
  requireOwner: (req) => resolveRevisionOwner(req, {
    authEnabled: ctx.authEnabled,
    runtimeOwnerEmail: ctx.runtimeOwnerEmail,
  }),
  // A deployment is bound to its creator; admin crosses, legacy owner-less
  // deployments are reachable only by the cell owner (fail closed otherwise).
  isAdmin: (req) => (ctx.authEnabled ? ctx.isAdminUser?.(req.user ?? {}) === true : false),
  cellOwnerEmail: ctx.runtimeOwnerEmail ?? null,
  fingerprintOf: async (_deployment) => {
    try {
      const paths = targetPaths();
      const fp = fingerprintForCell({
        mcpPatchPath: paths.mcpPatch,
        skillsPatchPath: path.join(path.dirname(paths.presetsPatch), "skills.patch.yml"),
        presetDefs: catalogPresetDefinitions(),
        presetId: null,
        model: ctx.session?.model?.id ?? null,
        matrixVersion: String(process.env.DSH_MATRIX_VERSION ?? "") || null,
      });
      return fp?.bundle ?? null;
    } catch {
      return null;
    }
  },
});
// Focus overlay (add-focus-overlay): the 资源微调 panel's GET/PUT — same
// placement rule as the pack routes.
registerOverlayRoutes(ctx);
// Custom presets (add-custom-presets): the 自建预设 roster CRUD — same
// placement rule; rides the serialized runtime-mutation path like packs.
registerCustomPresetRoutes(ctx);
// Agent roster management (add-agent-roster-management): the hidden-role
// preference (a view filter over GET /api/catalog, never over dispatch) and
// the requester's own per-agent usage. No runtime mutation — a hide does not
// touch presets, so it needs no serialized restart path.
registerAgentRosterRoutes(ctx);
// 素材市场 · 插件页签 (unify-material-market: dsh-plugin-supply MODIFIED,
// plugin-supply-request ADDED): the curated catalogue read plus the 申请供应
// request row. The catalogue is operator-authored data; the roster comes from
// the live dsh inventory. A request writes one JSON row and never installs,
// downloads, or executes a plugin package — supply stays build-time only.
registerPluginSupplyRoutes(ctx);
// Pack marketplace MARKET plane (add-pack-marketplace): browse/publish/
// subscribe records. In the multi-cell gateway topology gateway/index.js
// serves these; a single-process deployment (fd-prod) has no gateway process,
// so the same module mounts here behind the feature flag — the mp-auth reuse
// pattern (gateway module imported verbatim). The auth gate above has already
// resolved req.user or answered 401 by the time these routes run; with auth
// off the requester is the machine owner (same semantics as requireAdmin and
// market visibility).
let packRegistry = null;
if (process.env.PACK_MARKETPLACE === "1") {
  packRegistry = createPackRegistry({ file: path.join(storeDir("data"), "packs.db") });
  // Late-binding seam for the cell routes registered above (they only capture
  // `ctx`): the uninstall route needs the deployment registry to know whether
  // this cell still holds a deployment of the pack before it revokes the
  // deployment's connector tokens (add-deployment-binding-grant 2.3).
  ctx.getPackRegistry = () => packRegistry;
  registerMarketPackRoutes(app, {
    registry: packRegistry,
    resolveUser: (req) =>
      req.user ??
      (ctx.authEnabled
        ? null
        : // E2E_USER_GROUPS is a test seam (agent-service-config e2e): the
          // auth-off machine owner can carry groups so creator-gated real
          // routes (publish) are reachable. Empty by default — production
          // identity never comes from here.
          { email: ctx.cellUserEmail || "owner@local", groups: String(process.env.E2E_USER_GROUPS || "").split(",").map((s) => s.trim()).filter(Boolean) }),
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "Authentication required" }),
    creatorGroups: (process.env.PACK_CREATOR_GROUPS || "creators")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  });
  // Manifest source for the cell-side install fetch when NO facet is
  // configured (pack-install-server-side-manifest): the market plane is
  // mounted in THIS process, so the install route resolves the version
  // through the registry's own visibility read — the same function the
  // /api/packs/:id/versions/:version route above serves. `admin: false` is
  // deliberate: this mount registers no admin group (the route above has the
  // same posture), so the fetch admits exactly who the listing admits. With
  // FACET_BASE_URL set (gateway topology) the install fetch goes to facet
  // over the shared proxy channel instead, and this injection stays unused.
  // Chat-mode catalog agent ids THIS deployment can select — the provisioning
  // action reads it to tell "this deployment has no such expert" (a shape) from
  // "the switch failed" (a fault). Same source the agent picker uses, so the two
  // faces can never disagree (add-team-building-first-run 1.5).
  ctx.catalogChatAgentIds = () => new Set(catalog.getChatAgentEntries().map((e) => e.id));
  ctx.localPackMarket = {
    getVersion: (packId, version, viewer) =>
      packRegistry.getVersionVisible(packId, version, viewer, { admin: false }),
    // Latest-version lookup for server-driven installs (intent-onboarding): the
    // provisioning action names a pack from the recipe, not a version. Composed
    // from the same registry primitives the market detail route uses, so
    // visibility (private ⇒ owner/admin only) answers identically.
    getLatest: (packId, viewer) => {
      const row = packRegistry.packRowPublic?.(packId);
      if (!row) return null;
      const subscriber = Boolean(viewer?.email && packRegistry.subscription?.(viewer.email, packId));
      const visible = packRegistry.visibleTo?.(
        { visibility: row.visibility, author_email: row.author_email },
        viewer,
        { admin: false },
      );
      if (!visible && !subscriber) return null;
      const detail = packRegistry.get?.(packId, { includeUnlisted: subscriber });
      if (!detail?.version || !detail?.manifest) return null;
      return { version: detail.version, manifest: detail.manifest, pricing: detail.pricing ?? null };
    },
    // 装前闸权益投影的本地证词源（add-market-revenue-share）：与远端
    // /api/packs/:id 的 purchased 同一个 store，只经 fetchMarketDetail 读。
    market: packRegistry.market ?? null,
    // sub2api 余额周期快照读（add-owner-cross-line-view 1.2）：聚合面按 email
    // 读最新快照——同一 registry 单元（同一 packs.db），单一真源零复制。
    billingSnapshots: (email, opts) => packRegistry.billingSnapshots(email, opts),
    // Name lookup for curated recipe references (intent-onboarding): the
    // recipe names a pack by its authored display name because ids are minted
    // randomly per deployment. Goes through the registry's own listing, so the
    // viewer's visibility rules (private ⇒ owner only) answer exactly as the
    // market surface does.
    // A renamed reference (spacing / `·` drift) keeps its distinctive tokens, so
    // the search term is the reference with separators folded — otherwise the
    // exact-name filter below would only ever see listings whose name is
    // already identical, and the normalization in matchPackListing could never
    // fire (add-team-building-first-run 1.2).
    findByName: (name, viewer) => {
      const term = String(name);
      const search = term.replace(/[·\s]+/g, " ").trim() || term;
      const listed = packRegistry.list?.({ search, pageSize: 50, viewer })?.packs ?? [];
      return listed
        .map((p) => ({ id: p.id, name: p.name }))
        .filter((p) => matchPackListing(term, [p]));
    },
  };
}
// Same-origin door to FACET-hosted read surfaces mounted from shared
// @platform/core views (abilities, dashboards, workbench specs, Tide console).
// In the hosted topology gateway/index.js proxies these directly; a single-
// process deployment (local dev / standalone) still needs the door or every
// shared page 404s against its own origin.
{
  const facetBase = (process.env.FACET_BASE_URL || "").replace(/\/+$/, "");
  const tideBase = (process.env.TIDE_BOARD_URL || "").replace(/\/+$/, "");
  if (facetBase || tideBase) {
    const proxyOpts = {
      resolveUser: (req) =>
        req.user ??
        (ctx.authEnabled ? null : { email: ctx.cellUserEmail || "owner@local", groups: [] }),
      token: process.env.FACET_INTERNAL_TOKEN || "",
    };
    if (facetBase) {
      // FACET_BASE_URL set = the hosted topology's source of truth: market,
      // vendor/market reads and the shared read surfaces all live in FACET.
      // Single-process dev mirrors that instead of half-mounting a local
      // marketplace next to a remote Ability/Tide plane.
      registerFacetProxy(app, { ...proxyOpts, base: facetBase });
    }
    if (tideBase && tideBase !== facetBase) {
      registerFacetHostedSurfaces(app, { ...proxyOpts, base: "", tideBase });
    }
  }
}
registerStaticAndFallback(ctx);
registerExternalServiceRoutes(ctx);

// dsh → WS event translation (attaches ctx.handleDshEvent + ctx.finishTurn).
attachDshEvents(ctx);
attachRuntimeBindings(ctx);
// Agent-session state machine (model/agent switching, session ops, commands).
attachAgentSession(ctx);
// Web-prompt arbiter (concurrent-chat-sessions): one open turn in the shared
// child at a time, queued otherwise. Must attach before the WS layer, which
// routes every prompt through ctx.dispatchTurn.
attachTurnDispatch(ctx);
// WebSocket upgrade gate + connection handler.
attachWebSocket(ctx);

// Dynamic cluster auto-termination (agent-cluster-platform)
startAutoTerminationJob(ctx);

// WeChat kf pull loop (add-wecom-kf-ingest). kf only keeps 3 days of messages, so a
// missing puller is a permanent gap, not a delay. Off unless KF_SYNC_ENABLED=1 and
// credentials are present; the db handle is opened lazily so an unused channel
// leaves no empty data/kf.db behind. Status face: /api/archive/kf/sync-status.
const kfSync = maybeStartKfSyncJob({ getDb: getKfDatabase });
ctx.kfSyncStatus = () => (kfSync ? kfSync.status() : { running: false, disabledReason: "未启动" });

// Demo sandbox only (openspec: mp-demo-sandbox): periodically wipe the shared
// conversation state so visitors never see each other's sessions. The timer
// never interrupts a streaming turn (wipeSandboxSessions skips while busy).
if (ctx.DEMO_SANDBOX) {
  const { wipeSandboxSessions } = await import("./server/sandbox.js");
  const everyMs = Math.max(60, ctx.DEMO_SANDBOX_WIPE_SECS) * 1000;
  const wipe = () =>
    wipeSandboxSessions({
      isStreaming: () => ctx.isStreaming,
      // Deliberately UNFILTERED (slim-session-list-feed): the demo sandbox must
      // wipe every prior session, automation ones included — a filtered view
      // here would leave them behind forever, which is the pile-up this wipe
      // exists to prevent.
      listSessions: () => chatHistory.listSessions(),
      deleteSession: (id) => chatHistory.deleteSession(id),
      startNewSession: () => ctx.startNewSession(),
      currentSessionId: () => chatHistory.currentSessionId(),
    })
      .then((r) => {
        if (r.wiped) console.log(`[sandbox] wiped ${r.wiped} session(s)${r.failed ? ` (${r.failed} failed)` : ""}`);
      })
      .catch((e) => console.warn(`[sandbox] session wipe failed: ${e.message}`));
  setInterval(wipe, everyMs).unref();
}

// ── Agent session ────────────────────────────────────────────────────────────

// Seed startup MCP configs into the extensions DB so the UI "Installed" tab
// shows them. INSERT OR IGNORE preserves user edits. Origins: mcp.json entries
// stay "user" (operator config); manifest mcpServers entries are pre-installed
// by the package ("bundled"). Manifest entries take
// locked/permissions from the permissions map ("mcp:<name>" → { allow, deny,
// locked }). Seeding lives here (not in bootstrap/first-run.js) because
// better-sqlite3 only loads under the Node that runs server.js — the Electron
// main process has a different ABI.
// ponytail: shared by the dsh bridge + extension REST routes (design D4 —
// host-side config sources unchanged); writeMcpPatch reads the DB but does not
// seed it, so the seeding must happen here before the patch is written.
function seedStartupMcpConfigs(mcpJsonServers) {
  if (!db.isDbReady()) return null;
  for (const [name, config] of Object.entries(mcpJsonServers)) {
    extensionStore.seedMcpServer({ name, config, enabled: true });
  }
  // Retire seeded rows the operator removed from the baseline (fix-trading-
  // pack-composition 3.2): the seed is INSERT OR IGNORE, so a baseline row
  // removal must be mirrored here or the retired row shadows every later
  // composition forever. Only seed-owned rows go (source "startup", origin
  // "user"); user-created and bundled rows are never touched.
  const retired = extensionStore.retireSeededRowsNotInBaseline(Object.keys(mcpJsonServers));
  for (const name of retired) console.log(`[mcp] retired seeded "${name}" — no longer in the operator baseline`);
  // Market-installed rows follow the catalog entry's endpoint (same change
  // 5.1): the install freezes configTemplate.url at install time, so a row
  // installed while the catalog advertised a dead endpoint keeps calling a 401
  // forever. Rewritten in place when the market entry moved; rows without the
  // market-install shape (no credentialRef) are never touched.
  //
  // The bridge snapshot lands ASYNC after initRegistryBridge (seedStartupMcp-
  // Configs runs BEFORE it, measured 2026-11-26: 924 vs 987), so the first pass
  // here sees an empty market — hence the promise returned for the caller to
  // re-run this once the first snapshot lands. The TTL keeps later edits fresh
  // through the same call in refreshHook.
  const syncMarket = () => {
    for (const moved of extensionStore.syncMarketRowUrls(getMarketEntries()?.mcpServers ?? [])) {
      console.log(`[mcp] market row "${moved.name}" follows the catalog endpoint (${moved.from} → ${moved.to})`);
    }
  };
  const sawMarket = (getMarketEntries()?.mcpServers ?? []).length > 0;
  syncMarket();
  const firstMarketSync = () => (sawMarket ? Promise.resolve() : refreshRegistry());
  // One program, one row (2026-11-09): the deployment baseline and the packaged
  // bundle name the actions bridge differently — `actions` in mcp.json,
  // `actions-mcp` in platform.bundle.json — and seeding keys on NAME, so a
  // hosted cell got both. Each dsh then spawned the script twice (~80Mi each),
  // the roster offered `propose_action` under two servers, and the bundle copy
  // carried no ACTIONS_MCP_PROPOSER_EMAIL: its proposals were stored with
  // proposer_email NULL, which the owner check (`userEmail === proposer`) can
  // never approve — a dead end. Skip a bundled entry whose program is already
  // seeded under another ENABLED name; an admin-disabled twin does not block it,
  // otherwise disabling `actions` would leave no path at all.
  const seededRows = extensionStore.listMcpServers();
  for (const [name, entry] of Object.entries(ctx.bundle.mcpServers)) {
    const { enabled = true, ...config } = entry;
    const twin = enabled ? extensionStore.findSameProgram(seededRows, config, { excludeName: name }) : null;
    if (twin) {
      // Skipping the seed is not enough: cells that predate this fix ALREADY
      // carry the duplicate row, and it is the row that spawns the second
      // process. Remove it — but only when the bundle owns it, so a row the
      // operator added by hand is never deleted on their behalf.
      const duplicate = extensionStore.getMcpServer(name);
      if (duplicate?.origin === "bundled") {
        extensionStore.removeMcpServer(name);
        const at = seededRows.findIndex((r) => r.name === name);
        if (at >= 0) seededRows.splice(at, 1);
        console.log(`[mcp] removed duplicate bundled "${name}" (same program as "${twin}")`);
      } else {
        console.log(`[mcp] bundled "${name}" is the same program as "${twin}"; skipping the duplicate`);
      }
      continue;
    }
    // The bundle owns its rows' config (command/args/envRefs drift across
    // releases); seeding alone is skip-if-exists, so a changed bundle would
    // leave a stale row shadowing it forever. Sync bundled-origin configs on
    // startup while preserving the admin's enable/disable choice.
    const existing = extensionStore.getMcpServer(name);
    if (existing?.origin === "bundled" && JSON.stringify(existing.config) !== JSON.stringify(config)) {
      extensionStore.updateMcpServer(name, { config });
    }
    extensionStore.seedMcpServer({
      name,
      config,
      enabled,
      origin: "bundled",
      ...ctx.splitPolicy(ctx.bundle.permissions[`mcp:${name}`]),
    });
    // Keep the view current: a later bundle entry must not re-seed the same
    // program under a third name.
    seededRows.push({ name, config, enabled });
  }
  return firstMarketSync();
}

// ── dsh runtime path ──────────────────────────────────────────────────────────
// Spawns the dsh subprocess via dsh-bridge.js and presents a minimal session
// shim to the WS handler/cron so the rest of server.js is runtime-agnostic.
// Task 2 fills handleDshEvent with the full dsh→WS event-translation map; for
// now it only emits `done` on turn completion (the 1.5 round-trip placeholder).
// Auditor tool faces, keyed by roster preset (harden-auditor-runtime-face 3.2).
// MODULE-LEVEL on purpose: both the cell boot writes (inside initDshAgent) and
// the per-post composition (`ctx.composeMemberMcpPatch`, which lives at module
// scope after boot) need it — a closure inside initDshAgent is invisible to the
// latter, which is exactly how the first ship silently lost the auditor
// sections: boot wrote them, then any other post's turn rewrote the doc
// without them.
//
// The tool-filter document's per-preset sections are what
// `applyMcpToolRestrict(agentCtx, presetId)` narrows the roster with, so an
// auditor must have a section or it falls back to the whole-home map — which
// is `{}` => zero filtering. Server-level trimming alone cannot cover this:
// `keepMemory: true` always keeps the fd-memory row, so `memory_write_page`
// has to be denied at the tool layer.
//
// Recomputed on every write so a newly created auditor post is picked up
// without a restart. Any failure yields {} — the pre-change document shape.
function computeAuditorFaces() {
  try {
    const members = getFleetDatabase().listAuditorMembers();
    const faces = auditorFacesByPreset(members, auditorMcpFace());
    // 可观测性（2026-11-18 真机踩到）：静默返回 {} 与「没有审计官」长得一模一样，
    // 收窄失效时无迹可查。这一行让两种情况可分辨——有审计官就必须看到它。
    console.log(
      `[dsh-profile] auditor faces: ${Object.keys(faces).length} preset(s) ` +
        `[${Object.keys(faces).join(", ") || "none"}] from ${members.length} auditor post(s)`,
    );
    return faces;
  } catch (e) {
    console.warn(`[dsh-profile] auditor faces unavailable (tool filter keeps its pre-change shape): ${e?.message || e}`);
    return {};
  }
}

async function initDshAgent() {
  // Wake accounting (openspec: copilot-wake-latency 4.3): everything from the
  // first profile read to a ready child is one "wake"; splitting it tells a
  // slow DISK/config apart from a slow spawn/handshake.
  const wakeStart = Date.now();
  ctx.wakeStart = wakeStart;
  // Sub-phase timing (copilot-cold-boot): the whole profile window was one
  // number; 41 servers measured 78s in it, so each writer names its own cost.
  const timed = async (label, fn) => {
    const startedAt = Date.now();
    const out = await fn();
    console.log(`[wake-sub] ${label} ${Date.now() - startedAt}ms`);
    return out;
  };
  const { DshBridge } = await import("./dsh-bridge.js");
  const { writeLlmProfile, writeMcpPatch, writeSkillsPatch, mcpStartupCore: mcpStartupCoreNames, mcpTieringEnabled, writePresetsPatch, writePermissionsPatch, writeToolSearchPatch, writeChartBindPatch, writeUserQuestionsPatch, writePluginSupplyPatch, writeSaveLibraryPatch, writeCostAttributionPatch, ensureCredentialsStore, ensureDshHome, buildScrubbedEnv, knownPresetIds, DEFAULT_AGENT_PRESET, readPatchAuthorizations, authorizationHeadersChanged, personaScopedSkillsEnabled, personaSkillDirs } = await import("./dsh-profile.js");

  // Scaffold $DSH_HOME if it is fresh — a hosted cell's per-user home always
  // is, and dsh refuses to boot a profile that was never materialized.
  ensureDshHome();

  // Hosted cells only: the spawner passes the cell's user, whose saved bindings
  // ARE this runtime's configuration. Empty in dev/desktop, where the shared
  // runtime keeps its global default and its overlay-apply path.
  const cellEmail = ctx.CLOUD_MODE ? String(process.env.CELL_USER_EMAIL || "") : "";
  const cellUser = cellEmail && db.isDbReady() ? cellEmail : "";

  // Write the dsh llm-adapter profile BEFORE spawning dsh so the runtime
  // loads the Volces routes at initialize. The generator's declared
  // list IS the dsh model list (no stock listModels RPC); server.js sources
  // the selector from it (Task 3.3). Empty list = dormant (Task 3.6).
  const { providers, models } = await timed("llm-profile", () => writeLlmProfile());
  ctx.dshModels = models;
  // Lane lookup for the model-lane breaker (fix-fleet-turn-attribution D2):
  // model id → the provider route that serves it → the lane fingerprint. The
  // breaker keys on THIS, so per-agent providers (already expressible in the
  // profile) each get their own circuit with zero semantic change.
  ctx.llmLaneForModel = buildLaneLookup(providers, models);
  // Effort declarations for the resolver (add-agent-config-dims): model id →
  // the levels it accepts. Kept out of fleet-model.js's own imports so that
  // module stays dependency-free and unit-testable.
  setEffortDeclarations(
    Object.fromEntries(models.filter((m) => m.reasoningEfforts?.length).map((m) => [m.id, m.reasoningEfforts])),
  );

  // Cold-boot overlap (2026-12-01): resolving the default route and probing
  // its lane is a bounded 10s NETWORK call. It used to run after every profile
  // write; started here it overlaps mcp-compose (~10s) and the skills/presets
  // writes, so the guard's 2-7s no longer sits on the wake critical path.
  const modelRoutePromise = (async () => {
    // Default model: in a cell the user's saved binding wins (it IS this
    // runtime's configuration); otherwise the persisted Models-page pointer,
    // else DEFAULT_MODEL env if declared, else the first declared model.
    let provider = "deepseek-official";
    let model = "deepseek-v4-flash";
    if (ctx.dshModels.length) {
      const llmProviders = await import("./llm-providers.js");
      const saved = llmProviders.getDefault();
      const bound = cellUser ? db.getUserModelBinding(cellUser) : null;
      // bound.provider may carry the legacy id (`volces`) on cells bound before
      // the rename; compare through the alias so the binding still resolves
      // (retire-volces-naming D2).
      const boundModel = bound && ctx.dshModels.find(
        (m) => m.id === bound.id && m.provider === llmProviders.canonicalProviderId(bound.provider),
      );
      let pick =
        boundModel ||
        (saved.modelId && ctx.dshModels.find((m) => m.id === saved.modelId)) ||
        (ctx.DEFAULT_MODEL && ctx.dshModels.find((m) => m.id === ctx.DEFAULT_MODEL)) ||
        ctx.dshModels[0];
      // Default-lane guard (add-editable-llm-route, design D5): probe the
      // resolved default before the bridge bakes it into initialize — a dark
      // lane here is the 2026-10-01 outage class (every new session fails its
      // first turn after the re-anchor). Cell bindings are personal choices and
      // stay unguarded in v1 (the open question in the design); every other
      // resolution source passes through. Bounded by the guard's TOTAL budget
      // (LLM_GUARD_TOTAL_BUDGET_MS, default 6s — not per-probe 10s × 4);
      // inconclusive probes keep the configured default.
      if (!boundModel) {
        try {
          const { guardDefaultLane } = await import("./server/llm-guard.js");
          const guardOutcome = await timed("llm-guard", () => guardDefaultLane(
            {
              dshModels: ctx.dshModels,
              defaultModel: { id: pick.id, provider: pick.provider, name: pick.name },
              broadcast: () => {},
            },
            { reason: "boot" }
          ));
          if (guardOutcome.action === "fell_back") {
            pick = ctx.dshModels.find((m) => m.id === guardOutcome.to) || pick;
          }
        } catch (err) {
          console.warn(`[llm-guard] boot probe skipped: ${err.message}`);
        }
      }
      // Self-heal a stored default the roster no longer carries (2026-12-01:
      // the global default pointed at a model the gateway stopped serving, so
      // every boot "kept the configured default" and the lane stayed dark).
      // Persisting the resolved pick keeps the Models page honest.
      if (saved.modelId && !ctx.dshModels.some((m) => m.id === saved.modelId)) {
        try {
          llmProviders.setDefault({ providerId: pick.provider, modelId: pick.id });
          console.log(`[dsh] stored default ${saved.modelId} is not in the roster; default is now ${pick.provider}/${pick.id}`);
        } catch (err) {
          console.warn(`[dsh] could not repair the stored default: ${err?.message || err}`);
        }
      }
      provider = pick.provider;
      model = pick.id;
      if (boundModel) console.log(`[dsh] cell binding: starting on ${provider}/${model}`);
      // Restore the persisted thinking level THROUGH THE GATE, never by reading a
      // key directly (fix-effort-is-per-model-not-per-provider): the level is a
      // property of one model, so the key is `llm.effort.<provider>.<model>`; the
      // legacy provider-wide key is a one-shot migration source that this call
      // also clears. Reading the route-wide key here is what used to restore
      // model A's level onto model B — the live "does not support reasoning
      // effort" failure. `declaredLevels` accepts both catalogue shapes.
      const restored = resolvePersistedEffort({
        provider,
        model,
        declaredEfforts: pick.reasoningEfforts,
        get: (k) => ctx.db.getPreference(k),
        set: (k, v) => ctx.db.setPreference(k, v),
      });
      ctx.currentEffort = restored.level;
      if (restored.migrated) {
        console.log(`[dsh] thinking level migrated to ${provider}/${model} addressing`);
      }
    } else {
      console.warn("[dsh] no LLM keys configured; chat non-functional (static + REST still served)");
    }
    return { provider, model };
  })();

  // Seed the dsh-credentials-local store from process.env (design D3) and build
  // a scrubbed child env so the file is the winning key-resolution layer.
  try { await timed("credentials-store", () => ensureCredentialsStore({ cellOwnerEmail: cellEmail || null })); } catch (e) { console.warn(`[dsh] credentials store init failed: ${e?.message || e}`); }
  const dshChildEnv = buildScrubbedEnv();

  // Seed startup MCP configs into the extensions DB so the UI "Installed" tab
  // shows them (source=startup). writeMcpPatch reads mcp.json directly for the
  // runtime patch but does NOT seed the DB — seeding is UI-only (Task 4.1).
  let dshMcpJson = {};
  try { dshMcpJson = JSON.parse(await readFile(MCP_CONFIG_PATH, "utf8")).mcpServers || {}; } catch {}
  ctx.firstMarketSync = seedStartupMcpConfigs(dshMcpJson);

  // The selected agent mode is a persisted user preference (agent.preset);
  // `standard` until a DB row exists. Validate it BEFORE the child spawns AND
  // before any patch is written: dsh resolves a session's preset at creation
  // (and a vertical-pack agent IS one of these presets), so a stale id — a
  // pack that left the catalog, a preset someone deleted — would fail every
  // new session. The patch writers also derive the resource scope from this
  // preset (add-pack-agent-scoping): a pack persona composes focused with no
  // user action, so a crash-stale full patch cannot survive a restart. A
  // correction is persisted so the picker agrees with the runtime.
  // ── First agent (first-agent-default) ──────────────────────────────────────
  // The account's default persona is the built-in STEWARD, not the generic
  // `standard` composition. It is seeded here (a custom preset, so no market
  // install) and resolved BEFORE any patch is written, because the writers
  // derive the tool/skill scope from this id.
  //
  // Resolution order is owned by resolveFirstAgent (server/family-manager.js):
  //   explicit pick → installed team-steward pack → built-in steward → standard
  // The `standard` row stays the composition ROOT (knownPresetIds seeds it) and
  // the last-resort fallback; it is no longer what a new account starts on.
  //
  // Two honesty rules from the old boot survive:
  //   - an unknown persisted id is still corrected (a departed pack must not
  //     fail every new session);
  //   - a deployment can opt out entirely (FIRST_AGENT=standard / off).
  const FIRST_AGENT_MODE = String(process.env.FIRST_AGENT || "steward").trim().toLowerCase();
  let stewardPreset = null;
  if (FIRST_AGENT_MODE !== "off" && process.env.FAMILY_MANAGER !== "0") {
    try {
      const { ensureHostSteward } = await import("./server/family-manager.js");
      stewardPreset = ensureHostSteward(ctx.db);
    } catch (e) {
      console.warn(`[dsh] steward seed failed: ${e?.message || e}`);
    }
  }
  const knownPresets = knownPresetIds();
  // First boot after seeding: the roster is built from the PERSISTED defs file,
  // so the freshly-seeded steward is not in it yet. APPEND its definition only
  // (ensurePresetDefinition) — the catalog is not initialized at this point, so
  // the replacing writer would prune every cloud-sourced preset for this boot.
  if (stewardPreset?.id && !knownPresets.has(stewardPreset.id)) {
    try {
      const { ensurePresetDefinition } = await import("./dsh-profile.js");
      const { changed } = ensurePresetDefinition({
        id: stewardPreset.id,
        name: stewardPreset.name,
        // The persona TEXT, not a summary: the definition is what the spawn-time
        // overlay composes, and the first child boots before the catalog refreshes
        // it. `customPreset` gets the custom-preset focus note appended.
        persona: stewardPreset.persona,
        customPreset: true,
      });
      knownPresets.add(stewardPreset.id);
      console.log(
        `[dsh] first agent definition ${changed ? "added to" : "already in"} the preset roster (${stewardPreset.id})`,
      );
    } catch (e) {
      console.warn(`[dsh] first agent roster sync failed (it may need one restart): ${e?.message || e}`);
    }
  }
  // An installed `team-steward` pack wins over the built-in row: it carries
  // skills the built-in row has no root for. Roster form of the id, because
  // that is the alphabet the preset registry accepts.
  const installedStewardId = ["team-steward"].find((id) => knownPresets.has(id)) ?? null;
  // What counts as an EXPLICIT pick (first-agent-default):
  //   - the `agent.preset.explicit` marker, written by a user switch;
  //   - a persisted preset other than `standard` that the BOOT did not write
  //     itself (`agent.preset.autoselected` records the boot's own choice, so a
  //     later `team-steward` install can still upgrade the default).
  // A persisted `standard` with no marker is the OLD automatic default, so it
  // migrates once to the steward instead of pinning the account to the plain
  // assistant forever. (Before this change every boot wrote `standard` here.)
  const markedExplicit = ctx.db.getPreference("agent.preset.explicit");
  const autoSelected = ctx.db.getPreference("agent.preset.autoselected");
  const legacyPreset = ctx.db.getPreference("agent.preset");
  const explicitPreset =
    markedExplicit && knownPresets.has(markedExplicit)
      ? markedExplicit
      : legacyPreset && legacyPreset !== DEFAULT_AGENT_PRESET && legacyPreset !== autoSelected
        ? legacyPreset
        : null;
  const { id: firstAgentId, source: firstAgentSource } = (
    await import("./server/family-manager.js")
  ).resolveFirstAgent({
    explicitPreset: FIRST_AGENT_MODE === "standard" ? legacyPreset : explicitPreset,
    builtinId: stewardPreset?.id ?? null,
    installedStewardId,
    standardId: DEFAULT_AGENT_PRESET,
    known: knownPresets,
  });
  const persistedPreset = firstAgentId;
  ctx.currentPreset = knownPresets.has(persistedPreset)
    ? persistedPreset
    : knownPresets.has(DEFAULT_AGENT_PRESET)
      ? DEFAULT_AGENT_PRESET
      : [...knownPresets][0] || DEFAULT_AGENT_PRESET;
  if (ctx.currentPreset !== legacyPreset) {
    ctx.db.setPreference("agent.preset", ctx.currentPreset);
    console.warn(
      `[dsh] first agent: ${ctx.currentPreset} (source=${firstAgentSource}` +
        `${legacyPreset && legacyPreset !== ctx.currentPreset ? `, replaced '${legacyPreset}'` : ""})`,
    );
  } else {
    console.log(`[dsh] first agent: ${ctx.currentPreset} (source=${firstAgentSource})`);
  }
  // Record the BOOT's own pick so the next boot can tell it from a user pick:
  // without this, the auto-selected steward reads back as an explicit choice
  // and a later `team-steward` install could never replace it. Only the
  // non-explicit sources are stamped; a user pick clears the stamp.
  try {
    if (firstAgentSource === "explicit") ctx.db.setPreference("agent.preset.autoselected", null);
    else ctx.db.setPreference("agent.preset.autoselected", ctx.currentPreset);
  } catch { /* a preference write failure must not block boot */ }
  // A pack agent selection is a preset choice, so the switcher's agent label
  // follows the preset across restarts instead of resetting to `local`.
  ctx.currentAgentId = ctx.catalogAgentForPreset?.(ctx.currentPreset) ?? "local";
  // `agent.preset.own` is the landing preset for the plain-assistant row
  // (`local`): the last NON-persona preset the account used. It is cleared, not
  // recomputed, when the first agent IS a persona (the steward) — `ownPreset()`
  // then falls back to the composition root, which is exactly what `local`
  // means. A stale value from a previous boot must not outlive its validity.
  if (ctx.currentPreset !== DEFAULT_AGENT_PRESET && firstAgentSource !== "explicit") {
    try {
      ctx.db.setPreference("agent.preset.own", null);
    } catch { /* a preference write failure must not block boot */ }
  }

  // Write the dsh-mcp-client patch overlay (one loader entry per MCP server
  // from mcp.json + DB). The bridge passes it via --patch;
  // null = no servers configured, flag omitted (Task 4.1/4.2).
  // In a cell the user's saved MCP availability is THE availability (there is
  // no shared runtime for it to be an overlay on), so it is folded into the
  // boot patch rather than left to apply on some later request.
  const cellMcpOverlay = cellUser ? db.getUserMcpBindings(cellUser) : null;
  // Role filtering for the boot patch: the owner's latest observed groups
  // (per-request identity leaves no boot-time state; the snapshot persists
  // it). Missing snapshot (first boot) ⇒ null ⇒ no filtering.
  const cellOwnerGroups = cellUser ? (await import("./server/owner-groups.js")).readOwnerGroups()?.groups ?? null : null;
  // The owner the profile is generated FOR: a cell's single user, or nobody
  // (auth off / shared runtime), where the registry-credential lookup falls
  // back to the machine owner key.
  ctx.runtimeOwnerEmail = cellUser || null;
  ctx.runtimeOwnerGroups = cellOwnerGroups;
  // Shared-knowledge audience ACL (fix-knowledge-search-audience-acl 1.1): the
  // library MCP child reads the caller's groups so restricted shared pages are
  // scoped like the REST face. Absent env (auth off / machine owner / first
  // boot before any group snapshot) = trusted internal caller, v1 whole-account.
  if (Array.isArray(cellOwnerGroups)) {
    process.env.LIBRARY_GROUPS = cellOwnerGroups.join(",");
    if (dshChildEnv) dshChildEnv.LIBRARY_GROUPS = process.env.LIBRARY_GROUPS;
  }
  // The effective availability the runtime composes with (truthful for the
  // preset-switch patch rewrite, which reproduces the boot profile).
  ctx.runtimeMcpOverlay = cellMcpOverlay || {};
  // Boot workspace (fix-agent-workspace): AGENT_WORKSPACE pin > persisted
  // current > process.cwd(). fd-prod's /app is root-owned and unwritable —
  // without a pin or a persisted switch every boot lands there and produced
  // files become unservable (/api/files and the resource save both key off
  // the runtime cwd). Rejections log loudly with the fallback actually used.
  const bootWorkspace = await timed("boot-workspace", () => resolveBootWorkspace({
    env: process.env,
    getPreference: db.isDbReady() ? (k) => db.getPreference(k) : null,
  }));
  for (const r of bootWorkspace.rejected) console.warn(`[workspace] ${r}; falling back`);
  console.log(`[workspace] boot workspace: ${bootWorkspace.path} (source=${bootWorkspace.source})`);

  // The supply catalog must be wired BEFORE the first profile write: the MCP
  // patch and the tool-description overlay both read it, and the overlay is
  // written by that same call — with the bridge initialised later (it used to
  // sit near the end of boot) the first composition of every cell carried an
  // empty brief set and nothing re-ran it. fetchImpl-independent and
  // idempotent; the module also arms the refresh timer here.
  initRegistryBridge({ broadcast: ctx.broadcast });
  // First snapshot is async (see seedStartupMcpConfigs): re-run the market-row
  // endpoint follow-up once it lands, in the background — boot never waits.
  ctx.firstMarketSync?.then(() => db.isDbReady() && extensionStore.syncMarketRowUrls(getMarketEntries()?.mcpServers ?? [])).catch(() => {});

  // Wake metrics (copilot-cold-boot D5): declared server count and, after the
  // runtime is up, how many HTTP servers were unreachable within the same
  // startup budget the runtime enforced. Child-side timeouts stay visible in the
  // cell log; this is the part the parent can observe honestly.
  // Stored on ctx: the log line lives in startDshRuntime (a different scope),
  // and a bare local here made that line throw ReferenceError at ready —
  // "agent init failed" for every cold cell (live 2026-12-01).
  ctx.wakeMcp = { declared: 0, unreachable: null };
  // Tiered startup (copilot-cold-boot D2): activation is serial (~1.5s/server),
  // so boot writes only the core set and the rest join by the existing MCP HMR
  // hot-swap once the runtime is ready. Requires hot-swap; with
  // PLATFORM_MCP_HOTSWAP=0 this stays off and the full patch is written at boot.
  // Tiering and hot-swap are DIFFERENT concerns and used to share one flag:
  // a boot that writes only the core set and defers the rest, versus whether a
  // later DB-driven add/remove hot-swaps or restarts the child.
  //
  // Production runs PLATFORM_MCP_HOTSWAP=0 (dsh 0.2.2 does not hot-apply
  // server-set changes, so mutations restart), and tying tiering to it meant
  // tiering NEVER ran in prod: all 39 servers were composed into the boot patch
  // and paid for in the handshake (`[wake] total=42377ms spawn+handshake=17652ms
  // mcp_declared=39 tiered=0`, measured 2026-12-03). The deferred write below
  // has a 3-attempt retry precisely because a swallowed failure there leaves the
  // non-core servers — it names fd-open-data-mcp — absent; that repair never ran.
  //
  // With hot-swap off the deferred servers cannot join by HMR, so the deferred
  // write is followed by a child restart: the human already has the workspace by
  // then, and the restart is the same path a mutation takes.
  const hotswapDisabled = process.env.PLATFORM_MCP_HOTSWAP === "0";
  // Tiering's deferred half is only deliverable through the HMR hot-swap; with
  // PLATFORM_MCP_HOTSWAP=0 a write-then-restart just re-enters the core-only
  // boot composition (live 2026-12-08: 27-entry patch, 11 servers registered).
  const tieredStartup = mcpTieringEnabled();
  // One cache for this boot's two compositions (dry-run + final write): they
  // share installed packs, briefs and bench scope, so the second pass must not
  // re-read them under contention (cut-cold-wake-latency B3).
  const composeCache = {};
  const dryMcp = await timed("mcp-compose", () => writeMcpPatch({ mcpOverlay: cellMcpOverlay, userGroups: cellOwnerGroups, ownerEmail: ctx.runtimeOwnerEmail, agentPreset: ctx.currentPreset, workspace: bootWorkspace.path, auditorFaces: computeAuditorFaces(), enrichmentEnabled: db.getPreference("tool.description.enrichment") !== "false", dryRun: true, composeCache }));
  // Stored on ctx: startDshRuntime is a different scope (same class of bug as
  // wakeMcp below — both were caught by `biome lint server.js`).
  let mcpEntries = dryMcp.entries;
  ctx.mcpEntries = mcpEntries;
  let mcpPatchPath = null;

  // Shared MCP satellites (share-mcp-satellites-per-cell 2.1): with a worker
  // pool this cell runs MORE than one dsh runtime, and every runtime used to
  // spawn its own copy of the cell's satellites (13 children, ≈450Mi calibrated
  // each). Start ONE host for the shareable servers, then re-write the patch so
  // each dsh generation attaches by url. TASK_WORKER_MAX=0 skips this entirely —
  // that is both the byte-identical path and the rollback face.
  try {
    const { ensureSatelliteHost } = await import("./server/mcp-satellite-wiring.js");
    // MCP 只做能力投递：主 cell 的共享 satellite host 在 tools/call 前把调用
    // 映射成 tool:<server>.<leaf> 交给统一 RBAC 内核；成员按建队编译的 RBAC
    // 裁决并落 fleet_rbac_decisions，人类账号沿用既有默认放行，未识别主体
    // 或读不到策略一律 fail-closed。MCP_SATELLITE_RBAC=0 可回滚到旧行为。
    let mcpRbac = null;
    if (String(process.env.MCP_SATELLITE_RBAC ?? "1") !== "0") {
      try {
        const [{ createMcpRbacAdapter, resolvePlatformMcpPrincipal }, { policiesFromMemberRbac }] = await Promise.all([
          import("./lib/rbac-mcp-adapter.js"),
          import("./lib/team-rbac.js"),
        ]);
        const fleetDbForRbac = getFleetDatabase();
        const humanId = String(process.env.CELL_USER_EMAIL || ctx.runtimeOwnerEmail || "owner@local")
          .trim()
          .toLowerCase();
        mcpRbac = createMcpRbacAdapter({
          // 凭证校验与 Facet HTTP / MCP adapter 同一套（lib/rbac-identity.js）：
          // 有效凭证优先不回落人类账号；无效凭证 fail-closed 不降级（见 resolvePlatformMcpPrincipal）。
          resolvePrincipal: (headers) => resolvePlatformMcpPrincipal(headers, { humanId }),
          resolvePolicies: ({ principal }) => {
            if (principal.kind === "user") {
              return [
                {
                  id: "human-account-default-allow",
                  principal,
                  resource: "tool:*",
                  actions: ["call"],
                  effect: "allow",
                  mode: "enforce",
                  note: "人类账号沿用平台既有登录/管理员鉴权（默认放行）",
                },
              ];
            }
            if (principal.kind === "agent") {
              const member = fleetDbForRbac.getMember(principal.id);
              if (!member || member.fleetId !== principal.teamId || !member.rbac) return [];
              return policiesFromMemberRbac({ principal, memberRbac: member.rbac });
            }
            return [];
          },
          defaultEffect: "deny",
          onDecision: ({ principal, record }) => {
            if (principal?.kind !== "agent" || !principal.teamId || !principal.id) return;
            fleetDbForRbac.appendRbacDecision({
              fleetId: principal.teamId,
              memberId: principal.id,
              record,
            });
          },
        });
      } catch (err) {
        console.warn(`[satellite-host] RBAC adapter unavailable, MCP enforcement fails closed: ${err?.message || err}`);
        mcpRbac = {
          resolvePrincipal: () => null,
          decide: () => ({ allowed: false, verdict: "default-deny", reason: "RBAC adapter 初始化失败（fail-closed）" }),
        };
      }
    }
    const started = await timed("satellite-host", () => ensureSatelliteHost({ ctx, awaitSatellites: false,
      entries: mcpEntries,
      sharedNames: dryMcp.shared,
      poolSize: process.env.TASK_WORKER_MAX,
      cellEmail: process.env.CELL_USER_EMAIL || ctx.runtimeOwnerEmail || null,
      rbac: mcpRbac,
    }));
    if (started.host && started.url) {
      process.env.MCP_SATELLITE_HOST_URL = started.url;
      process.env.MCP_SATELLITE_HOST_TOKEN = started.authToken;
    } else {
      console.log(`[satellite-host] not sharing satellite processes (${started.reason})`);
    }
  } catch (err) {
    // Fail-open: the patch keeps its stdio entries, exactly the pre-change shape.
    console.error(`[satellite-host] wiring failed, keeping per-dsh satellites: ${err?.message || err}`);
  }

  // ONE write per wake (copilot-cold-boot D3): the satellite host URL (if any)
  // is already in env, so this patch is the final shape. The old flow wrote a
  // pre-host version first and a post-host version second; their bytes differ
  // by construction, which is why profile reuse could never hit.
  const finalMcp = await timed("mcp-write", () => writeMcpPatch({ mcpOverlay: cellMcpOverlay, userGroups: cellOwnerGroups, ownerEmail: ctx.runtimeOwnerEmail, agentPreset: ctx.currentPreset, workspace: bootWorkspace.path, auditorFaces: computeAuditorFaces(), enrichmentEnabled: db.getPreference("tool.description.enrichment") !== "false", returnEntries: true, coreOnly: tieredStartup, composeCache }));
  mcpPatchPath = finalMcp.patchPath;
  mcpEntries = finalMcp.entries;
  ctx.mcpEntries = mcpEntries;
  ctx.wakeMcp.tiered = tieredStartup;
  ctx.wakeMcp.deferred = tieredStartup
    ? mcpEntries.filter((e) => !mcpStartupCoreNames().includes(e?.config?.serverName)).length
    : 0;

  // Write the skill-filesystem config override (customSkillDirs). The dir
  // list is the resource scope (add-pack-agent-scoping): the writer derives
  // it from the selected preset — focused lists the skills/ baseline plus the
  // pack root; full lists the user root plus every pack root. The
  // materialization dir is rebuilt from the DB first (design D2): DB skills
  // become <name>/SKILL.md files dsh-skill-filesystem Chokidar-watches, so
  // they hot-reload at runtime on CRUD (no restart). Pack rows land in their
  // per-pack root, which also migrates pre-scoping flat installs on this
  // boot (the DB is the durable store — no user action).
  try {
    const rebuildSkills = async () => {
    const { rebuildFromDb, writeSkill } = await import("./skill-materialize.js");
    if (db.isDbReady()) {
      const { failures } = rebuildFromDb(extensionStore.listCustomSkills);
      // Reconciliation pass: retry rows that failed the first write once,
      // then drop still-dirty rows from the materialized set (the DB remains
      // the durable store; the next CRUD or restart re-attempts them).
      if (failures.length) {
        const rows = extensionStore.listCustomSkills().filter((s) => failures.includes(s.name));
        const stillDirty = [];
        for (const s of rows) {
          try { if (!writeSkill(s)) stillDirty.push(s.name); }
          catch (e) { stillDirty.push(s.name); console.warn(`[skills] retry failed for "${s.name}": ${e.message}`); }
        }
        if (stillDirty.length) console.warn(`[skills] materialization still dirty after retry: ${stillDirty.join(", ")}`);
      }
    }
    };
    await timed("skills-materialize", rebuildSkills);
  } catch (e) {
    console.warn(`[skills] materialization dir unavailable: ${e?.message || e}`);
  }
  const skillsPatchPath = await timed("skills-patch", () => writeSkillsPatch({ agentPreset: ctx.currentPreset }));

  // Write the preset-roster patch overlay (agent-presets roster + preset
  // bridge plugin). Null = unresolvable shipped preset root; the bridge then
  // spawns without the overlay and the picker stays empty (graceful degrade).
  //
  // Scoped-skills mode (persona-live-via-scoped-skills, flag off by default):
  // each persona's skill roots move from the global skills face into its
  // preset's scoped skill row. Build the per-preset dir map here (deriveScope is
  // async) and hand it to the (sync) writer.
  let skillDirsByPreset = null;
  if (personaScopedSkillsEnabled()) {
    skillDirsByPreset = {};
    // One merged catalog for the whole roster: resolvePersona re-merges the
    // registry + installed packs + user presets on every call, so deriving
    // every known preset individually was O(n²) and dominated boot (139
    // presets, 6.5–6.9s profile). The snapshot is identical to each per-call
    // read at this point of boot.
    //
    // Measured 2026-12-03: this loop was the largest UNATTRIBUTED block of the
    // wake — `profile=24725ms` against 13.7s of named segments, with the loop
    // itself behind no `timed()`. It is now its own segment, and it reports the
    // counts that explain the number rather than just a duration.
    await timed("persona-skills", async () => {
      const catalogView = (await import("./catalog.js")).mergedView();
      const ids = knownPresetIds();
      for (const pid of ids) {
        try { skillDirsByPreset[pid] = await personaSkillDirs(pid, { catalogView }); }
        catch (e) { console.warn(`[dsh] scoped skills for ${pid} unavailable: ${e?.message || e}`); skillDirsByPreset[pid] = []; }
      }
      console.log(`[wake-sub] persona-skills detail: ${ids.length} preset(s), ${Object.values(skillDirsByPreset).filter((d) => d && d.length).length} with extra roots`);
    });
  }
  const presetsPatchPath = await timed("presets-patch", () => writePresetsPatch({ skillDirsByPreset }));
  // The permission-mode overlay swaps the bridge row to the subclass that
  // also serves permissions/list + permissions/set (add-permission-mode-
  // selector). Static; always written — an absent permission service inside
  // the child degrades to an empty roster (picker hidden, chat unaffected).
  const permissionsPatchPath = await timed("permissions-patch", () => writePermissionsPatch());
  // The tool-search overlay adds one read-only `tool_search` row
  // (add-tool-discovery-layer). Static; always written — its absence merely
  // removes the search tool, never breaks the runtime.
  const toolSearchPatchPath = writeToolSearchPatch();
  // The chart-bind overlay adds the read-only `chart_bind` row
  // (add-chart-data-binding). Static and always written — its absence merely
  // removes the declared channel, never the runtime.
  const chartBindPatchPath = writeChartBindPatch();
  // The user-questions overlay swaps the server row to the subclass that also
  // registers the ctx.userQuestions provider (add-user-questions, ADR-0012).
  // Static; always written — without it ask_user_question errors NO_PROVIDER.
  const userQuestionsPatchPath = writeUserQuestionsPatch();
  // The save-library overlay adds the `save_to_library` row
  // (add-save-to-library-tool). Static and always written — its absence merely
  // removes the model's explicit save channel, never the runtime.
  const saveLibraryPatchPath = writeSaveLibraryPatch();
  // The cost-attribution overlay puts the session identity on every model
  // request so the billing row can be tied to the turn that spent it.
  const costAttributionPatchPath = writeCostAttributionPatch();
  // The plugin-supply overlay swaps the server row to the subclass that also
  // serves plugins/list + plugins/set_enabled over the profile's pluginManager
  // service (add-dsh-plugin-supply). Static; always written — an absent service
  // degrades to an empty roster inside the bridge (Plugins section renders
  // "no bundles supplied", chat unaffected).
  const pluginSupplyPatchPath = writePluginSupplyPatch();

  const routedModel = await modelRoutePromise;
  let provider = routedModel.provider;
  let model = routedModel.model;

  // Worker-slot spawn inputs (worker-pool): workers are this exact construction
  // with a different agentPreset and a worker-local event pump (design D1).
  // Stashed BEFORE the bridge exists so a pre-bridge boot failure (the retry
  // ladder's `!ctx.dshBridge` branch) cannot leave the boot path dereferencing
  // undefined spawn params when TASK_WORKER_MAX>0.
  ctx.workerSpawnParams = {
    provider,
    model,
    cwd: bootWorkspace.path,
    mcpPatchPath,
    skillsPatchPath,
    presetsPatchPath,
    permissionsPatchPath,
    toolSearchPatchPath,
    chartBindPatchPath,
    userQuestionsPatchPath,
    pluginSupplyPatchPath,
    saveLibraryPatchPath,
    costAttributionPatchPath,
    env: dshChildEnv,
  };

  // keep-one-satellite-host-per-cell 4.3 — test-only one-shot dsh init fault.
  // This sits AFTER ensureSatelliteHost and BEFORE the bridge assignment, so the
  // boot retry ladder's `!ctx.dshBridge` branch re-enters initDshAgent (and the
  // singleton guard) instead of merely restarting an existing bridge. The flag
  // is default-off; DSH_INIT_FAIL_ONCE=1 makes the FIRST init throw once, then
  // disarms. Used to drill a real fail→retry without killing a dsh child.
  maybeFailDshInitOnce();

  ctx.dshSessionId = "platform-" + randomUUID();
  ctx.dshBridge = new DshBridge({
    provider,
    model,
    // Boot-restored thinking depth (add-agent-config-dims): the initialize
    // handshake is the only channel a no-model/set runtime has for it.
    effort: ctx.currentEffort ?? null,
    cwd: bootWorkspace.path,
    onEvent: ctx.handleDshEvent,
    mcpPatchPath,
    skillsPatchPath,
    presetsPatchPath,
    permissionsPatchPath,
    toolSearchPatchPath,
    chartBindPatchPath,
    userQuestionsPatchPath,
    pluginSupplyPatchPath,
    saveLibraryPatchPath,
    costAttributionPatchPath,
    agentPreset: ctx.currentPreset,
    env: dshChildEnv,
  });
  await startDshRuntime();
  if (tieredStartup) {
    // Deferred servers join via the same HMR hot-swap the connector REST lanes
    // use (mcp.patch.yml is watched). Off the critical path: the human already
    // has a workspace. Retry: this write is what puts the non-core servers
    // (fd-open-data-mcp, the data plane) BACK into the shared file after the
    // core-only boot write; a single swallowed failure would leave them absent
    // until the next unrelated mutation — exactly the observed flapping.
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const full = await writeMcpPatch({ mcpOverlay: cellMcpOverlay, userGroups: cellOwnerGroups, ownerEmail: ctx.runtimeOwnerEmail, agentPreset: ctx.currentPreset, workspace: bootWorkspace.path, auditorFaces: computeAuditorFaces(), enrichmentEnabled: db.getPreference("tool.description.enrichment") !== "false", returnEntries: true, deferredTier: true });
        if (hotswapDisabled) {
          // No HMR to pick the new bytes up, so the child must be rebuilt to
          // load the deferred servers. This is the same restart a mutation
          // takes; the human is already talking to a ready workspace.
          await timed("mcp-tier-restart", () => ctx.dshBridge.restart({ mcpPatchPath: full.patchPath }));
          console.log(`[mcp-tier] deferred ${ctx.wakeMcp.deferred} server(s) written and child restarted (${full.entries.length} total, hot-swap off)`);
          // The `unregistered_mcp` line above is measured on the CORE-ONLY
          // generation, before this deferred tier exists — it is not evidence
          // the deferred servers failed. This re-read, AFTER the restart, is the
          // real answer: did the deferred servers reach the model's roster?
          // (2026-12-04: the pre-deferred line listed 36 servers and was
          // mistaken for a registration failure.)
          try {
            const { byServer } = await ctx.dshBridge.toolRegistry();
            const { unregisteredServers } = await import("./lib/wake-metrics.js");
            const declaredNames = full.entries.map((e) => e?.config?.serverName).filter(Boolean);
            const missing = [...new Set(unregisteredServers(declaredNames, Object.keys(byServer ?? {})))];
            console.warn(`[wake] unregistered_after_tier=${missing.length}${missing.length ? ` :: ${missing.join(", ")}` : ""}`);
          } catch (err) {
            console.warn(`[wake] post-tier registry read failed: ${err?.message || err}`);
          }
        } else {
          console.log(`[mcp-tier] deferred ${ctx.wakeMcp.deferred} server(s) written for hot-swap (${full.entries.length} total)`);
        }
        break;
      } catch (err) {
        if (attempt === 3) console.error(`[mcp-tier] deferred full write failed after 3 attempts; non-core MCP servers stay absent: ${err?.message || err}`);
        else await new Promise((r) => setTimeout(r, 250 * attempt));
      }
    }
  }
  // MCP live-reload (design D1): the REST routes mutate the DB then call this to
  // rewrite mcp.patch.yml in place — cordis-plugin-include/hmr watches that file
  // (confirmed by source inspection; see design Open Question 1) and hot-swaps
  // dsh-mcp-client (disconnect/reconnect the affected server, no process restart).
  // Single-flight mutex + debounce serialize overlapping mutations; restart() is
  // the documented fallback (PLATFORM_MCP_HOTSWAP=0, or hot-swap never settles).
  const hotswapEnabled = !hotswapDisabled;
  const HOTSWAP_SETTLE_MS = Number(process.env.PLATFORM_MCP_HOTSWAP_SETTLE_MS || 800);
  // Deterministic credential delivery (add-line-credential-renewal D5, hardened
  // after the fleet-cell incident 2026-10-24 13:46): a renewed credential
  // landing mid-turn must not abort the streaming round, and a restart that
  // collides with one already in flight must RETRY — the incident lost the
  // delivery to a swallowed "dsh restart already in progress" and the child
  // served an expired token until the platform restarted. The controller owns
  // the decision (now / defer to the turn boundary / force past a cap) and
  // logs every branch; the drain hook is exposed for turn boundaries.
  const credentialDelivery = createCredentialDelivery({
    // Shared-child busy (fix-fleet-round-discipline D1): the web live turn
    // alone missed every collector-registered turn on the same child — a
    // credential landing mid-patrol judged the runtime idle and the restart
    // killed the round (production 2026-10-24: 3 of the 9 fleet-round losses).
    // cron/delegation turns register on taskTurnRegistry, bot-relay on
    // sessionCollectors; worker slots run their own bridges and stay out on
    // purpose. maxDeferredMs ≥ the shared child's longest round budget
    // (10min default) — a legal round must never be force-interrupted (D2).
    // The predicate itself lives in server/dsh-mcp-delivery.js (`sharedChildBusy`)
    // so the roster-repair restart below cannot drift from this one — a split
    // here already cost 3 of 9 fleet rounds on 2026-10-24.
    isStreaming: () => sharedChildBusy(ctx),
    restart: ({ mcpPatchPath }) => ctx.dshBridge.restart({ mcpPatchPath }),
    maxDeferredMs: 15 * 60 * 1000,
  });
  ctx.drainDeferredCredentialRestart = async () => {
    await credentialDelivery.drainIfIdle();
    // A roster repair deferred at install time (child busy) rides the same
    // turn boundary — otherwise `deferred: true` would be a promise with no
    // channel, the exact shape this change exists to end.
    await ctx.dshVerifyMcpRoster?.drainIfIdle?.();
  };
  // Pack installs (and any MCP mutation) must prove the child mounted the
  // servers the patch declares: live 2026-12-08 a pack install was green at the
  // DB/patch/preflight layers while the child's registry had none of the pack's
  // servers. Read the registry, restart once when idle, re-read bounded.
  ctx.dshVerifyMcpRoster = createMcpRosterVerifier({
    toolRegistry: (params) => ctx.dshBridge.toolRegistry(params ?? {}),
    restart: ({ mcpPatchPath } = {}) => ctx.dshBridge.restart({ mcpPatchPath }),
    // Same predicate as the credential restart: a collector-registered cron
    // round is a turn too, and a roster rebuild kills it just as dead.
    isBusy: () => sharedChildBusy(ctx),
    log: console,
  });
  // Every direct writeMcpPatch caller (cron park, worker slots, chat/session
  // restore, focus routes) composes through here so a stale child is reloaded
  // even when the file itself was reused unchanged. dshUpdateMcp keeps its
  // richer decision (credential diff, settle) and does not use this wrapper.
  ctx.composeMcpPatch = createStalePatchReloader({
    getPatchPath: () => ctx.dshBridge?.getMcpPatch?.() ?? null,
    getChildBytes: () => ctx.dshBridge?.getMcpPatchBytes?.() ?? null,
    readBytes: (p) => readFileSync(p, "utf8"),
    markDelivered: (bytes) => ctx.dshBridge?.markMcpPatchDelivered?.(bytes),
    hotswapEnabled: () => hotswapEnabled,
    deliver: (patchPath, opts) => credentialDelivery.onCredentialChange(patchPath, opts),
    isPending: () => credentialDelivery.pending,
  });
  ctx.dshUpdateMcp = (mcpOverlay, userGroups = null, ownerEmail = undefined) => {
    const update = async () => {
      // ownerEmail undefined = "keep whoever the runtime last served" (global
      // routes that do not act for a specific identity); explicit null = the
      // machine owner (auth off).
      if (ownerEmail !== undefined) ctx.runtimeOwnerEmail = ownerEmail;
      // Credential delivery (add-line-credential-renewal D5): snapshot the
      // Authorization headers the running child was spawned against BEFORE the
      // rewrite — the post-write diff separates "credential VALUE changed"
      // (restart: HMR does not deliver header-value changes, production
      // 2026-10-24) from "server SET changed" (HMR keeps working as before).
      const prevPatchPath = ctx.dshBridge?.getMcpPatch?.() ?? null;
      const prevAuth = prevPatchPath ? readPatchAuthorizations(prevPatchPath) : null;
      // Did THIS call change the file? HMR dedupes by content, so a write is
      // the only thing that makes cordis' watcher fire. An "unchanged" result
      // with a stale child (bytes below differ) is the silent-stall case: the
      // child was spawned with older bytes and no write ever refreshed them.
      let prevBytes = null;
      if (prevPatchPath) {
        try { prevBytes = readFileSync(prevPatchPath, "utf8"); } catch { /* no patch yet */ }
      }
      // The scope filter rides inside the writer keyed off the live preset,
      // so CRUD while focused (add/disable a server, a pack upgrade adding an
      // MCP ref) rewrites the patch focused — the focus survives every
      // mutation without extra bookkeeping (add-pack-agent-scoping D1).
      // `deferredTier: true` — dshUpdateMcp only ever runs on a live runtime
      // (credential renewal, CRUD, focus switches), so it is the deferred tier
      // by definition. Without it this rewrite put every remote entry back at
      // the 4s readiness budget, undoing the tier the deferred write had just
      // set: with 40 servers that left 21 permanently unable to register
      // (2026-12-03, fd-open-data-mcp among them).
      const patchPath = await writeMcpPatch({ mcpOverlay, userGroups, ownerEmail: ctx.runtimeOwnerEmail, agentPreset: ctx.currentPreset, workspace: ctx.dshBridge?.getCwd?.() ?? null, auditorFaces: computeAuditorFaces(), enrichmentEnabled: db.getPreference("tool.description.enrichment") !== "false", deferredTier: true });
      let currentBytes = null;
      if (patchPath) {
        try { currentBytes = readFileSync(patchPath, "utf8"); } catch { /* no patch */ }
      }
      const patchChanged = prevBytes !== currentBytes;
      const loadedBytes = ctx.dshBridge?.getMcpPatchBytes?.() ?? null;
      const childStale = Boolean(patchPath && loadedBytes !== currentBytes);
      const credentialChanged = Boolean(
        prevAuth && patchPath && authorizationHeadersChanged(prevAuth, readPatchAuthorizations(patchPath)),
      );
      const decision = mcpPatchDeliveryDecision({
        hotswapEnabled,
        patchPath,
        childPatchPath: ctx.dshBridge.getMcpPatch(),
        patchChanged,
        childStale,
        credentialChanged,
      });
      // HMR only reaches the child if it was spawned WITH this --patch (cordis
      // watches the file it loaded) AND that child has the current bytes. Path
      // equality alone is not enough: a child booted with older bytes whose
      // patch was later rewritten (and the watcher missed) stays stale forever
      // when every subsequent composition reuses the unchanged file.
      if (decision === "hotswap") {
        // A changed patch triggers the watcher; record the bytes the child will
        // hot-swap to so the NEXT unchanged composition does not look stale.
        if (patchChanged) ctx.dshBridge.markMcpPatchDelivered?.(currentBytes);
        // The patch file was rewritten atomically (temp+rename inside
        // writeMcpPatch); cordis' Chokidar watcher fires refresh() → dsh-mcp-client
        // hot-swaps. No RPC confirms the swap, so settle on a fixed delay — dsh's
        // own debounce is ~100ms; the server-side settle covers reconnect + initial
        // tools/list. ponytail: no confirmation signal exists in the dsh SDK
        // protocol; a settle delay is the simplest bound that lets "applying…" clear.
        await new Promise((r) => setTimeout(r, HOTSWAP_SETTLE_MS));
        return;
      }
      if (patchPath !== undefined) {
        if (credentialChanged || childStale) {
          // Credential VALUE changed OR the child is behind the file: the
          // delivery controller decides — restart now when idle, defer to the
          // turn boundary when a round is streaming (with a hard cap so a
          // wedged stream cannot hold the patch hostage). Never a bare
          // fire-and-forget restart.
          await credentialDelivery.onCredentialChange(patchPath, childStale && !credentialChanged ? { label: "stale patch reload" } : {});
          return;
        }
        // Snapshot-incomparable fallback (fix-wire-install-gate D2): no
        // previous patch to diff against (first patch on a child booted
        // before any server existed — e.g. the user's FIRST credential row)
        // means the diff could not rule a credential change out. Deliver
        // through the controller like every credential-shaped change: a bare
        // restart here collides with an in-flight restart and the collision
        // is swallowed by reapplyProfile's catch — production 2026-10-24,
        // twice, fixed only by a platform restart.
        if (!prevAuth) {
          await credentialDelivery.onCredentialChange(patchPath);
          return;
        }
        // Fallback: hot-swap disabled or no servers (empty patch). Restart re-spawns
        // the child with the new --patch; dsh persists sessions by id so the
        // conversation resumes from disk. Serialized behind mcpChain, so concurrent
        // mutations can't overlap-corrupt the restart. fix-fleet-round-discipline
        // D3: even this non-credential-shaped restart rides the delivery
        // controller — a bare restart here would interrupt an in-flight turn on
        // the shared child exactly like a credential one would.
        await credentialDelivery.onCredentialChange(patchPath, { label: "profile fallback" });
      }
    };
    // Profile application already owns the mutation lock. Running directly here
    // avoids queuing an MCP update behind itself while preserving one chain for
    // ordinary global and personal mutations.
    if (ctx.runtimeApplying?.()) return update();
    const run = ctx.runtimeMutationChain.then(update);
    ctx.runtimeMutationChain = run.then(() => {}, () => {});
    return run;
  };
  // ── Line credential renewal (add-line-credential-renewal D2/D3 wiring) ─────
  // The module owns the refresh grant; this is the only wiring point. Every
  // renewed credential re-applies the effective profile for its owner — the
  // Authorization diff above turns that into a deterministic restart (idle) or
  // a deferred one (mid-turn), so the next round runs on the fresh token with
  // no platform restart and no HMR trust anywhere in the unattended path.
  const reapplyRenewedCredential = (email) =>
    ctx.dshUpdateMcp?.(ctx.runtimeMcpOverlay ?? null, ctx.runtimeOwnerGroups ?? null, email);
  ctx.renewLineCredentialsForTurn = () =>
    lineTokenRenewal.renewDueCredentials({
      email: ctx.cellUserEmail || ctx.runtimeOwnerEmail || null,
      onRenewed: reapplyRenewedCredential,
    });
  lineCredentialsLib.setRefreshAttempt((opts) =>
    lineTokenRenewal.renewLineCredential({ ...opts, onRenewed: reapplyRenewedCredential }).then((r) => r.renewed),
  );
  lineTokenRenewal.startRenewalSweep({ onRenewed: reapplyRenewedCredential });
  // Skills-patch rewrite for pack install/uninstall (add-pack-agent-scoping):
  // a NEW or REMOVED pack root changes the watched-dir set (full mode lists
  // every pack root), and dir-set changes through the skills patch are
  // unverified dsh HMR behavior — so the rewrite rides a restart while the
  // runtime is idle (the same contract syncCatalogAgentPresets applies). A
  // focused runtime re-derives and keeps its own pack's root. Content changes
  // inside an already-listed root (an upgrade) stay on plain Chokidar
  // hot-reload; the idempotent rewrite costs nothing extra.
  ctx.dshUpdateSkills = async () => {
    const run = async () => {
      // Scoped-skills mode (persona-live-via-scoped-skills): each preset's
      // skill roots live in the PRESETS patch, and that map used to be built
      // only at boot. Installing/upgrading a pack then left the focused
      // persona with baseline-only skills until the whole process restarted
      // (measured 2026-11-30: pack v21 materialized 4 skills, DB showed v21,
      // yet customSkillDirs stayed /app/skills). Re-derive with the same
      // function boot uses before rewriting the patch, so a pack change takes
      // effect without a restart. A failed derivation keeps the old face and
      // says so instead of silently shrinking the skill surface.
      if (personaScopedSkillsEnabled()) {
        try {
          const map = {};
          // Same single-snapshot discipline as boot: one merge for the roster.
          const catalogView = (await import("./catalog.js")).mergedView();
          for (const pid of knownPresetIds()) {
            try {
              map[pid] = await personaSkillDirs(pid, { catalogView });
            } catch (e) {
              console.warn(`[dsh] scoped skills for ${pid} unavailable: ${e?.message || e}`);
              map[pid] = [];
            }
          }
          await writePresetsPatch({ skillDirsByPreset: map });
        } catch (e) {
          console.warn(`[dsh] scoped skills rebuild failed (keeping previous face): ${e?.message || e}`);
        }
      }
      await writeSkillsPatch({ agentPreset: ctx.currentPreset });
      // fix-fleet-round-discipline D3: the skills restart rides the delivery
      // controller too — the old `!ctx.isStreaming` gate missed collector-
      // registered turns the same way the MCP paths did (a pack install
      // during a patrol round killed it). patchPath stays undefined so the
      // restart keeps the child's existing MCP patch (restart's contract:
      // only a non-undefined mcpPatchPath overwrites the stored one).
      if (ctx.dshBridge?.isReady?.()) {
        await credentialDelivery.onCredentialChange(undefined, { label: "skills patch" });
      }
    };
    if (ctx.runtimeApplying?.()) return run();
    if (ctx.runExclusiveRuntimeMutation) return ctx.runExclusiveRuntimeMutation(run);
    return run();
  };
  // Session shim: dsh prompt resolves immediately with the message id; the
  // turn plays out as notifications. isStreaming is set here synchronously
  // (host-side streaming guard) so a concurrent prompt observes it.
  // model.id mirrors the broadcast shape (unprefixed id) so current_model on
  // connect matches what the selector sends (Task 3.4).
  // ponytail: dsh has no SessionManager; expose the minimum shape chat-history
  // needs (getSessionId/currentSessionId + no-op buildSessionContext) so the
  // sidebar reflects the live dsh session as current. recordMessage still
  // mirrors to SQLite; getSessionFile returns null (no JSONL under dsh).
  const dshSm = {
    getSessionId: () => ctx.dshSessionId,
    getSessionFile: () => null,
    buildSessionContext: () => ({ messages: [] }),
    newSession: () => { ctx.dshSessionId = "platform-" + randomUUID(); },
    setSessionId: (id) => { ctx.dshSessionId = id; },
    setSessionFile: () => {},
  };
chatHistory.setSessionManager(dshSm);
chatHistory.setDshBridge(ctx.dshBridge);
// Delete guard extension (concurrent-chat-sessions D7): a session with a turn
// in flight ANYWHERE, or a queued prompt, is undeletable — not just the
// session the global pointer happens to name.
chatHistory.setActivityProbe((id) => ({
  streaming: ctx.isStreamingFor?.(id) === true,
  queued: ctx.isQueuedFor?.(id) === true,
}));
  // Session rows record the preset selected when their first message lands,
  // so a resumed session's header label names the mode it started under.
  chatHistory.setPresetSource(() => ctx.currentPreset);
  // …and the runtime workspace they ran in, so the sidebar groups sessions
  // by workspace. Stamped once per session; later switches never re-group.
  chatHistory.setWorkspaceSource(() => ctx.listWorkspaces?.().current ?? null);
  ctx.session = {
    // `sid` is explicit (concurrent-chat-sessions D6): the dispatcher's run
    // closure resolves the target BEFORE any await, so a session switch while
    // doc refs expand can never re-attribute the turn to another session.
    prompt: async (text, sid = chatHistory.currentSessionId()) => {
      ctx.setStreaming(sid, true);
      const messageId = await ctx.dshBridge.prompt(sid, [{ type: "text", text }]);
      // Trace: the durable message id keys this turn's trace rows.
      ctx.turnStateFor(sid).currentTurnId = messageId;
      trace.bindTurn(messageId);
    },
    model: { id: model, provider },
    sessionManager: dshSm,
  };
  ctx.defaultModel = { id: model, provider, name: model };
  ctx.runtimeModel = { id: model, provider, name: model };
  // The boot-selected default (user binding → Models-page pointer →
  // DEFAULT_MODEL → first declared model, dark-lane guarded) is the stable
  // tail of the fleet post-model resolution chain (add-fleet-post-model).
  // Kept separately because defaultModel/runtimeModel are overwritten by every
  // runtime switch — the chain's "cell default" must not ride that drift.
  ctx.bootModel = { id: model, provider };
  console.log(`[dsh] runtime ready (provider=${provider} model=${model})`);
}

async function startDshRuntime() {
  const spawnStart = Date.now();
  ctx.wakeProfileMs = spawnStart - (ctx.wakeStart ?? spawnStart);
  await ctx.dshBridge.start();
  const total = Date.now() - (ctx.wakeStart ?? spawnStart);
  ctx.wakeTotalMs = total;
  ctx.wakeSpawnHandshakeMs = Date.now() - spawnStart;
  ctx.wakeAt = Date.now();
  // Recent wakes for the health face (last 20 totals/profile). A quantile over
  // a bounded ring is honest about "recent", unlike an all-time average.
  if (!ctx.wakeHistory) ctx.wakeHistory = [];
  ctx.wakeHistory.push({ at: ctx.wakeAt, totalMs: total, profileMs: ctx.wakeProfileMs ?? null });
  if (ctx.wakeHistory.length > 20) ctx.wakeHistory.shift();
  if (!ctx.wakeMcp) ctx.wakeMcp = { declared: 0, unreachable: null };
  const wakeMcp = ctx.wakeMcp;
  const mcpEntries = ctx.mcpEntries ?? [];
  wakeMcp.declared = Array.isArray(mcpEntries) ? mcpEntries.length : 0;
  let budget = 1500;
  let httpProbeOkNames = [];
  try {
    const { mcpStartupBudget } = await import("./dsh-profile.js");
    budget = mcpStartupBudget();
    const { probeHttpServersOnce } = await import("./mcp-preflight.js");
    // Reuse the probe fired by the boot write instead of opening a second
    // initialize session per server after the child is already up.
    const probed = await probeHttpServersOnce(mcpEntries, { timeoutMs: budget, concurrency: 4 });
    wakeMcp.unreachable = probed.filter((r) => r && r.state && r.state !== "ok").length;
    // Evidence that a server answered initialize: needed below to tell a
    // connected-but-zero-tool server from one that never connected at all.
    httpProbeOkNames = probed.filter((r) => r?.state === "ok" && r?.name).map((r) => r.name);
  } catch (err) {
    console.warn(`[wake] mcp metrics failed: ${err?.message || err}`);
  }
  const hosts = ctx.mcpSatelliteHosts ?? [];
  const liveCount = hosts.filter((h) => h && h.isStopping?.() !== true).length;
  ctx.wakeMcp = { ...wakeMcp, budget, timeoutCount: ctx.dshBridge?.startupTimeoutCount?.() ?? null, satelliteHosts: liveCount };
  console.log(
    formatWakeLine({
      totalMs: total,
      profileMs: ctx.wakeProfileMs,
      spawnHandshakeMs: ctx.wakeSpawnHandshakeMs,
      mcpReadyMs: ctx.wakeSpawnHandshakeMs,
      declared: wakeMcp.declared,
      unreachable: wakeMcp.unreachable,
      timeoutCount: ctx.wakeMcp.timeoutCount,
      budgetMs: budget,
      tiered: wakeMcp.tiered,
      deferred: wakeMcp.deferred,
    }),
  );
  // What the model actually got. `declared` is what the patch says; only the
  // child's roster says whether a server is USABLE, and on 2026-12-03 those two
  // disagreed for a day (a live-runtime rewrite put every budget back at 4s, so
  // fd-open-data-mcp was configured 40/40 and registered 0). A warning here is
  // the difference between "looks configured" and "the user cannot call it".
  // surface-mcp-declaration-drift: the same comparison now reaches the health
  // face. A failed registry read is surfaced as known=false, NEVER as an empty
  // diff — an empty diff read as "no drift" is exactly the false green this
  // change removes.
  const declaredNames = mcpEntries.map((e) => e?.config?.serverName).filter(Boolean);
  try {
    const { byServer } = await ctx.dshBridge.toolRegistry();
    // `byServer` keys are the servers that registered; `matches` is capped at
    // 200 tool names and cannot answer "which servers".
    const { unregisteredServers, formatUnregisteredLine, declarationDriftFace } = await import("./lib/wake-metrics.js");
    const missing = unregisteredServers(declaredNames, Object.keys(byServer ?? {}));
    if (missing.length) console.warn(formatUnregisteredLine(missing));
    // A declared-but-unregistered http entry whose preflight initialize said
    // `ok` is CONNECTED with zero tools (transport up, tool sync rolled back),
    // not absent. Keep those names out of the violation set; the probe exits 2
    // on them instead of crying wolf about a permanently-red drift.
    const connectedZeroToolNames = httpProbeOkNames.filter((n) => missing.includes(n));
    ctx.wakeMcp.declarationDrift = declarationDriftFace({
      declaredNames,
      registeredNames: Object.keys(byServer ?? {}),
      connectedZeroToolNames,
      known: true,
    });
  } catch (err) {
    console.warn(`[wake] registry read failed: ${err?.message || err}`);
    const { declarationDriftFace } = await import("./lib/wake-metrics.js");
    ctx.wakeMcp.declarationDrift = declarationDriftFace({ declaredNames, known: false });
  }
  // Warm the preset roster cache so the ready sync can answer list_presets
  // without a second bridge round-trip (best-effort: empty roster on failure).
  await ctx.getAgentPresets();
  // Same for the permission roster — the connect-time current_permission push
  // needs nothing, but the first list_permissions answer is then immediate.
  ctx.getPermissionPresets().catch(() => {});
}

// Boot failed — decide whether this shape is worth another try. A cold-start
// handshake that timed out under boot contention is "not now"; a route-
// exclusivity assertion or a missing `dsh` binary is "not ever" (see
// server/runtime-boot.js for the split and why unknown counts as permanent).
// The ladder is bounded and `DSH_BOOT_RETRY_MAX=0` disables it entirely, which
// restores the pre-change behavior (fail once, stay degraded) and serves as the
// rollback switch. `ctx.dshInitError` stays populated until a retry succeeds —
// /api/ready keeps answering 503 with the last error while degraded.
function scheduleDshRuntimeRetry(err) {
  const policy = resolveBootRetryPolicy();
  if (policy.max === 0 || !isTransientRuntimeInitError(err)) return;
  // Fixed three steps (design D4): flip, clear, sync. Guarded so the ladder and
  // the pre-check below can both call it without double-syncing clients.
  const flipReady = () => {
    // A successful start can flip ready itself before this runs (startDshRuntime
    // calls onDshReady, and the ladder's post-attempt isReady() then sees true).
    // In that order the old guard returned early and left dshInitError populated,
    // so /api/ready answered 200 with a failure that no longer existed
    // (2026-12-08 drill). Retire the last error unconditionally; the 503 body
    // keeps it only while the runtime is actually not ready.
    ctx.dshInitError = null;
    if (ctx.ready.dsh === true) return;
    ctx.ready.dsh = true;
    ctx.onDshReady?.();
  };
  // Success is the child's own readiness OR the flipped bit (after a fallback
  // full init the child is up before anything had a chance to flip the bit), and
  // observing readiness converges the bit — otherwise the ladder's early check
  // could finish on a healthy child while /api/ready still answered 503.
  const runtimeIsReady = () => {
    const ready = ctx.ready.dsh === true || ctx.dshBridge?.isReady?.() === true;
    if (ready) flipReady();
    return ready;
  };
  // A racing path can leave the child healthy before this call (a REST restart,
  // a fallback full init). Flip there and schedule nothing.
  if (runtimeIsReady()) return;
  ctx.dshBootRetry = scheduleRuntimeBootRetries({
    policy,
    // A failed boot may have died before the bridge existed at all (the dynamic
    // import or the patch writes happen above the tail), so fall back to a full
    // init when there is no bridge to re-start.
    attemptRuntime: async () => {
      if (!ctx.dshBridge) {
        await initDshAgent();
        return;
      }
      await startDshRuntime();
    },
    isReady: runtimeIsReady,
    // `onDshReady` only walks the connected clients calling syncReadyClient, so
    // it is safe at any time, including late boot.
    onReady: flipReady,
    // The ladder is spent — the handle no longer describes an attempt in flight.
    onGiveUp: () => {
      ctx.dshBootRetry = null;
    },
    log: (line) => console.log(line),
  });
}



// ── dsh install-matrix boot gate (add-dsh-matrix-lock, ADR-0007) ─────────────
// Runs BEFORE the port binds: a deployment whose installed dsh tree deviates
// from the frozen matrix (dsh-matrix/package-lock.json) fails AT STARTUP with
// a package-level diff, instead of mid-session with ERR_MODULE_NOT_FOUND. No
// install root present (dev machines, e2e scratch homes) skips silently;
// DSH_MATRIX_OVERRIDE=1 boots anyway with the report kept in the log.
{
  const matrixLock = process.env.DSH_MATRIX_LOCK
    || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "dsh-matrix/package-lock.json");
  const matrixRoot = process.env.DSH_MATRIX_INSTALL_ROOT || "/opt/dsh";
  const gate = matrixGate({ lockPath: matrixLock, installRoot: matrixRoot });
  if (gate.action === "fail") {
    console.error(gate.diff.report);
    console.error(`[dsh-matrix] refusing to start — installed tree deviates from the frozen matrix (DSH_MATRIX_OVERRIDE=1 to force)`);
    process.exit(1);
  } else if (gate.action === "override") {
    console.warn(`[dsh-matrix] DSH_MATRIX_OVERRIDE is set — booting despite deviations:`);
    console.warn(gate.diff.report);
  } else if (gate.action === "skip") {
    console.log(`[dsh-matrix] no install root at ${matrixRoot} — skipping dsh tree verification`);
  } else {
    console.log(`[dsh-matrix] install tree matches frozen matrix (${matrixRoot})`);
  }
}

// ── Start (listen-first) ─────────────────────────────────────────────────────
// The port listens IMMEDIATELY: static assets, /api/ready and non-agent
// endpoints answer while background init proceeds. Agent-dependent features
// (WS chat commands, /api/llm/*) answer an explicit initializing error until
// ctx.ready.dsh flips, then connected clients get the ready sync payload.
//
// BOOT INVARIANTS (deliberate ordering — see optimize-hot-paths design D1):
//   1. initChatHistory resolves the sessions store dir BEFORE initDshAgent
//      (the session shim reads it).
//   2. db.initDb opens BEFORE documents.initStore AND BEFORE
//      runLegacyMigrations.
//   3. documents.initStore and initDshAgent run CONCURRENTLY after (2) —
//      they share no state — but BOTH complete BEFORE migrate.
//   4. documents.initStore's restart reconciliation still runs BEFORE
//      migrate's legacy import (same relative order as the sequential boot).
//   5. migrate, catalog.initCatalog and cron.initCron run concurrently after
//      the dsh agent is ready (none can be prompted before then).
server.listen(PORT, HOST, () => {
  console.log(`Platform listening at http://${HOST}:${PORT} (agent init in background)`);
  // First-paint assets into the page cache before the first human arrives
  // (copilot-cold-boot D4). Idle-scheduled; failure only logs.
  const warm = () =>
    import("./lib/static-warm.js").then(({ warmStaticAssets }) =>
      warmStaticAssets(new URL("./web/dist", import.meta.url).pathname),
    ).catch(() => {});
  if (typeof setImmediate === "function") setImmediate(warm);
  else void warm();
});

await chatHistory.initChatHistory();
// Open the SQLite project database (chat, documents, index, preferences) before
// feature init. Degrades gracefully: if it cannot open, dbReady stays false and
// the server continues (chat in-memory, documents disabled).
await db.initDb();

// Bootstrap built-in entry packs (pack-declared-builtin-surfaces): `knowledge`
// is now pack-declared, so the default deployment must have its declaration
// installed or the nav would lose it. Installed when absent, and refreshed when the
// image's manifest differs from the stored row — the nav reads the stored manifest,
// so "installed once" left new surfaces invisible until a factory reset
// (refresh-builtin-pack-manifests-on-boot). An explicit uninstall writes
// `bootstrap.removed.<packId>` and this skips it forever after — an uninstall must
// not be undone by the next boot. Display-only: no service, no
// data (the fd-knowledge backend wires on its own below). `memory` and `zhiyu`
// graduated onto the same seam (graduate-memory-and-zhiyu-surfaces): their
// backends (the memory read face, gateway/zhiyu) also wire independently.
if (db.isDbReady()) {
  const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
  // Install when absent, refresh when the image's manifest differs from the stored
  // one (see server/builtin-pack-bootstrap.js for the tombstone/provenance rules).
  refreshBuiltinPacks({ db, appDir: APP_DIR });
  // 自带团队（主理人团队）与上面那三个「只声明入口」的包不同：它的五个岗位是
  // 真实人设，必须先经安装链落到 catalog，`POST /api/fleets/from-template` 的
  // `pack-preset` 目标才解析得到。只 upsert 安装行会得到一个「装上了但全员空缺」
  // 的团队页——那正是「只在展示层」的失败态，所以这里走 installPack 同一条链。
  await ensureBuiltinFleetPacks({ db, appDir: APP_DIR, installPack: installPackFromImage });
}

// Documents (local-extraction library) and the dsh agent both depend only on
// the db being open — run them concurrently.
const documentsInit = (async () => {
  if (!db.isDbReady()) return;
  await documents.initStore({ broadcast: ctx.broadcast });
  // Knowledge in-process switch (openspec: knowledge-standalone-deploy 2.1):
  // with PLATFORM_KNOWLEDGE_INPROC unset the standalone fd-knowledge
  // deployment owns the store — platform must neither rebuild its index nor
  // run the digest scheduler against the local copy (double-write risk).
  // Lazy imports keep knowledge-package.js host wiring off the default path.
  if (isKnowledgeInprocEnabled()) {
    try {
      const knowledge = await import("./knowledge-store.js");
      knowledge.rebuildIndex();
    } catch (err) {
      console.warn(`[knowledge] index rebuild skipped: ${err?.message || err}`);
    }
    const { startKnowledgeDigestScheduler } = await import("./knowledge-digest-scheduler.js");
    startKnowledgeDigestScheduler();
  }
})();
// Degrade, don't die: a failed agent init (e.g. the dsh binary missing in a
// packaged install) must not take down the listen-first server — static,
// auth, REST, and documents keep serving, and the status panel shows the
// runtime as not-ready with the init error (win-install-smoke 2026-10-08:
// `await Promise.all` used to crash the whole process on spawn dsh ENOENT).
// dshReadyOk gates the readiness flip below: the catch swallows the error so
// boot continues, but /api/ready must stay 503 for a degraded agent — an
// unconditional flip reported a dead runtime as ready (the deploy probes and
// win-install-smoke Phase B both key off that 200).
let dshReadyOk = false;
const dshInit = initDshAgent()
  .then(() => { dshReadyOk = true; })
  .catch((err) => {
    ctx.dshInitError = err?.message || String(err);
    // The stack is the whole diagnosis for init crashes (a TDZ like
    // "Cannot access 'bootWorkspace' before initialization" is a module-order
    // fault whose fix lives at the throwing frame) — the message alone left a
    // CI-only failure unfixable from logs (nonweb acceptance, 2026-10-28).
    console.error(`[dsh] agent init failed — server continues without the agent runtime: ${ctx.dshInitError}\n${err?.stack || "(no stack)"}`);
    // A transient boot failure is not a terminal state (2026-11-15: a 33.8s cold
    // handshake against a 30s budget left the cell degraded for 30 minutes with
    // nothing retrying). Schedule the bounded ladder; it flips the readiness bit
    // itself on success, so `dshReadyOk` stays false here and the flip below is
    // skipped. Permanent shapes and `DSH_BOOT_RETRY_MAX=0` schedule nothing.
    scheduleDshRuntimeRetry(err);
  });
await Promise.all([documentsInit, dshInit]);
await trace.initTrace();
startUsagePruneTimer();
// retain-chat-history 3.6: the session index is the one table that used to grow
// without bound; its sweep runs on the same daily rhythm as usage telemetry.
startChatRetentionTimer();
// Custody backup: daily, only after the customer enables it. dataDir is the cell
// root (PLATFORM_DATA_DIR is <root>/data).
startCustodyBackupTimer({
  db: ctx.db?.getDb?.() ?? ctx.db,
  cellId: process.env.CELL_ID || "local",
  dataDir: PLATFORM_DATA_DIR ? path.dirname(PLATFORM_DATA_DIR) : process.cwd(),
});

// Agent is live: flip readiness and sync any client that connected mid-boot.
// Only flipped when initDshAgent resolved — a degraded agent stays 503 and
// the chat surfaces report the runtime as unavailable.
if (dshReadyOk) {
  ctx.ready.dsh = true;
  ctx.onDshReady?.();
}

// Chat-platform bots. Starts after the bridge so a polled message never
// arrives before there is an agent to answer it; inert with no bots configured.
bots.initBots(ctx);

// Zhiyu IM bridge (add-zhiyu-im-bridge): bound bots route their group
// messages into rooms through the gateway; the outbound polled lane replays
// room answers back into IM, restarting cursor-safe. Inert off by default.
{
  const { createZhiyuImBridge } = await import("./server/zhiyu-im-bridge.js");
  const { registerZhiyuImBridgeRoutes } = await import("./server/routes/zhiyu-im-bridge.js");
  ctx.zhiyuImBridge = createZhiyuImBridge({ db: ctx.db });
  ctx.zhiyuImBridge.startOutbounds();
  registerZhiyuImBridgeRoutes(ctx);
}

// fd-bot transport heartbeat (adopt-fd-bot-transport 8.1). Only starts when the
// deployment actually points at a service, so a deployment that has never used
// fd-bot never logs about it. Three consecutive failed probes produce ONE
// stable-tagged alert per outage — the point is that "transport down" stops
// looking like "nobody is messaging the bot".
if (process.env.FD_BOT_URL) {
  const { createFdBotHeartbeat } = await import("./server/fd-bot-heartbeat.js");
  ctx.fdBotHeartbeat = createFdBotHeartbeat();
  ctx.fdBotHeartbeat.start();
}

// Per-tenant IM channel metering (self-serve-channel-onboarding 6.3). Samples
// fd-bot's cumulative counters and emits one `channel_usage` event per tenant
// per period to the Wanxing fleet ingest. Ships dark: no fd-bot or no
// FLEET_INGEST_URL/TOKEN (the common unconfigured deployment) starts nothing.
if (process.env.FD_BOT_URL && process.env.FLEET_INGEST_URL) {
  const { createChannelBilling } = await import("./server/channel-billing.js");
  ctx.channelBilling = createChannelBilling();
  ctx.channelBilling?.start();
}

// Cron turn executor: mounted before cron.initCron loads jobs, so a restored
// job that comes due immediately finds its runner attached.
attachCronRunner(ctx);

// Readiness retry ladder (2026-11-08): the runner re-enqueues a fleet round
// whose runtime was not ready (cold child, or a credential restart in flight)
// instead of recording `skipped` and losing the patrol. Wired here because it
// is the one place holding both the runner's ctx and the cron engine.
ctx.reenqueueFleetTurn = (id, delayMs) => cron.reenqueueJob(id, delayMs);

// Fleet post identity (enable-wire-content-fleet D2): the runner asks which
// post a persona is on duty for and prefixes its turn with the one-line
// identity. Same attribution the report lane uses; a persona holding no post,
// or several (ambiguous), yields null so the turn runs unchanged. Cluster
// posts are out of scope — the fan-out picks the member after this seam runs.
ctx.resolveFleetIdentity = (presetId, { turn } = {}) => fleetIdentityFor(getFleetDatabase(), presetId, { rosterPresetId, turn });

// Direct member identity for a preset, off the RUNNING task record
// (trim-mcp-injection-per-post 2.2). A cron fire carries `sourceTag`
// { fleetId, memberId } — authoritative, no scanning. The preset→member scan
// above returns null unless attribution is a unique "preset" match, and that
// is exactly why the member-patch branch (and the per-post MCP trimming inside
// it) never ran for fleet cron fires: the cell logged "injection surface: 34
// MCP server(s)" with no trim line and no member-* profile dir at all.
// Only `running`/`queued` records count, so a finished fire cannot leave a
// stale identity for the next chat turn on the same persona.
//
// FAIL-CLOSED on ambiguity (decision 2026-11-10, see
// reports/attribution-preset-source-trace.md §8): the same preset can be on the
// books twice (one persona holding posts in two fleets). Returning the first
// match would hand this round ANOTHER post's memberId, which flows into
// `memberTokenFor({ packId, memberId, … })` and lands in the private MCP
// patch's Authorization header — someone else's deployment token baked into
// this worker. Losing an identity is recoverable (caller falls back to the
// shared patch, the documented pre-change behavior); wearing another member's
// token is not. So >1 distinct pair ⇒ null, and the refusal is logged rather
// than silent. This is the SAME direction as resolveAttribution's `ambiguous`.
ctx.memberIdentityForPreset = (presetId) => {
  if (!presetId) return null;
  try {
    const { identity, candidates } = pickMemberIdentity(engine.allRecords(), presetId);
    if (identity) return identity;
    if (candidates.length > 1) {
      console.warn(
        `[member-patch] preset ${presetId} 命中 ${candidates.length} 个岗位（${describeCandidates(candidates)}）；` +
          `拒绝绑定身份，回落共享 patch（同名 preset 多岗时不在两者间猜）`,
      );
    }
  } catch { /* identity is best-effort; the scan fallback still runs */ }
  return null;
};

// Chat-lane team context (fix-external-team-chat-lane B1): a visitor chatting
// with a fleet persona gets the TRIMMED team roster (identity + members +
// dispatchable targets) so the persona can name its teammates and dispatch to
// them by title. Same server-side attribution as the identity above — no
// attribution ⇒ null ⇒ the prompt stays byte-identical.
ctx.resolveFleetChatContext = (presetId) => {
  try {
    return renderChatFleetContext(getFleetDatabase(), presetId, { rosterPresetId });
  } catch (err) {
    console.warn("[fleets] chat fleet context render failed:", err.message);
    return null;
  }
};

// Fleet post model (add-fleet-post-model D3): the persona turn path asks for
// this post's resolution plan (chain candidates + notices) right before the
// model normalization switch. Same attribution seam as the identity above;
// roster comes from the live model list, the chain tail from the boot default.
ctx.resolveFleetModel = async (presetId) => {
  try {
    let roster = null;
    if (typeof ctx.getAvailableModels === "function") {
      const models = await ctx.getAvailableModels();
      roster = Array.isArray(models) ? models.map((m) => m.id) : null;
    }
    return fleetModelFor(getFleetDatabase(), presetId, {
      rosterPresetId,
      roster,
      cellDefault: ctx.bootModel?.id ?? null,
      // 预算门注记（add-model-surface-budget-gate 2.3）：链上每跳问一次
      // daily/monthly 窗口；引擎关=probe 缺席=零注记（degrade-open）。
      budgetProbe: ctx.modelBudget ? (model) => ctx.modelBudget.checkBudget(model) : null,
    });
  } catch (e) {
    console.warn(`[fleets] post model resolution failed: ${e?.message || e}`);
    return null;
  }
};

// Fallback notices bridge (add-fleet-post-model D7): a persona turn records
// its selection-time fallback facts under the memberId; a report filed during
// that same turn picks them up as blockers (one-shot). Turns serialize on the
// shared runtime, so one entry per member is turn-accurate; a member that
// never reports leaves its notices in the log only — by design.
const fleetModelNotices = new Map();
ctx.recordFleetModelNotices = (memberId, notices) => {
  if (!memberId) return;
  if (Array.isArray(notices) && notices.length) fleetModelNotices.set(memberId, notices);
  else fleetModelNotices.delete(memberId);
};
ctx.takeFleetModelNotices = (memberId) => {
  const notices = fleetModelNotices.get(memberId) ?? [];
  fleetModelNotices.delete(memberId);
  return notices;
};

// Attribution fact bridge (fix-parked-preset-attribution D3): the report bridge
// resolves WHICH post a call belongs to, and the turn's event row is written
// AFTER it (at the turn's end). Stash the decision under the memberId so the
// recorder can land it as `detail.attribution` — one-shot, same discipline as
// the model notices above. Turns serialize on the shared runtime, so one entry
// per member is turn-accurate; a turn that filed no report leaves nothing.
const fleetAttributionFacts = new Map();
ctx.recordFleetAttribution = (memberId, fact) => {
  if (!memberId || !fact) return;
  fleetAttributionFacts.set(memberId, fact);
};
ctx.takeFleetAttribution = (memberId) => {
  const fact = fleetAttributionFacts.get(memberId) ?? null;
  fleetAttributionFacts.delete(memberId);
  return fact;
};

// Report-rejection bridge (fix-fleet-report-delivery 1.1): when the flood gate
// refuses a report, all the caller ever saw was a 429 in a tool result — the
// turn row said nothing, so the ledger read "this post produced no report"
// while the truth was "the server refused it". Live 2026-11-09 that mixed-up
// reading cost a full forensic detour (the post's honest three-slot payload was
// rejected whole and the empty row looked like a model failure). Same one-shot
// discipline as the attribution fact above: stash at refusal, land on the turn
// row when it ends.
const fleetReportRejections = new Map();
// Rolling window for the operator face (3.1/3.2): the stash above is one-shot
// per turn and vanishes when the turn row is written, so it cannot answer "is
// this post being refused repeatedly?" — that needs a window.
const fleetReportRejectionLog = [];
ctx.recordReportRejection = (memberId, fact) => {
  if (!memberId || !fact) return;
  fleetReportRejections.set(memberId, fact);
  try {
    recordRejection(fleetReportRejectionLog, { memberId, at: Date.now() });
  } catch { /* the count must never fail the refusal path */ }
};
// The stash is keyed by whatever identity the refusal path actually had:
//   • a FLOOD refusal happens after attribution succeeded ⇒ the member id;
//   • an ATTRIBUTION refusal happens BEFORE a member exists ⇒ the live preset.
// The recorder reads `job.sourceTag.memberId` (or the fleet origin) at turn end,
// which is the member id — so a preset-keyed refusal would never be taken and
// the whole point (making the refusal visible) would be lost. Hence take() tries
// the member id first, then the preset, and clears whichever it found.
ctx.takeReportRejection = (memberId, presetId = null) => {
  for (const key of [memberId, presetId]) {
    if (!key) continue;
    const fact = fleetReportRejections.get(key);
    if (fact) {
      fleetReportRejections.delete(key);
      return fact;
    }
  }
  return null;
};
// Read-side: prune on read as well as on write, so a post that stopped being
// refused ages out without a sweeper.
ctx.reportRejectionStats = ({ windowMs, now = Date.now() } = {}) => {
  try {
    prune(fleetReportRejectionLog, windowMs ? { now, windowMs } : { now });
    return summarizeRejections(fleetReportRejectionLog, windowMs ? { now, windowMs } : { now });
  } catch {
    return { total: 0, byMember: {} };
  }
};

// Flotilla session layer (openspec: flotilla-multi-device-session-layer).
// Built BEFORE the turn-claim store so the lease event listener can be wired
// into its emit callback at construction time (14.4①). Inert when
// FLOTILLA_ENABLED is off — openFlotillaStore returns null and
// ctx.flotillaLeaseListener stays null, so the legacy path is byte-identical.
ctx.flotillaObserve = createClaimSessionObserver({
  linkClaimSession,
  log: { warn: (m) => console.warn(m) },
});
ctx.flotillaTenantId = process.env.FLOTILLA_TENANT_ID || null;
ctx.flotillaCellId = process.env.FLOTILLA_CELL_ID || null;
const flotillaIdentityNotice = flotillaIdentityBootNotice(process.env);
if (flotillaIdentityNotice) console.warn(JSON.stringify(flotillaIdentityNotice));
ctx.flotillaLeaseListener = (() => {
  try {
    const fstore = openFlotillaStore({ env: process.env, observe: ctx.flotillaObserve });
    if (!fstore) return null;
    const flotilla = createFlotilla({ store: fstore });
    return createLeaseEventListener({
      lease: flotilla.lease,
      tenantId: ctx.flotillaTenantId,
      cellId: ctx.flotillaCellId,
      env: process.env,
    });
  } catch (e) {
    console.warn(`[flotilla] lease event listener unavailable: ${e?.message || e}`);
    return null;
  }
})();

// Turn claims (harden-agent-runtime-spine, agent-turn-claim): "this attempt
// exists" as a fact that outlives the process. Built on the SAME fleets.db
// handle the ledger writes, so a claim and its result row are always in the
// same file — a split there would make "the row exists but the claim does not"
// a possible state, and every read face would have to guess which one to trust.
//
// Degrade-open at CONSTRUCTION only: if the table cannot be created (a
// pre-migration file), the store is null and the ledger behaves exactly as it
// did before. A claim write failing LATER is not degrade-open — `begin` throws,
// which is the spec's "认领未落库 ⇒ 明确失败".
ctx.turnClaims = (() => {
  try {
    const store = createTurnClaimStore({ db: getFleetDatabase().db, emit: (ev) => { ctx.broadcast?.({ type: "fleet_claim", ...ev }); ctx.flotillaLeaseListener?.fire(ev); } });
    console.log(`[turn-claims] ready (heartbeat contract epoch ${contractEpochMs() ?? "unset"})`);
    return store;
  } catch (e) {
    console.warn(`[turn-claims] store unavailable — claims disabled: ${e?.message || e}`);
    return null;
  }
})();

// Run ledger (agent-fleet-runs): the execution instance behind the cockpit's
// live canvas and replay timeline. begin/end/settle are called from the
// cron-runner seam; dispatch (routes/fleets.js) and the handoff trigger below
// read it to stamp chain positions on the tasks they ignite. Hourly sweep ages
// closed headers and over-floor turn rows out (dual-condition retention).
//
// `fingerprintFor` is the cell-side configuration identity (runtime-fingerprint):
// read from the composed patches + skills roots the child boots on, NOT from
// the catalog entry (an entry drifts from the home that exists, and the drift
// is what the fingerprint is for). The ledger caches it per preset.
ctx.fleetTurnLedger = createFleetTurnLedger({
  db: getFleetDatabase(),
  claims: ctx.turnClaims,
  fingerprintFor: ({ presetId }) => {
    try {
      const paths = targetPaths();
      return fingerprintForCell({
        mcpPatchPath: paths.mcpPatch,
        // The skills patch is where `customSkillDirs` lives; the fingerprint
        // module reads the roots FROM it (one source — the file the child reads)
        // rather than re-deriving them here.
        skillsPatchPath: path.join(path.dirname(paths.presetsPatch), "skills.patch.yml"),
        presetDefs: catalogPresetDefinitions(),
        presetId,
        model: ctx.session?.model?.id ?? null,
        provider: null,
        effort: null,
        matrixVersion: String(process.env.DSH_MATRIX_VERSION ?? "") || null,
      });
    } catch (e) {
      console.warn(`[runtime-fingerprint] gather failed: ${e?.message || e}`);
      return null;
    }
  },
  broadcast: (msg) => ctx.broadcast(msg),
  engineRecords: () => engine.allRecords(),
  trace,
  rosterPresetId,
  // Interrupted-beat catch-up (add-rollout-gap-durability): a cron run the
  // pod roll killed consumed its cadence beat — the decision (same tolerance
  // rule as the boot downtime pass, same engine fire path) lives in one place
  // on the cron module.
  onInterruptedRun: ({ fleetId, memberId }) => cron.makeUpInterruptedBeat({ fleetId, memberId }),
  // Runtime verdict writeback (openspec bind-fleet-turn-to-bench-verdict): the
  // turn seam reports to the peer on its own, so a round's verdict fact no
  // longer depends on the agent remembering to call the tool. Skips whole when
  // the cell has no peer configured (desktop / local dev / no BENCH_URL).
  writeback: writebackTurnVerdict,
  // 回合产出引用 (bind-decision-verdict-ref-and-turn-artifacts §3): the seam knows
  // THIS round's tool calls, so the produced-file rule (the SAME one the mirror
  // path uses to capture files, `producedFilePaths`) yields the round's artifact
  // pointers deterministically — no race with the async resource-capture lane.
  // We ALSO fold in the resource library rows captured under the same session+
  // window, because a file may be captured there with a stable library id that a
  // successor can address; the dedupe keeps the union honest. Both reads are
  // bounded to the turn window; any hiccup degrades to an empty list (→ the
  // claim reads "本轮没有产出引用"), never a failed turn.
  artifactsForTurn: async ({ sessionId, sinceMs, toolBlocks }) => {
    const refs = new Set();
    try {
      const { producedFilePaths } = await import("./server/file-tool-paths-server.js");
      for (const block of Array.isArray(toolBlocks) ? toolBlocks : []) {
        if (!block || typeof block !== "object") continue;
        for (const p of producedFilePaths(block.name, block.args) ?? []) {
          if (p) refs.add(p);
        }
      }
    } catch { /* rule hiccup → the resource-library pass below still runs */ }
    try {
      const rows = (await resources.artifactsForSession({ sessionId, sinceMs, limit: 32 })) ?? [];
      for (const r of rows) if (r?.id != null) refs.add(r.filePath ? `${r.id} · ${r.filePath}` : String(r.id));
    } catch { /* resource-library hiccup → keep whatever the tool-block pass found */ }
    return [...refs];
  },
});

// Fleet working memory (add-zhiyu-team-memory 刀A): turn facts captured as
// L0/L1 pages into the owner's `f/<fleetId>` memory project over fd-memory's
// platform-seam — the SAME lane cluster shared memory uses. Degrade open
// everywhere: a capture failure is a counter, never a failed turn; an
// unavailable memory face is a missing fleetContext section, never a
// placeholder.
{
  const healthFlip = createHealthFlipTracker();
  let memoryClient = null;
  let memoryClientTried = false;
  const memoryFor = async () => {
    if (!memoryClientTried) {
      memoryClientTried = true;
      memoryClient = await fleetMemoryFor(process.env, ctx.cellUserEmail ?? null);
    }
    return memoryClient;
  };
  ctx.fleetMemoryCapture = createFleetMemoryCapture({ memory: { async writeFact(f) { const m = await memoryFor(); if (!m) throw new Error("fleet memory off"); await m.writeFact(f); }, async writeSharedPage(f) { const m = await memoryFor(); if (!m) throw new Error("fleet memory off"); await m.writeSharedPage(f); } } });
  // Fire-and-forget by default (most seam callers ignore the promise); the
  // boolean lets producers that care see a rejected kind (false) vs. a dedup
  // replay (null).
  ctx.captureFleetFact = (fleetId, memberId, kind, title, body) =>
    ctx.fleetMemoryCapture?.capture(fleetId, memberId, kind, title, body)?.catch?.(() => false);
  // Turn settle capture (the seam every member turn passes through): turn
  // outcome + health flips. Wrapped around recordFleetTurnEvent below.
  ctx.captureFleetTurnFact = (job, outcome, meta) => {
    try {
      const fleetId = job?.sourceTag?.fleetId ?? job?.origin?.fleet?.fleetId ?? null;
      const memberId = job?.sourceTag?.memberId ?? job?.origin?.fleet?.memberId ?? null;
      if (!fleetId || !memberId) return;
      // fix-fleet-memory-turn-title O10: the executors return { ok, ... } —
      // there is no `status` field on the outcome (shapeTurnOutcome is the one
      // that derives it). Reading `outcome?.status` here made every captured
      // turn page a "回合失败", including the successes (production: 9 pages,
      // 0 成功, while the ledger held 6 ok rows). Derive the same way the
      // recorder does, from `ok`/`skipped`.
      const status = outcome?.skipped === true ? "skipped" : outcome?.ok === true ? "ok" : "failed";
      // Turn fact anchor (add-fleet-memory-anchors D1): one header line binding
      // the memory page to the ledger row — "每一页记忆都知道自己是谁花的钱
      // 买的". Absent pieces stay blank (honest absence, never a 0).
      const m = outcome?.metering ?? {};
      const usage = outcome?.usage ?? {};
      const input = Number.isFinite(usage.input) ? usage.input : null;
      const output = Number.isFinite(usage.output) ? usage.output : null;
      const cached = Number.isFinite(usage.cacheReadTokens) ? usage.cacheReadTokens : null;
      const write = Number.isFinite(usage.cacheWriteTokens) ? usage.cacheWriteTokens : null;
      const billed = input != null ? input + (cached ?? 0) + (write ?? 0) : null;
      const anchor = `${[
        `[turn`,
        `turn_id=${meta?.ledgerTurn?.turnId ?? "-"}`,
        `run_id=${meta?.ledgerTurn?.runId ?? "-"}`,
        `carrier=${m.carrier ?? "-"}`,
        `model=${meta?.model ?? "-"}`,
        `tokens=${input ?? "-"}/${output ?? "-"}/${billed ?? "-"}`,
        `status=${status}`,
      ].join(" ")}]`;
      ctx.captureFleetFact(fleetId, memberId, "turn", `回合${status === "ok" ? "成功" : "失败"}`, `${anchor}\n${String(outcome?.text ?? outcome?.error ?? "").slice(0, 400)}`);
      if (healthFlip(fleetId, memberId, status)) {
        ctx.captureFleetFact(fleetId, memberId, "health", `状态迁移 → ${status}`, `岗位 ${memberId} 的执行状态从 ${status === "ok" ? "失败" : "成功"}迁回。`);
      }
    } catch { /* capture never surfaces into the turn path */ }
  };
  // The fleetContext memory section: the member ladder (add-member-knowledge-
  // profile) — own ∪ shared ∪ legacy f/ under one budget, gated by the
  // member's knowledge scope; null = section absent (degrade open).
  // Merge lever (optimize-yongyi-read-surfaces 6.3): when on, the SDK asks the
  // memory service for own+shared in ONE request instead of two — one root
  // read, one vector decode, one budget. Off by default and inert on an older
  // client: `mergeOwnShared` is simply ignored by a client that predates it, so
  // flipping this env var can never change behavior until the newer client is
  // installed. Keeping the lever off is also the rollback: the three-segment
  // path stays the default and stays tested.
  const mergeOwnShared = String(process.env.FD_MEMORY_DIGEST_MERGE_OWN_SHARED ?? "") === "1";
  // The member's memory-mount coordinate (align-fleet-member-memory-coordinate).
  // A fleet member's MCP mount writes under `d/<entry.packId>/<agentId>` (the
  // runner's memoryNamespaceFor), while the digest's own segment reads
  // `d/<fleetId>/<memberId>`. For an a2a member the mount is the remote
  // deployment's pack root; for a pack-declared persona the member row carries
  // pack_id + target_id. Resolve the mount side so the digest can read it too.
  // Changing the mount to the fleet root would require pushing fleet identity
  // into the remote agent and would break its deployment-scoped token, so the
  // invariant is closed on the read side instead (design's explicit fallback).
  ctx.memberMemoryMount = (memberId) => {
    if (!memberId) return null;
    try {
      const member = getFleetDatabase().getMember(memberId);
      return memberMountFrom({ member, agents: catalog.listAgents?.() ?? [] });
    } catch { /* coordinate is best-effort; the digest still renders */ }
    return null;
  };
  // Debug/health face: both sides named, no secrets (change 2.1).
  ctx.fleetMemoryCoordinate = (fleetId, memberId) =>
    describeFleetMemoryCoordinate({ fleetId, memberId, mount: ctx.memberMemoryMount(memberId) });
  // Read the member's mount root as a read-only extra segment. The mount token
  // is scoped to that member's own agent project — this never widens what one
  // member can see.
  const readMemberMountDigest = async (mount, query) => {
    const cfg = cellMemoryConfig(process.env);
    const owner = ctx.runtimeOwnerEmail ?? null;
    if (!cfg || !owner) return null;
    const tok = await memberTokenFor(cfg, { packId: mount.packId, memberId: mount.agentId, ownerEmail: owner });
    const u = new URL(`${cfg.url}/digest`);
    u.searchParams.set("project", mount.agentId);
    if (query) u.searchParams.set("q", query);
    u.searchParams.set("k", "5");
    u.searchParams.set("budget", "800");
    const res = await fetch(u, { headers: { authorization: `Bearer ${tok}` }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    const block = typeof json?.digest === "string" ? json.digest : (json?.block ?? "");
    return typeof block === "string" && block.trim() ? block : null;
  };
  // 逐岗记忆机制（us-tb-member-memory-choice A1）：声明了 store/read/write 的
  // 岗位按自己的 read.scope 精确读对应分区（own/shared/own+shared/person），
  // 不走旧读面「任何非 own+shared 都跳过自有分区」的模糊路径；任一段失败
  // 只丢那一段，绝不降级成更宽的范围。
  const readScopedProjectDigest = async (tok, project, query, budget) => {
    const cfg = cellMemoryConfig(process.env);
    if (!cfg) return null;
    const u = new URL(`${cfg.url}/digest`);
    if (project !== undefined) u.searchParams.set("project", project);
    if (query) u.searchParams.set("q", query);
    u.searchParams.set("k", "5");
    u.searchParams.set("budget", String(budget));
    const res = await fetch(u, { headers: { authorization: `Bearer ${tok}` }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    const block = typeof json?.digest === "string" ? json.digest : (json?.block ?? "");
    return typeof block === "string" && block.trim() ? block : null;
  };
  const readDeclaredMemberDigest = async (fleetId, memberId, ownerEmail, scope, query, budget = 800) => {
    const cfg = cellMemoryConfig(process.env);
    const owner = ctx.runtimeOwnerEmail ?? ownerEmail ?? null;
    if (!cfg || !owner) return null;
    if (scope === "person") {
      const tok = await personTokenFor(cfg, owner);
      const block = await readScopedProjectDigest(tok, undefined, query, budget);
      return block ? `【全库记忆】\n${block}` : null;
    }
    const tok = await memberTokenFor(cfg, { packId: fleetId, memberId, ownerEmail: owner });
    const projects = scope === "own"
      ? [{ source: "own", project: memberId }]
      : scope === "shared"
        ? [{ source: "shared", project: "shared" }]
        : [
            { source: "own", project: memberId },
            { source: "shared", project: "shared" },
          ];
    const labels = { own: "本岗位记忆", shared: "团队记忆" };
    const segments = [];
    for (const probe of projects) {
      try {
        const block = await readScopedProjectDigest(tok, probe.project, query, budget);
        if (block) segments.push(`【${labels[probe.source]}】\n${block}`);
      } catch { /* 单段缺席不阻塞整节 */ }
    }
    return segments.length ? segments.join("\n\n") : null;
  };
  ctx.fleetMemoryDigest = async (fleetId, memberTitle, memberId = null, scope = "own+shared") => {
    const m = await memoryFor();
    if (!m) return null;
    // 成员级记忆机制优先于上层 profile 的 scope（岗位自己声明的读写轴）。
    let memberOwnerEmail = null;
    if (memberId) {
      try {
        const memberRow = getFleetDatabase().getMember(memberId);
        const mech = resolveMemberMemoryMechanism(memberRow?.memory ?? null);
        if (!mech.legacy) {
          if (mech.invalid) return null;
          if (mech.readScope === "off") return null;
          try {
            memberOwnerEmail = getFleetDatabase().getFleet(fleetId)?.ownerEmail ?? null;
          } catch { /* owner fallback below */ }
          try {
            return await readDeclaredMemberDigest(
              fleetId,
              memberId,
              memberOwnerEmail,
              mech.readScope,
              memberTitle ?? "",
              Math.max(64, Math.min(800, mech.budget ?? 800)),
            );
          } catch {
            return null;
          }
        }
      } catch { /* 读不到成员行时回落既有读面 */ }
    }
    if (scope === "off") return null;
    const out = await m.readDigest(fleetId, memberId ?? memberTitle ?? "", memberTitle ?? "", {
      budget: 1200,
      scope,
      ...(mergeOwnShared ? { mergeOwnShared: true } : {}),
    });
    const base = typeof out?.block === "string" && out.block.trim() ? out.block : null;
    let mountBlock = null;
    if (scope === "own+shared" && memberId) {
      const mount = ctx.memberMemoryMount(memberId);
      if (mount && !(mount.packId === fleetId && mount.agentId === memberId)) {
        try {
          mountBlock = await readMemberMountDigest(mount, memberTitle ?? "");
        } catch { /* a missing mount read degrades the section, never the turn */ }
      }
    }
    if (!base && !mountBlock) return null;
    return [base, mountBlock && `【岗位记忆】\n${mountBlock}`].filter(Boolean).join("\n\n");
  };
}
// Settle backstop (agent-fleet-runs): the seam settles after each TURN, but a
// chained task can die at the ENGINE layer without ever entering the turn seam
// (schedule-side block, pre-execution failure) — its run's header would leak
// open forever. Every engine-terminal task carrying a chain re-runs settle;
// idempotent, and a no-op while anything of that run is genuinely in flight.
engine.addOnFinished((t) => {
  try {
    ctx.fleetTurnLedger?.settle(t?.origin?.fleet?.chain?.runId ?? null, { excludeTaskId: t?.id ?? null });
  } catch { /* the engine hook must never throw into the lifecycle */ }
});
// Run-ledger hygiene: prune ages closed headers and over-floor turn rows out;
// reclaimOrphanRuns closes headers whose turn never wrote a row (a pod roll
// mid-turn leaves one, and no future engine event can ever settle it —
// add-cockpit-run-reclaim). Both run at boot and hourly: boot catches what the
// previous process leaked, since the leak predates this process's listeners.
const sweepRuns = () => {
  try {
    const swept = getFleetDatabase().pruneRuns();
    if (swept.orphans) console.warn(`[fleet-runs] reclaimed ${swept.orphans} orphan open run(s)`);
    // Leaked headers: a turn whose row landed but whose settle never ran
    // (the settle backstop is in-memory; a pod roll in between leaves the
    // header open forever). The ledger knows whether a run is still working.
    const settled = ctx.fleetTurnLedger?.sweepOpenRuns?.() ?? 0;
    if (settled) console.warn(`[fleet-runs] settled ${settled} leaked open run header(s)`);
    // Claim lanes (agent-turn-claim): lapsed attempts close as
    // lease_expired — "interrupted, re-runnable", never "failed". The sweep is
    // the ONLY place expiry becomes a fact, so it runs on the same tick as the
    // header sweep rather than on a timer of its own.
    const lapsed = ctx.fleetTurnLedger?.sweepClaims?.() ?? [];
    if (lapsed.length) console.warn(`[turn-claims] closed ${lapsed.length} lapsed attempt(s) as lease_expired`);
  } catch (e) {
    console.warn(`[fleet-runs] sweep failed: ${e?.message || e}`);
  }
};
sweepRuns();
setInterval(sweepRuns, 60 * 60 * 1000).unref();

// Claim heartbeats run far more often than the sweeper: the lease is 3× one
// heartbeat, so a stale beat must not wait an hour to be corrected. This is the
// ledger's own beat (the one-write-point rule — beats ride the handles the
// lanes already registered). `.unref()` so a CLI import of server.js can exit.
setInterval(() => {
  try {
    ctx.fleetTurnLedger?.heartbeat?.();
  } catch (e) {
    console.warn(`[turn-claims] heartbeat tick failed: ${e?.message || e}`);
  }
}, Math.max(5_000, Math.floor(Number(process.env.TURN_CLAIM_HEARTBEAT_MS) || 30_000) / 2)).unref();

// ── Broadcast pull loop (add-broadcast-and-notification-inbox 2.2/2.3) ──────
// The cell's half of broadcast: pull what the center recorded, keep the rows
// addressed to THIS owner, and report delivery back. Pull rather than push is
// design D3 (the center knows no node addresses), so this is the only place a
// broadcast becomes a row the recipient can see.
//
// Runs once at boot and then on a timer, for the same reason the fleet digest
// does: a cell is started on demand and may not live through a long interval,
// so a timer-only loop would silently never run on a busy deployment.
//
// Inert everywhere it cannot work — no cloud mode or no owner identity (dev,
// desktop, single-tenant) are normal states, not errors.
if (ctx.CLOUD_MODE && ctx.cellUserEmail && db.isDbReady()) {
  // The wake hook (design D4 / P5). `createManualTask` is the platform's
  // existing manual-turn entry — the same one the delegation front-end and the
  // decision-delivery lane use — so a broadcast wake is not a new trigger path,
  // just a new reason to call the existing one. It requires a runnable post:
  // when this cell's owner has none, the wake is honestly skipped (the owner
  // still sees the notification) rather than inventing a target.
  const wakeBroadcast = async ({ mode, broadcasts }) => {
    const ownerEmail = String(ctx.cellUserEmail).trim().toLowerCase();
    const counts = broadcasts.reduce((n, b) => n + (b.hitCount || 0), 0);
    const fleetDb = getFleetDatabase();
    let target = null;
    for (const fleet of fleetDb.listFleets({ ownerEmail })) {
      for (const member of fleetDb.listMembers(fleet.id)) {
        if (member.targetKind === "persona" || member.targetKind === "a2a") {
          target = { fleet, member };
          break;
        }
      }
      if (target) break;
    }
    if (!target) {
      console.warn(`[broadcast] wake skipped: no runnable post for ${ownerEmail} (${broadcasts.length} broadcast(s) left in the inbox)`);
      return;
    }
    const titles = broadcasts.map((b) => b.title || "(无标题)").slice(0, 5).join("、");
    const prompt =
      mode === "immediate"
        ? `【广播通知】你有 ${broadcasts.length} 条新通知（命中 ${counts} 人次）：${titles}。` +
          "先调 notify_inbox_list 看内容，再决定是否逐条处理；没有 action 的通知只需知悉。"
        : `【广播通知】你有 ${broadcasts.length} 条新通知（命中 ${counts} 人次）：${titles}。` +
          "合并为一回合处理：先调 notify_inbox_list，再一次性处理完。";
    engine.createManualTask({
      prompt,
      ...(target.member.targetKind === "a2a"
        ? { agent: target.member.targetId }
        : { persona: rosterPresetId(target.member.targetId) }),
      sessionTitle: `广播 · ${broadcasts.length} 条通知`,
      origin: { fleet: { fleetId: target.fleet.id, memberId: target.member.id } },
    });
  };

  const broadcastPuller = createBroadcastPuller({
    // The raw better-sqlite3 handle: the pull loop writes rows, and the db
    // MODULE (ctx.db) is a function namespace, not a handle. Null when the db
    // failed to open — the loop is then skipped rather than throwing at boot.
    db: db.isDbReady() ? db.getDb() : null,
    // The same derivation the gateway uses for the cell directory name, so a
    // receipt lands on the right row.
    cellId: cellSourceFor({ email: ctx.cellUserEmail }).slice("cell:".length),
    ownerEmail: ctx.cellUserEmail,
    gatewayBase: () => process.env.GATEWAY_INTERNAL_URL || `http://127.0.0.1:${process.env.GATEWAY_PORT || 3080}`,
    gatewaySecret: () => process.env.CELL_GATEWAY_SECRET || "",
    wake: wakeBroadcast,
    channels: {
      // Email (P4). Unconfigured is the common state — the inbox still gets the
      // notice, and reporting "not configured" is the honest answer (task 4.1b).
      // External IM (Mattermost) was retired; email is now the only external
      // channel. NOTIFY_EMAIL=off still stops it; =on/unset keeps it enabled.
      // Read per delivery so flipping the switch needs no restart.
      email: async ({ to, subject, body }) => {
        const mode = String(process.env.NOTIFY_EMAIL ?? "").trim().toLowerCase();
        if (["off", "0", "false", "no"].includes(mode)) return { sent: false, skipped: true };
        const config = smtpConfigFromEnv(process.env);
        if (!config.configured) return { sent: false, skipped: true };
        await sendMail({ to, subject, body }, config);
        return { sent: true };
      },
    },
  });
  const broadcastTick = () => {
    void broadcastPuller.pullOnce().catch((e) => console.warn(`[broadcast] pull tick failed: ${e?.message || e}`));
  };
  broadcastTick();
  setInterval(broadcastTick, Math.max(10_000, Number(process.env.BROADCAST_PULL_MS) || 60_000)).unref();
}

// Turn result events (add-fleet-turn-events D1/D2): the cron-runner seam calls
// this after every member turn; recordTurnEvent resolves attribution
// (sourceTag → origin.fleet → persona scan) and appends the event, returning
// null for non-fleet turns. When the seam opened a ledger handle for the turn
// the ledger's end() writes the row instead (same recorder underneath, plus
// turnId/runId/chain/trace key and the fleet_turn_ended broadcast). Degrade
// open here too — the warn is the whole blast radius.
ctx.recordFleetTurnEvent = (job, outcome, meta) => {
  try {
    ctx.captureFleetTurnFact?.(job, outcome, meta);
    // Attribution fact (fix-parked-preset-attribution D3): a report filed
    // during this turn stashed HOW it was attributed; land it on the turn row
    // as detail.attribution so "which post did this call belong to" is readable
    // from the ledger instead of inferred from logs. Keyed by memberId (turns
    // serialize on the shared runtime ⇒ one entry per member is turn-accurate);
    // a turn that filed no report leaves the detail byte-for-byte unchanged.
    const memberId = job?.sourceTag?.memberId ?? job?.origin?.fleet?.memberId ?? null;
    const attributionFact = memberId ? ctx.takeFleetAttribution?.(memberId) ?? null : null;
    // Report rejection rides the same row (fix-fleet-report-delivery 1.1): a
    // refused report is a fact ABOUT this turn, and the ledger must carry it —
    // otherwise "no report landed" and "the server dropped it" look identical.
    // The preset is passed as the fallback key: an ATTRIBUTION refusal has no
    // member id to stash under (see takeReportRejection), and without this the
    // 2026-11-10 bet-post refusals stayed invisible.
    const reportRejection = ctx.takeReportRejection?.(memberId, job?.preset ?? null) ?? null;
    // 回合的上下文占用（rotate-cron-session-on-context-pressure 1.1；这块在
    // 44d551270「feat(first-run)」里被误删，2026-11-20 从 80e660335 恢复）。
    // 每请求 prompt 高水位对窗口的占比（高水位缺席才退回 usage 之和，`basis`
    // 写明用的是哪个），与 task history 行的 contextUsage 由**同一个函数**
    // （`engine.sessionPressure`）算出，两处读数因此永远对得上。什么都没报的
    // 回合不写（诚实缺席，不补 0）。
    // 分母与 task history 行**同一个来源**（运行时上报的窗口，缺了才退回常量）：
    // 两处各解一次就会出现「读面按 1M 报、历史行按 128k 报」这种无人能判的分歧。
    const reportedWindow = engine.reportedContextWindow?.(outcome) ?? null;
    const contextUsage = engine.sessionPressure?.(outcome?.usage, {
      promptTokens: engine.promptHighWater?.(outcome) ?? null,
      ...(reportedWindow != null ? { window: reportedWindow } : {}),
    }) ?? null;
    const detailFacts = {
      ...(attributionFact ? { attribution: attributionFact } : {}),
      ...(reportRejection ? { reportRejected: reportRejection } : {}),
      ...(contextUsage ? { contextUsage } : {}),
    };
    const shapedOutcome = Object.keys(detailFacts).length
      ? {
          ...outcome,
          detail: {
            ...(outcome?.detail && typeof outcome.detail === "object" ? outcome.detail : {}),
            ...detailFacts,
          },
        }
      : outcome;
    if (meta?.ledgerTurn) return ctx.fleetTurnLedger.end(job, meta.ledgerTurn, shapedOutcome, meta);
    return recordTurnEvent(getFleetDatabase(), job, shapedOutcome, { ...meta, rosterPresetId });
  } catch (e) {
    console.warn(`[fleets] turn event record failed: ${e?.message || e}`);
    return null;
  }
};

// Event wake (add-fleet-event-wake): bots.js calls this after its inbound
// guards; optional-chained there, so its absence degrades to nothing.
ctx.triggerFleetEventWake = (botId, meta) => {
  try {
    // `resolveFleetTarget` is REQUIRED by the wake lane and the lane throws
    // without it. It used to be omitted here, and because the throw happens in a
    // deferred coalescing timer, the try/catch below never saw it — the process
    // exited (code=1) four seconds after every eligible bot message. Measured
    // 2026-11-19: a group message killed the cell 44s in, three times in a row,
    // and the user saw "no reply" with no error anywhere.
    //
    // The key is `resolveTarget`, NOT `resolveFleetTarget`: the wake lane
    // destructures its deps by that name and guards on it. Passing the function
    // under the wrong key reads as "wired" to a human and as "missing" to the
    // lane — the deferred throw is what hid it (openspec:
    // fix-fleet-handoff-injection).
    return triggerFleetEventWake({ db: getFleetDatabase(), engine, roster: rosterPresetId, resolveTarget: resolveFleetTarget }, botId, meta);
  } catch (e) {
    console.warn(`[fleets] event wake failed for bot ${botId}: ${e?.message || e}`);
    return [];
  }
};

// Handoff edges (agent-fleet-orchestration D4): the turn seam calls this
// after the outcome event. Upstream completion — ok or failed, both honestly
// relayed — creates one manual turn per declared outgoing edge, depth read
// from the chain position in origin.fleet. Over-bound hops create nothing
// but leave an honest event row. Cluster posts have no manual lane: skipped,
// their next cadence/delegation turn carries the work.
ctx.triggerFleetHandoffs = async (job, out, ledgerTurn = null) => {
  // Real seam extracted to server/fleet-handoffs.js (importable by tests —
  // the in-stub mirror missed the fanout-only early-return for years).
  try {
    return igniteFleetEdges({
      db: getFleetDatabase(),
      engine,
      job,
      out,
      ledgerTurn,
      rosterPresetId,
      // Required by the seam (it throws at entry without one). This line was
      // dropped by 44d551270 (2026-11-17) and handoff edges silently stopped
      // igniting for seven days — the seam's throw lands in the catch below and
      // becomes one warning line. scripts/check-fleet-dispatch-resolvers.mjs now
      // refuses a call site without it (openspec: fix-fleet-handoff-injection).
      resolveTarget: resolveFleetTarget,
      chainFor: (edgeKind) => ctx.fleetTurnLedger?.chainFor?.(ledgerTurn, edgeKind) ?? null,
    });
  } catch (e) {
    console.warn(`[fleets] handoff trigger failed: ${e?.message || e}`);
    return null;
  }
};

// One-time import of legacy file stores (documents-store/, sessions-store/,
// chat-history-store/) into the SQLite database. Runs only on a fresh database;
// idempotent; never deletes the legacy stores. migrate.js reads both legacy
// chat formats directly with stdlib fs (no SDK dependency).
// catalog.initCatalog resolves on the LOCAL catalog (cloud + registry merge
// async); cron reads its jobs file and starts timers. The registry bridge
// resolves immediately (its first fetch runs in the background, TTL keeps the
// snapshot warm); disabled entirely without MARKET_REGISTRY_URL/REGISTRY_URL.
// Fleet patrol-context inputs (agent-fleet-report-lane): the renderer needs
// the fleet's on-duty overview; statuses are derived read-time, same as the
// routes' read face.
const fleetDb = getFleetDatabase();
function deriveFleetStatuses(fleetId) {
  const fleet = fleetDb.getFleet(fleetId);
  if (!fleet) return new Map();
  const tasks = new Map(
    cron.listJobs().filter((j) => j?.sourceTag?.fleetId === fleetId).map((j) => [j.sourceTag.memberId, j]),
  );
  const out = new Map();
  for (const m of fleetDb.listMembers(fleetId)) {
    out.set(
      m.id,
      deriveMemberStatus({
        member: m,
        fleet,
        task: tasks.get(m.id) ?? null,
        targetAlive: resolveFleetTarget(m).alive,
        latestReport: fleetDb.latestReportFor(m.id),
      }).status,
    );
  }
  return out;
}

await Promise.all([
  migrate.runLegacyMigrations(),
  catalog.initCatalog({
    broadcast: ctx.broadcast,
    // The catalog's chat agents are served locally through generated persona
    // presets; a changed catalog regenerates them and restarts the idle child so
    // its roster lists the packs that arrived (or dropped) with it.
    onChange: () => {
      void ctx.syncCatalogAgentPresets?.();
      // A catalog change can kill a fleet post's incumbent (persona gone) or
      // revive one — converge every fleet's materialized tasks so a vacant
      // post stops firing. Gated on engine readiness: this hook can fire
      // during boot while initCron (same Promise.all) is still loading.
      if (cron.isEngineInitialized()) {
        // One catalog snapshot for the whole converge pass: the pass resolves
        // one target per member, and resolving against the live catalog
        // re-merges it per member (~30ms each → ~1.8s of blocked event loop
        // for a 60-member account, which delays every other request in the
        // cell). One view for the pass keeps every post on the same snapshot.
        const view = catalog.mergedView();
        void reconcileAllFleets({
          db: getFleetDatabase(),
          cronApi: cron,
          resolveTarget: (member) => resolveFleetTarget(member, view),
          rosterPresetId,
        }).catch((e) => console.warn(`[fleets] catalog-change reconcile failed: ${e.message}`));
      }
    },
  }),
  cron.initCron({
    broadcast: ctx.broadcast,
    // The runner (server/cron-runner.js) executes one bound-session turn:
    // wait-for-idle, preset switch, collector-prompted exchange, persistence.
    runJobTurn: (job, opts) => ctx.runCronJobTurn(job, opts),
    // The engine's queue watchdog aborts the wedged turn before it settles the
    // record (fix-task-watchdog-double-finish) — the main-chain counterpart of
    // the worker pool's per-slot abort.
    abortTurn: (id, reason) => ctx.abortCronJobTurn?.(id, reason),
    isBusy: () => ctx.isStreaming,
    // Worker-pool occupancy for the fleet stats snapshot; a closure because the
    // pool attaches after this init (unify-wanxing-management-plane).
    workerStats: () => ctx.workerPool?.poolStats(),
    // Fleet patrol context (agent-fleet-report-lane D6): render the
    // {{fleetContext}} segment at fire time for fleet-tagged tasks; cron.js
    // substitutes it into that fire's prompt. Throws or empty segments fail
    // the fire explicitly — never a silent empty-context patrol. The decision
    // digest (agent-fleet-decision-lane) rides the same segment slot: this
    // post's undelivered resolutions, their own block, absent when empty.
    // Workspace hygiene fact (fix-fleet-workspace-hygiene): one readdir per
    // call, cached for a minute — the patrol tail quotes it so a post can see
    // what its round-file habit already cost. Read-only, bounded, never throws.
    workspaceHygiene: (() => {
      let cached = { at: 0, value: null };
      return () => {
        const now = Date.now();
        if (now - cached.at < 60_000) return cached.value;
        try {
          const fsMod = require("node:fs");
          const p = require("node:path");
          const root = ctx.dshBridge?.getCwd?.() || process.cwd();
          let files = 0;
          let bytes = 0;
          let ownFiles = 0;
          for (const entry of fsMod.readdirSync(root, { withFileTypes: true })) {
            if (!entry.isFile()) continue;
            files += 1;
            try { bytes += fsMod.statSync(p.join(root, entry.name)).size; } catch { /* raced */ }
            if (/^(DUTYLOG|BOARD-ENTRY|TICKET-DISPATCH|CHECKPOINT|BRIEF)-/i.test(entry.name)) ownFiles += 1;
          }
          cached = { at: now, value: { files, bytes, ownFiles } };
        } catch {
          cached = { at: now, value: null }; // unreadable workspace → no line
        }
        return cached.value;
      };
    })(),
    renderFleetContext: (sourceTag, task, opts) =>
      buildFleetContext(sourceTag, task, {
        // add-fleet-edge-context D2: "patrol" (cadence template) vs "edge"
        // (dispatch/接棒/扇出/唤醒). Same fleet view; edge drops the patrol
        // discipline tail and never consumes the decision-delivery channel.
        mode: opts?.mode === "edge" ? "edge" : "patrol",
        db: getFleetDatabase(),
        deriveStatuses: deriveFleetStatuses,
        decisionDigest: (fleetId, memberId) => {
          const items = getFleetDatabase().listDecisions({ fleetId, pendingDeliveryFor: memberId });
          return renderDecisionSegment(items);
        },
        // Fleet working memory (add-zhiyu-team-memory 刀A): the seam is
        // member-relevant by title; null = absent.
        memoryDigest: ctx.fleetMemoryDigest,
        // Knowledge documents (add-member-knowledge-profile): the member's
        // bound library collections, searched server-side — rendered AFTER
        // memory in the same ladder; absent provider = no document segment.
        docDigest: ctx.fleetDocDigest ?? null,
        // Team knowledge PAGES (inject-team-knowledge-into-fleet-context):
        // boundary-filtered searchConcepts hits, a segment beside memory/doc.
        knowledgeDigest: ctx.fleetKnowledgeDigest ?? null,
        // Knowledge profile (same change): the member's effective profile —
        // memory off/scope/budget and the collection binding in one lookup;
        // absent = platform defaults.
        knowledgeProfile: ctx.fleetKnowledgeProfile ?? null,
        // Workspace hygiene fact for the patrol tail (fix-fleet-workspace-hygiene).
        workspaceHygiene: () => ctx.workspaceHygiene?.() ?? null,
      }),
  }),
]);
// ── Boot self-heals (rewire-fleet-boot-reconcile) ─────────────────────────────
// Run fleet cadence convergence + interrupted turn event sweep once per boot.
// Fire-and-forget: failures are logged but never block the server from becoming ready.
{
  const { runBootSelfHeals } = await import("./server/boot-selfheals.js");
  void runBootSelfHeals({
    db: getFleetDatabase(),
    cronApi: cron,
    resolveTarget: (member) => resolveFleetTarget(member, catalog.mergedView()),
    rosterPresetId,
    log: console,
  });
}
// ── Tide conductor loop (wire-tide-gate-verdict-into-settle 4.3) ─────────────
// Boot is the resident path, so the loop must be turnable on here — but only
// for waves this process was asked to drive. Opt-in + explicit whitelist:
// TIDE_CONDUCTOR_LOOP=1 and TIDE_CONDUCTOR_WAVES=<id,id>. A half-configured boot
// logs and stays off (degrade open): an empty whitelist must never mean "all
// open waves", or a boot would dispatch into other sessions' work.
try {
  const { startConductorLoopFromEnv } = await import("./server/tide-conductor-loop.js");
  const started = startConductorLoopFromEnv({ log: console });
  ctx.tideLoop = started.loop;
  console.log(`[tide-loop] ${started.loop ? "started" : "not started"} (${started.reason})`);
} catch (e) {
  console.warn(`[tide-loop] not started: ${e?.message || e}`);
  ctx.tideLoop = null;
}
// Delegation aggregator: hooks the engine AFTER initCron (init clears hook
// subscribers) — finished manual fan-outs inject the summary turn back into
// the initiating session; rearm covers groups a restart left pending.
attachDelegationAggregator(ctx).rearm();
// ── Knowledge profile + document digest providers (add-member-knowledge-
// profile) ────────────────────────────────────────────────────────────────────
// The member's EFFECTIVE profile = cell default (cell_settings) ⊕ fleet
// override (fleets.knowledge_profile), normalized by the pure module. Any
// failure degrades to platform defaults — the profile must never block a
// firing. The document digest searches the member's bound collections
// server-side (the same library DB the library MCP child serves, imported
// directly — same process, one DB). Degrade open: a search failure is an
// absent segment, never an error into the turn.
{
  const { effectiveProfile, normalizeKnowledgeProfile } = await import("./server/knowledge-profile.js");
  const { searchLibrary } = await import("./documents-search.js");
  const { searchConcepts, getConcept } = await import("./knowledge-store.js");
  const { resolveBoundary } = await import("./server/library-boundary.js");
  const { buildKnowledgeDigest } = await import("./server/fleet-knowledge.js");
  ctx.fleetKnowledgeProfile = (fleetId, _memberId) => {
    try {
      const fdb = getFleetDatabase();
      const cellRaw = fdb.getCellKnowledgeProfile?.() ?? null;
      const overrideRaw = fdb.getFleetKnowledgeProfileRaw?.(fleetId) ?? null;
      const cellDefault = normalizeKnowledgeProfile(cellRaw);
      const override = normalizeKnowledgeProfile(overrideRaw);
      if (!cellDefault.ok || !override.ok) return null;
      const merged = effectiveProfile(cellDefault.profile, override.profile);
      if (!merged.ok) return null;
      // Read policy inheritance (honor-pack-memory-read-policy): fleet override
      // > pack manifest memory.read > cell default, per sub-key. The pack is the
      // fleet's installed source template, not the fleet id itself.
      const packId = fdb.getFleet?.(fleetId)?.sourceTemplate?.packId ?? null;
      const packManifest = packId ? (db.getInstalledPack(packId)?.manifest ?? null) : null;
      let read = resolveReadPolicy({ fleetOverride: overrideRaw, packManifest, cellDefault: cellRaw });
      // 逐岗记忆机制（us-tb-member-memory-choice）：岗位声明的读轴覆盖团队/
      // 包/部署默认；非法声明 fail-closed 关闭记忆段（不静默降级）。
      if (_memberId) {
        const memberRow = fdb.getMember?.(_memberId) ?? null;
        const mech = resolveMemberMemoryMechanism(memberRow?.memory ?? null);
        if (!mech.legacy) {
          if (mech.invalid) {
            read = {
              ...read,
              scope: "off",
              inherited_from: { ...read.inherited_from, scope: "member" },
              enforced: { ...read.enforced, scope: "off" },
            };
          } else {
            read = {
              ...read,
              scope: mech.readScope,
              ...(mech.budget != null ? { budget: mech.budget } : {}),
              inherited_from: {
                ...read.inherited_from,
                scope: "member",
                ...(mech.budget != null ? { budget: "member" } : {}),
              },
              enforced: {
                ...read.enforced,
                scope: mech.readScope,
                ...(mech.budget != null ? { budget: mech.budget } : {}),
              },
            };
          }
        }
      }
      return applyReadPolicy(merged.profile, read);
    } catch {
      return null;
    }
  };
  ctx.fleetDocDigest = (fleetId, memberId, memberTitle) => {
    try {
      const kp = ctx.fleetKnowledgeProfile(fleetId, memberId);
      const collections = (kp?.collections ?? []).map((r) => r.slice("library:".length));
      if (!collections.length) return null;
      const q = String(memberTitle ?? "").trim();
      if (!q) return null;
      const lines = [];
      for (const colId of collections.slice(0, 5)) {
        const hits = searchLibrary(q, { collectionId: colId, limit: 2 });
        for (const h of hits) lines.push(`- 《${h.name}》${h.loc ? `（${h.loc}）` : ""}：${String(h.snippet ?? "").replace(/\s+/g, " ").slice(0, 120)}`);
      }
      return lines.length ? `### 资料库命中 / Library hits\n${lines.slice(0, 6).join("\n")}` : null;
    } catch {
      return null;
    }
  };
  // Team knowledge PAGES (inject-team-knowledge-into-fleet-context): the
  // provider reuses searchConcepts (not searchLibrary — that returns DOCUMENT
  // chunks). Boundary is the member's team space (project) via the same pure
  // rule the library MCP uses; a member with no space stays deny-by-default
  // (conceptInBoundary keeps only the explicit shared bucket) — never the
  // whole account. groups is the owner identity so a page's audience ACL is
  // honoured; [] (unknown owner) is fail-closed, not "trusted internal".
  // Throw propagates to fleet-context, which degrades the segment to absent.
  ctx.fleetKnowledgeDigest = (fleetId, memberId, memberTitle) => {
    const q = String(memberTitle ?? "").trim();
    if (!q) return null;
    const kp = ctx.fleetKnowledgeProfile(fleetId, memberId);
    const boundary = resolveBoundary({
      projectId: kp?.project ?? null,
      collectionIds: (kp?.collections ?? []).map((r) => r.slice("library:".length)),
      bound: true,
    });
    const groups = ctx.runtimeOwnerEmail ? [ctx.runtimeOwnerEmail] : [];
    const hits = searchConcepts(q, { limit: 8, groups });
    return buildKnowledgeDigest(hits, { boundary, getConcept: (id) => getConcept(id, { groups }) });
  };
  // Per-member MCP patch composition (add-member-knowledge-profile): a fleet
  // member persona running on a WORKER SLOT (pinned to that persona for its
  // life) gets a private mcp patch — the fd-memory row swaps the owner person
  // token for the member's deployment token (d/<fleetId>/<memberId>, the
  // member IS the identity), and the library row is stamped with the member's
  // bound collections (the same LIBRARY_COLLECTIONS env the tool server
  // enforces; absent = whole-account view, unchanged). The persona is NOT a
  // fleet member (or identity resolution fails) → null, shared patch, zero
  // behavior change. Cache per persona: the token belongs to the role.
  let memberPatchCache = new Map();
  // The live-effect counterpart (fleet routes PUT /knowledge-profile calls
  // this): a profile write invalidates the per-persona patches so the next
  // member turn recomposes with the new token/collection set. Token identity
  // is role-bound, so the fd-memory mint cache on disk stays — only the
  // composed patch (collections/env/header) is rebuilt.
  ctx.invalidateMemberPatchCache = () => {
    memberPatchCache = new Map();
  };
  ctx.composeMemberMcpPatch = async (personaPreset) => {
    if (!personaPreset || memberPatchCache.has(personaPreset)) return memberPatchCache.get(personaPreset) ?? null;
    let out = null;
    try {
      // The cron path already KNOWS the member: `sourceTag` carries
      // { fleetId, memberId } straight off the task record. Preferring it over
      // the preset→member scan matters because that scan returns null whenever
      // attribution is not a unique "preset" match — which is why this whole
      // branch (and therefore per-post MCP trimming) never ran for fleet cron
      // fires. Falls back to the scan for the chat lane, where no task exists.
      const taskIdentity = ctx.memberIdentityForPreset?.(personaPreset) ?? null;
      const identity = taskIdentity ?? ctx.resolveFleetIdentity?.(personaPreset) ?? null;
      if (identity?.fleetId && identity?.memberId) {
        const cfg = cellMemoryConfig(process.env);
        const owner = ctx.runtimeOwnerEmail ?? null;
        if (cfg && owner) {
          const kp = ctx.fleetKnowledgeProfile?.(identity.fleetId, identity.memberId) ?? null;
          // 临时成员（agent-as-employee-model 4.3）：绑定任务已终结 ⇒ 不发团队记忆令牌。
          const tenure = membershipActive(getFleetDatabase().getMember(identity.memberId), (id) => engine.getTaskRecord(id));
          if (!tenure.active) console.warn(`[membership] ${identity.fleetId}/${identity.memberId}: ${tenure.reason}`);
          const memOn = (kp?.memory?.enabled ?? true) && tenure.active;
          const token = memOn ? await memberTokenFor(cfg, { packId: identity.fleetId, memberId: identity.memberId, ownerEmail: owner }) : null;
          const collections = (kp?.collections ?? []).map((r) => r.slice("library:".length));
          // The team knowledge space rides the same profile (D1); a member
          // without one is still stamped LIBRARY_BOUND by the patch writer.
          const libraryProject = kp?.project ?? null;
          const { writeMemberMcpPatch } = await import("./dsh-profile.js");
          // Per-post server trimming (trim-mcp-injection-per-post 2.2): resolve
          // the preset's declared MCP face from the installed packs and hand it
          // in. Without this the writer's safety valve keeps all 34 servers —
          // live 2026-11-10 the cell logged "injection surface: 34 MCP
          // server(s)" with no trim, because this call site passed nothing.
          let faceForPreset = null;
          // 外层持有：auditorFaces 在下面的 writeMemberMcpPatch 里还要用
          // （两层同一时刻写），不能只活在 try 里。
          const member = getFleetDatabase().getMember(identity.memberId);
          const isAuditorPost = member?.targetKind === "auditor";
          const auditorFace = isAuditorPost ? auditorMcpFace() : null;
          try {
            const { memberFaceFor, customMemberFaceFor } = await import("./dsh-profile.js");
            // Auditor override (harden-auditor-runtime-face 2.1): an auditor
            // post's face is the server-derived MAP, not the additive custom-
            // preset derivation. Without it every auditor ran with the full
            // baseline (12 servers live on 2026-11-12, including cron / publish
            // / delegation / ledger writes): a custom preset is not an installed
            // pack, so faceForPresetFromPacks returned null and the writer's
            // safety valve kept everything.
            //
            // Member-scoped on purpose — the same preset may be an auditor in
            // one fleet and an ordinary post in another; only the post marked
            // auditor narrows.
            let installedPacks = null;
            if (!isAuditorPost) {
              const db = await import("./db.js");
              if (db.isDbReady()) installedPacks = db.listInstalledPacks();
            }
            faceForPreset = memberFaceFor({ targetKind: member?.targetKind, auditorFace, installedPacks });
            if (!isAuditorPost) {
              // A custom preset is not an installed pack agent, so
              // faceForPresetFromPacks answers null and the writer's safety
              // valve keeps all ~39 servers (live 2026-12-04: deputy declared
              // fleet + fd-memory, patch carried 39). AND the declared tools
              // (fleet decision_resolve) fall outside the top-level union, so
              // register-shadow drops them at registration. Fall back to the
              // preset's own derived face: mcpTools with FULL_MODE on, else its
              // declared server list so the declaration still narrows servers.
              const probe = faceForPreset ? faceForPreset(personaPreset) : null;
              if (probe === null) {
                try {
                  const face = await customMemberFaceFor(personaPreset);
                  if (face !== null) faceForPreset = () => face;
                } catch { /* keep the safety valve */ }
              }
            }
            if (isAuditorPost) {
              console.log(
                `[member-patch] ${personaPreset}: auditor post — composing with the derived face ` +
                  `[${Object.keys(auditorFace ?? {}).join(", ")}]` +
                  (faceForPreset ? "" : " (empty face => falling back to the full composition)"),
              );
            }
          } catch (e) {
            console.warn(`[member-patch] face derivation failed for ${personaPreset} (keeping full composition): ${e?.message || e}`);
            faceForPreset = null;
          }
          out = await writeMemberMcpPatch({
            personaPreset,
            memoryToken: token,
            libraryCollections: collections,
            libraryProject,
            // 逐岗知库权限（team-builder us-tb-member-knowledge-role）：岗位行上
            // 的 `{audience, permissions}` 声明随成员私有 patch 下发到 library 行。
            memberKnowledge: member?.knowledge ?? null,
            ownerEmail: owner,
            userGroups: null,
            agentPreset: personaPreset,
            faceForPreset,
            // 两层必须同一时刻写（2026-11-18 真机踩到）：本函数组合岗位的
            // 服务器级 patch 时会**顺带重写 filter 文档**；不带 auditorFaces
            // 的话，auditor 的 byPreset 条目就落回 pack 声明（评测舰队 pack
            // 只有 report_status + auditor_submit_verdict，缺 decision_queue），
            // 而 patch 本身是对的 —— 两层互相打架且各自都"成功"。
            // 任何岗位回合都必须带上**完整的** auditorFaces，不是只有自己的那一条。
            // 这条路径内部会重写 filter 文档的 byPreset 段；传 undefined 时
            // byPreset 只剩 pack 条目 —— boot 时写进去的 auditor 条会被一个
            // **别的岗位**的回合整段抹掉（2026-11-18 真机实测：mg-audit 的
            // filter 条目就这样退回 pack 声明，缺 decision_queue）。
            auditorFaces: computeAuditorFaces(),
            // 岗位身份写进这个 worker 的私有 patch（fix-report-attribution-concurrency 2.1）：
            // 报数归属需要一个**服务端写入**的坐标——并发（双 worker）时按全局 preset 猜
            // 会把报数记到别人的岗位上（2026-11-12 生产）。identity 在这里已经算好
            // （taskIdentity 优先：sourceTag 是服务端自己写进任务记录的）。
            fleetIdentity: identity,
          });
        }
      }
    } catch (e) {
      console.warn(`[member-patch] compose failed for ${personaPreset} (fail-open): ${e?.message || e}`);
      out = null;
    }
    memberPatchCache.set(personaPreset, out);
    return out;
  };
}
// Fleet report + decision lanes (agent-fleet-report-lane D4,
// agent-fleet-decision-lane 2.2): a finished a2a fleet fire cannot self-report
// (the remote agent cannot call this cell's tools) — its outcome becomes a
// derived, honestly-badged execution-summary report row. And a DONE fleet turn
// (cadence fire or execute-now manual task) delivers this post's resolved
// decisions — idempotent, capped per turn, oldest resolution first. Failed
// turns deliver nothing (the context never reached the model). Registered
// after initCron for the same reason as the aggregator; the engine is imported
// dynamically here because server.js otherwise stays runtime-agnostic behind
// cron.js.
{
  const engine = await import("./task-engine.js");
  const fleetLanesDb = getFleetDatabase();
  attachFleetOnFinished(engine, fleetLanesDb);
  // Fleet-policy expiry backstop (lazy sweeps run on every queue read; this
  // hourly pass covers fleets nobody is reading).
  // Deputy digest (add-deputy-decision-delegate D7 周期侧): the per-ruling
  // mirror already lands a page at ruling time; this pass folds a window of
  // them into one owner-memory summary at the policy's cadence. Same hourly
  // tick as the expiry backstop — the cadence gate itself is daily/weekly,
  // so an hourly check is pure granularity (last-run lives in cell_settings,
  // so a restart neither double-sends nor loses a period).
  //
  // ⚠️ 只能 setInterval 是不够的：cell 是按需启动的，一个频繁滚版的 cell
  // 可能活不过一个 60 分钟的间隔——日摘要会永远轮不到（2026-10-29 生产实证：
  // pod 一天滚了 7 次，tick 一次没跑）。所以先跑一次再挂表。
  //
  // 报数 digest（fleet-owner-iteration）同理接在这里：`startDigestRunner` 写了
  // 却从来没有被任何地方调用——订阅入口在 OwnerBoardStrip 上是活的，点了却
  // 永远收不到东西。两个 digest 共用同一 tick，语义一致（时点事实源都在库里）。
  const runFleetDigestPass = () => {
    void runDueDeputyDigests({
      db: fleetLanesDb,
      memoryClientFor: (ownerEmail) => memoryRefClientFor(process.env, ownerEmail),
    }).catch((e) => console.warn(`[deputy-digest] tick failed: ${e?.message || e}`));
    void runDueDigests({ db: fleetLanesDb, chatHistory }).catch((e) =>
      console.warn(`[fleet-digest] tick failed: ${e?.message || e}`),
    );
  };
  runFleetDigestPass();
  setInterval(() => {
    try {
      for (const fleet of fleetLanesDb.listFleets()) {
        fleetLanesDb.expireOpenDecisions(fleet.id);
      }
    } catch (e) {
      console.warn(`[fleets] expiry sweep failed: ${e.message}`);
    }
    runFleetDigestPass();
  }, 60 * 60 * 1000).unref();
}
// Worker pool (TASK_WORKER_MAX; 0 = inert, exactly today's serial semantics).
// Attached after the engine so the slot dispatcher registers against the
// initialized engine; ctx.workerPool feeds the aggregator's drain gate.
// Run workbench (fleet-run-workbench §2): the provider the pool acquires from.
// Inert until a task declares `workbench: "auto"` — off tasks never touch it.
ctx.runWorkbench = createRunWorkbenchHost({
  base: ctx.workerSpawnParams.cwd,
  dataRoot: path.join(storeDir("data"), "run-workbench"),
});
ctx.workerPool = attachWorkerPool(ctx);
// Mandate revalidation gate (add-turn-mandate-lane): a mandate-carrying
// event-wake task re-executing revalidates against the CURRENT signal-source
// policy. ok+stampChanged → an honest disposition row (the resumed turn
// writes its own O1 row); refusal → the resume is refused and the row says
// why. Fail-open catch: a broken gate must not wedge re-runs.
engine.setMandateGate((task) => {
  try {
    const mandate = task.origin?.mandate;
    const botId = task.origin?.event?.botId;
    if (!mandate || !botId) return { ok: true };
    const policy = readSignalPolicy(botId);
    const verdict = revalidateMandate(mandate, policy);
    if (verdict.ok && verdict.stampChanged) {
      recordDisposition(botId, {
        fate: "admitted",
        reason: "revalidated_stamp_drift",
        taskId: task.id,
        sender: mandate.trigger?.sender ?? null,
        policyVersion: mandate.policyVersion,
      });
    }
    if (!verdict.ok) {
      recordDisposition(botId, {
        fate: "filtered",
        reason: `revalidate_${verdict.reason}`,
        taskId: task.id,
        sender: mandate.trigger?.sender ?? null,
        policyVersion: mandate.policyVersion,
      });
    }
    return verdict;
  } catch (e) {
    console.warn(`[fleets] mandate revalidation failed open for ${task?.id}: ${e?.message || e}`);
    return { ok: true };
  }
});
// Fleet fairness (split-meta-team-queue-capacity D3): the engine must not own
// the question "which fleets are internal meta teams" — that list changes as
// teams come and go, and hard-coding names in the queue would rot. The fleet
// record is the authority here; the resolver below reads it, and a broken read
// degrades to "normal fleet" (never throws, never blocks dispatch).
//
// Source of truth: a fleet is meta when its own record says so. Until the UI
// grows that field, `FLEET_META_IDS` (comma-separated fleet ids) is the
// bootstrap — explicitly configuration, not code.
engine.setMetaFleetResolver((fleetId) => {
  if (!fleetId) return false;
  const configured = String(process.env.FLEET_META_IDS || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  // Record-first: the fleet record is the authority. Config is fallback only.
  try {
    const fleet = getFleetDatabase().getFleet(fleetId);
    if (fleet?.internal === true) return true;
  } catch {}
  // Config fallback: FLEET_META_IDS for migration-period fleets.
  return configured.includes(fleetId);
});

// Inbound disposition seam for bots.js guard drops (size/rate) — fire-and-
// forget, failure never touches the chat path.
ctx.recordSignalDisposition = (botId, entry) => {
  try {
    recordDisposition(botId, entry);
  } catch { /* observation only */ }
};
// MC console bridge (mission-control-bridge): opt-in via env, outbound-only,
// never boot-blocking. Inert without MC_BRIDGE=1 + MC_URL + MC_API_KEY.
ctx.mcBridge = attachMcBridge(ctx);

// Resource library: inject the WS broadcast and run the one-time chart seeding
// pass. Deliberately AFTER runLegacyMigrations — on a fresh database the legacy
// import lands messages that must be seeded too, and the seeding marker is
// one-shot, so seeding before the import would skip them forever.
await resources.initStore({ broadcast: ctx.broadcast });
// Chart data bindings (add-chart-data-binding): the per-binding refresh timers,
// the freshness gate, the failure backoff and the retention sweeper. Started
// after the library because it schedules only bindings that resource references
// exist for, and after the dsh bridge because a refresh uses the same
// per-user credential the runtime's MCP entries carry.
const chartRefresh = await import("./chart-refresh.js");
await chartRefresh.initChartRefresh({
  broadcast: ctx.broadcast,
  ownerEmail: () => ctx.runtimeOwnerEmail ?? null,
});
// Turn pricing warm-up (add-turn-pricing): pre-pull the deployment's model
// roster from the 词元 admin door so the first turns already price; the timer
// keeps the cache fresh (10min) and the miss-fill covers newly seen models.
// Degraded without SUB2API_ADMIN_KEY — pricing stays empty, columns honest NULL.
try {
  const pricing = turnPricing.attachTurnPricing({ modelsProvider: async () => (ctx.dshModels ?? []).map((m) => m.id) });
  ctx.turnPricingWarmup = pricing.warmup;
  pricing.warmup.then((r) => {
    if (r?.ok) console.log(`[turn-pricing] warmed: ${r.cached} model(s) priced`);
    else console.log(`[turn-pricing] degraded: ${r?.reason ?? "unavailable"}`);
  }).catch(() => {});
} catch (e) {
  console.warn(`[turn-pricing] attach failed (degrade open): ${e?.message || e}`);
}
// Fleet cost weekly digest (add-fleet-memory-anchors 补丁4): one 成本周报 page
// per active fleet per ISO week into `f/` — the metering axis feeding the
// memory axis (L2 distiller fuel). Degrade open everywhere.
try {
  const { attachFleetCostDigest } = await import("./server/fleet-cost-digest.js");
  attachFleetCostDigest({
    fleetsDb: getFleetDatabase(),
    // Return the capture promise so the sweep can see a rejected kind (false).
    captureFact: (fleetId, memberId, kind, title, body) =>
      ctx.captureFleetFact?.(fleetId, memberId === "fleet" ? null : memberId, kind, title, body),
    listActiveFleets: () => getFleetDatabase().listFleets().filter((f) => f.state === "active"),
  });
} catch (e) {
  console.warn(`[fleet-cost-digest] attach failed (degrade open): ${e?.message || e}`);
}
// Team steward weekly sweep (optimize-steward-default-agent P1): per active
// fleet per ISO week, turn run evidence + the owner's business profile into a
// SMALL number of evidence-backed proposals (axis-1 evolve team, axis-2 pick a
// market product) and land them in the existing decision lane. The human still
// approves; nothing here writes structure or installs. Degrade open; off-switch
// STEWARD_SWEEP=off (default on).
try {
  if (String(process.env.STEWARD_SWEEP || "").toLowerCase() !== "off") {
    const { attachStewardSweep } = await import("./server/team-steward-sweep.js");
    const { loadLocalMarketItems } = await import("./server/team-steward-market.js");
    const { effectiveIntent } = await import("./server/onboarding.js");
    const { readStewardMemory } = await import("./server/routes/steward.js");
    const { mergeProfileForMatching } = await import("./server/steward-profile.js");
    const fleetsDb = getFleetDatabase();
    // 周扫的业务画像 = 问卷 intent ⊕ 主理人对话中记住的业务（steward_remember）——
    // 否则「越用越熟」只进了记忆，没进每周的选货/进化建议。degrade-open。
    const readProfileForSweep = () => {
      const email = ctx.cellUserEmail ?? null;
      let intent = {};
      try { intent = effectiveIntent({ db, email }); } catch { intent = {}; }
      let memory = {};
      try { memory = readStewardMemory(email); } catch { memory = {}; }
      return mergeProfileForMatching({ intent, memory });
    };
    attachStewardSweep({
      fleetsDb,
      readProfile: readProfileForSweep,
      listMarket: () => loadLocalMarketItems(),
      chooseMember: (members) => {
        const persona = members.find((m) => isPersonaBackedTargetKind(m.target_kind));
        return (persona ?? members[0])?.id ?? null;
      },
      // Land a proposal as an owner-routed decision item. memberId is a REAL
      // member (the lane UI joins it); provenance lives in detail.proposedBy.
      propose: async ({ fleetId, memberId, proposal, weekKey }) => {
        const now = Date.now();
        fleetsDb.appendDecision({
          id: `p_${now}_${Math.random().toString(36).slice(2, 8)}`,
          fleetId,
          memberId,
          question: proposal.summary,
          options: [
            { value: "approve", label: "采纳" },
            { value: "reject", label: "驳回" },
          ],
          severity: "normal",
          itemType: "steward-proposal",
          route: "owner",
          category: "steward",
          topicKey: proposal.topicKey,
          detail: {
            proposedBy: "platform:steward",
            kind: proposal.kind,
            week: weekKey,
            evidence: proposal.evidence ?? null,
            why: proposal.why ?? null,
            coarse: proposal.coarse ?? false,
            steward: true,
          },
          submittedAt: now,
        });
      },
    });
  }
} catch (e) {
  console.warn(`[steward-sweep] attach failed (degrade open): ${e?.message || e}`);
}
// Team usage-driven self-iteration sweep (team-builder us-tb-self-iteration-usage):
// per active fleet per ISO week, read the real usage ledger (turn outcomes,
// tool calls, adopted/rejected decisions, cost) and land an evidence-backed
// optimization proposal in the owner decision queue; next week's cycle
// re-verifies applied proposals (改善 / 未见改善 / 证据不足). Human approval
// still gates every config change; nothing here mutates config. Degrade open;
// off-switch USAGE_ITERATION_SWEEP=off (default on).
try {
  if (String(process.env.USAGE_ITERATION_SWEEP || "").toLowerCase() !== "off") {
    const { attachUsageIterationSweep } = await import("./server/team-usage-iteration.js");
    attachUsageIterationSweep({ fleetsDb: getFleetDatabase() });
  }
} catch (e) {
  console.warn(`[usage-iteration] attach failed (degrade open): ${e?.message || e}`);
}
// Model-surface budget gate (add-model-surface-budget-gate 4.1)：引擎挂 ctx
// （walk 注记 probe + 结算缝消费都读它），reset 定时器管 UTC 日/月界翻页与
// 01:00 UTC 日报。MODEL_BUDGET_ENABLED 未开=引擎照挂（probe 恒 allowed、
// consume 空转），开销是一次 60s tick 的日界比较——开关语义留在引擎内，
// 接线无分支。degrade-open：建引擎失败只留 warn，平台照常起。
try {
  const { createBudgetEngine, budgetConfigFromEnv, attachModelBudgetReset } = await import("./server/model-budget.js");
  ctx.modelBudget = createBudgetEngine({ db: getFleetDatabase(), config: budgetConfigFromEnv(process.env) });
  attachModelBudgetReset({
    engine: ctx.modelBudget,
    captureFact: async (report, hot) => {
      try {
        const ok = await ctx.captureFleetFact?.("fleet", null, "budget", `模型预算日报`, `exhausted=${JSON.stringify(report.exhaustedEvents)} hot=[${hot.map((x) => `${x.model}/${x.tier}/${((x.utilization ?? 0) * 100).toFixed(0)}%`).join(", ")}]`);
        if (ok === false) console.warn("[model-budget] budget fact rejected by fleet memory (kind=budget fleet=fleet)");
      } catch { /* degrade */ }
    },
  });
  if (ctx.modelBudget.config.enabled) {
    console.log(`[model-budget] enabled: single=${ctx.modelBudget.config.single} daily=${ctx.modelBudget.config.daily} monthly=${ctx.modelBudget.config.monthly}`);
  }
} catch (e) {
  console.warn(`[model-budget] attach failed (degrade open): ${e?.message || e}`);
  ctx.modelBudget = null;
}
console.log("Platform fully initialized");

// ── Graceful shutdown ────────────────────────────────────────────────────────

async function shutdown() {
  cron.shutdown();
  ctx.tideLoop?.stop?.();
  ctx.workerPool?.shutdown();
  bots.stopAll();
  catalog.stopCatalog();
  stopRegistryBridge();
  packRegistry?.close();
  await trace.shutdownTrace();
  try {
    await ctx.dshBridge?.shutdown();
  } catch (err) {
    console.error("[shutdown] dsh bridge failed:", err.message);
  }
  try {
    const { stopAllSatelliteHosts } = await import("./server/mcp-satellite-wiring.js");
    await stopAllSatelliteHosts(ctx);
  } catch (err) {
    console.error("[shutdown] satellite hosts stop failed:", err.message);
  }
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
// The satellite host owns child processes; they must not outlive the cell.
process.on("exit", () => {
  try {
    const { stopAllSatelliteHosts } = require("./server/mcp-satellite-wiring.js");
    void stopAllSatelliteHosts(ctx);
  } catch { /* best-effort */ }
});
