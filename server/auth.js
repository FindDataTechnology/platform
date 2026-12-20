// Optional forward-auth (AUTH_MODE=forward_auth). Identity = proxy-injected
// X-Forwarded-Email / X-Forwarded-Groups headers (Caddy forward_auth →
// oauth2-proxy → Logto). TRUST BOUNDARY: enabling this asserts the server is
// reachable ONLY through the forward-auth proxy — bind to localhost /
// firewall it, otherwise these headers are attacker-controlled.
//
// Hosted cells (CLOUD_MODE) cannot rely on that reachability assumption: the
// gateway and the cells share a host, so anything that can reach the cell's
// loopback port could forge the headers. There the trust is enforced actively
// with a shared secret the gateway injects; see `userFromHeaders`'s `trust`.

import { timingSafeEqual } from "node:crypto";
import { noteOwnerGroups } from "./owner-groups.js";
import { LAYOUT_HEADER } from "./layout.js";
import {
  admissionView,
  composeAdmin,
  parseRoleHeaders,
  resolveAssignment,
} from "./roles.js";

// Paths exempt from the identity requirement, because the caller is an
// external service that cannot supply the proxy header. Each exempt path MUST
// carry its own authentication — this list is not a public-route escape hatch.
//   /api/bots/webhook/ — chat platforms (WeCom/Feishu/Telegram/WeChat OA);
//     authenticated by the per-bot path secret plus the platform's own
//     signature check or payload decryption (see server/routes/bots.js).
//   /api/bots/relay/ — machine callers on an operator-trusted network (cloud
//     MCP services); authenticated by a deployment-injected bearer token
//     compared in constant time, checked before the body is read (see
//     server/routes/bot-relay.js). Inert (404) with no token configured.
//   /api/mp/login, /api/mp/login-bindcode — the WeChat mini program, which
//     has no browser session to authenticate with; each call authenticates
//     through its own wx.login code2Session exchange (plus the bind code on
//     the -bindcode path). Inert (503 not-configured) without MP credentials.
//   /api/app/pair, /api/app/challenge, /api/app/login — the universal
//     client's device pairing (add-device-pairing-auth), same situation: no
//     browser session; each call authenticates through the bind code or the
//     device key's challenge signature. Inert (503) without MP_TOKEN_SECRET.
// Exported for the trust-boundary ledger check (scripts/test-auth-trust-boundary.mjs):
// the spec's prefix table and this array are two sides of one contract, and the
// check is what keeps them from drifting apart.
// Prefixes that are public by design (anonymous, data-free or self-sovereign).
// Every other exempt prefix MUST carry its own credential — the trust-boundary
// gate checks both halves so a new exemption cannot land unclassified.
export const AUTH_EXEMPT_PUBLIC = [
  "/chart-assets/",
  "/api/widget/visitor-identity",
  "/shop/",
];

export const AUTH_EXEMPT_PREFIXES = [
  // Chart rendering asset for the mobile client's WebView (ChartView): a
  // <script src> fetch carries no Authorization header and no session cookie,
  // so an authenticated gate 401s it and every chart silently degrades
  // (acceptance lane, 2026-10-28). It is a public library file — no data.
  "/chart-assets/",
  "/api/bots/webhook/",
  "/api/bots/relay/",
  // fd-bot's subscriber push (adopt-fd-bot-transport 6.1). A transport service
  // holds no browser session; it carries the binding's delivery token, which the
  // subscriber itself supplied when creating the binding. Rotating that token
  // rotates this access.
  "/api/bots/events",
  // 跨入口访客身份（chatwoot-ai-handoff 5.x）：匿名访客要拿一个可被 Chatwoot 校验的
  // identifier，必须不登录也能到。安全靠**服务端只给自铸的 id 签名**（路由里证明：
  // 叫得出 id 但拿不出 hash 就 403），不靠这道门。
  "/api/widget/visitor-identity",
  "/api/mp/login",
  "/api/mp/login-bindcode",
  "/api/app/pair",
  "/api/app/challenge",
  "/api/app/login",
  // Ops reads (add-pack-usage-telemetry): the pack-usage aggregate is an
  // ops-console data source on the internal network — same convention as the
  // bot prefixes above, the route carries its own bearer credential.
  "/api/ops/",
  // Local roster feed (add-local-fleet-control-plane): the agent-runner child
  // polls it over loopback with its OWN bearer (WANXING_LOCAL_FEED_TOKEN),
  // exactly like the cron/ops bridges above — the route verifies that token
  // itself, so the session gate must not intercept it first.
  "/local-registry/",
  // Trial-exec service channel (add-supply-studio-migration 5.3): the supply
  // domain's Studio calls the run domain headlessly over the shared internal
  // credential (x-facet-token, timing-safe compared in the route) — same
  // convention as /api/ops/: the route carries its own authentication, so the
  // session gate must not intercept it first. Inert (401) with no token.
  // 店面族（establish-ai-native-ecommerce-stack / establish-ai-native-trade-discovery）：
  // 匿名访客没有会话，agent 也没有。身份由 Bearer 里的委托 Grant 承载——网关（或
  // cell 自身的同一份 handler）验签后注入 x-erp-grant-*。会话闸在这里拦等于把
  // 店面变成需要登录，而它的全部意义就是「无账号也能读、无会话也能下单」。
  // 2026-11-26 实测：cell 形态下 /shop 的 POST 被这道闸 401，trade-mcp 全部工具
  // 报 fetch failed / undefined（网关形态没这问题——它的 /shop 注册在闸之前）。
  // 交易委托票桥（establish-ai-native-trade-discovery 5.x）：trade MCP 子进程
  // 无会话，它替 agent 换票。这条路**必须是内部通道**——它的安全边界不是
  // 会话，而是「只为 aud=erp-vertical-api 出票 + 额度只能收窄 + act 必填」，
  // 全在路由里（trade-grant.js）。会话闸在这里拦，等于 agent 永远拿不到票，
  // 订单静默降级为「人下单」（2026-11-26 ego 实测）。
  "/api/trade/grant",
  "/shop/",
  "/api/trial-exec",
  // Run-readout service channel (facet-fleet-run-readout): the facet asks the
  // run domain for a fleet's console over x-facet-token, timing-safe in the
  // route, exactly like /api/trial-exec. Also has a gateway machine door
  // (gateway/run-readout-door.js) because this cell-side array never runs for a
  // request the gateway catch-all has already refused.
  "/api/fleets/run-readout",
  // Mandate verdict channel (add-principal-disclosure-gate 1.5): the runner asks
  // the cell "may this outbound text be sent", over a deployment-injected bearer
  // compared in constant time in the route. Deliberately NOT an internal bridge:
  // the runner is not loopback to the cell, and loosening `isInternalChild` to
  // cover it would create the weakest door in that table. Inert (503) with no
  // token configured — an unconfigured deployment refuses, never allows.
  "/api/actions/mandate-verdict",
  // Marketing conversion collector (close-marketing-funnel): a stranger's
  // browser POSTs page_view / cta_click from the marketing site and has no
  // session. The route is its own gate — origin allowlist + a two-name closed
  // set — and it writes one counter row, never reads anything back. The
  // READ side (/api/marketing/events/summary) is deliberately NOT exempt.
  "/api/marketing/collect",
];

export function normalizeAuthPath(value, fallback) {
  const raw = String(value || "").trim();
  return raw.startsWith("/") && !raw.startsWith("//") && !/\s/.test(raw) ? raw : fallback;
}

const isPublicRequest = (req) => {
  if (!["GET", "HEAD"].includes(req.method)) return false;
  // Express matches routes case-insensitively by default, so the public-path
  // test must normalize the same way: `/API/files` reaches /api/files.
  const p = String(req.path || "").toLowerCase();
  return (
    p === "/api/auth/me" ||
    // Public read-only knowledge publication (openspec: knowledge-publication):
    // the anonymous snapshot under KNOWLEDGE_PUBLIC_DIR, never a live bundle.
    p.startsWith("/api/knowledge/public/") ||
    p === "/login" ||
    p.startsWith("/assets/") ||
    // Pack skill raw-md (add-a2a-agent-serving): the registry fetches
    // skill_md_url ANONYMOUSLY at deploy validation — the gateway's public
    // md route must pass without a session (market bodies, machine-shaped).
    (p.startsWith("/api/packs/") && p.endsWith(".md")) ||
    (!p.startsWith("/api/") && !p.startsWith("/external/"))
  );
};

const isLogtoPublicRequest = (req) => {
  const p = String(req.path || "").toLowerCase();
  if (p === "/api/auth/logout") return true;
  if (!["GET", "HEAD"].includes(req.method)) return false;
  // Pack skill raw-md (add-a2a-agent-serving): the registry fetches
  // skill_md_url ANONYMOUSLY when validating a deploy, so the gateway's
  // public md route must be reachable without a session — market skill
  // bodies are public content, machine-shaped.
  if (p.startsWith("/api/packs/") && p.endsWith(".md")) return true;
  // Public read-only knowledge publication (knowledge-publication): GET/HEAD
  // only, anonymous by design.
  if (p.startsWith("/api/knowledge/public/")) return true;
  return p === "/api/auth/me" || p === "/api/config" || p === "/api/ready" || p === "/login" || p === "/auth/login" || p === "/auth/callback" || p.startsWith("/assets/");
};

// Cross-domain service writes/stream (facet-agui-run-and-review): the facet
// calls these over x-facet-token + x-facet-owner, so the session gate must not
// intercept before the route. Method-precise — a PATCH to the fleet detail is
// exempt, but a GET/PUT/DELETE to the same path is NOT (a browser still needs a
// session; the route keeps enforcing via requireOwnedFleet/resolveUser).
export const AUTH_EXEMPT_SERVICE = [
  { method: "GET", re: /^\/api\/fleet-bridge\/stream$/ },
  { method: "GET", re: /^\/api\/fleet-bridge\/run$/ },
  // Owner-only pending decisions for the mobile inbox (facet-mobile-dispatch):
  // READ-ONLY, token + named owner, same gate as /run and /stream.
  { method: "GET", re: /^\/api\/fleet-bridge\/inbox$/ },
  { method: "POST", re: /^\/api\/fleets\/[^/]+\/decisions\/[^/]+\/(approve|reject|reopen|amend)$/ },
  { method: "POST", re: /^\/api\/fleets\/[^/]+\/start$/ },
  { method: "PATCH", re: /^\/api\/fleets\/[^/]+$/ },
  // Team a2a door (facet-steward-team cross-machine dispatch): a `facet` on
  // another machine calls `POST /api/teams/<handle>/a2a` over a shared
  // `TEAM_A2A_TOKEN` bearer, and it has no browser session to offer. The route
  // is the credential holder — `resolveCallerIdentity` in
  // server/routes/team-cards.js compares that bearer in constant time and
  // answers 401 by itself; the shared-secret adapter is only registered when
  // `TEAM_A2A_TOKEN` is configured. GET is the public card face and returns 404
  // for a private handle, exactly as it does behind a session today.
  { method: "POST", re: /^\/api\/teams\/[^/]+\/a2a$/ },
  { method: "GET", re: /^\/api\/teams\/[^/]+\/a2a$/ },
  // Linked-fleet deletion propagation (propagate-linked-fleet-deletion 4.3):
  // the facet deletes the paired run fleet over the same shared token + owner.
  // Method-precise like the others — only DELETE on the fleet detail skips the
  // session gate; ownership is still enforced by requireOwnedFleet in the route,
  // and member/credential subroutes are not widened.
  { method: "DELETE", re: /^\/api\/fleets\/[^/]+$/ },
];

const isExempt = (req) => {
  const p = req.path;
  if (AUTH_EXEMPT_PREFIXES.some((prefix) => p.startsWith(prefix))) return true;
  return AUTH_EXEMPT_SERVICE.some(({ method, re }) => req.method === method && re.test(p));
};

// Loopback caller check for the in-cell internal bridge. The cron MCP child
// (stdio, spawned by the dsh runtime inside this cell) drives the engine over
// /api/cron; it has no session cookie and no gateway secret, so loopback is
// its credential. Any non-loopback caller still faces the full auth gate —
// the exemption never widens beyond the cell's own node.
const isLoopback = (addr) =>
  addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";

// Exported for routes that enforce their own loopback posture (the local
// roster feed's token-less dev mode). One implementation, so a missed address
// form is fixed in one place rather than in each route's copy.
export const isLoopbackAddress = isLoopback;

// A bridge caller is the cell's OWN child: loopback AND carrying no proxied
// identity. Both halves are required. In hosted mode the gateway proxies every
// real user into their cell from 127.0.0.1 while injecting `x-forwarded-email`
// (gateway/index.js:1107 + gateway/proxy.js:59), so a loopback address alone
// does not tell the child apart from the owner: a real user whose UI gesture
// lands on a bridge path (the fleet drawer's "run now" hits /api/cron/:id/run,
// the board's propose hits /api/actions/propose) would be stamped with the
// bridge's machine identity — and where a route trusts an internal caller's
// body for the acting identity (/api/actions/propose reads `proposerEmail`),
// that is an identity the caller chooses. The absent header is the
// discriminator; a child calls loopback directly and never carries it.
const isInternalChild = (req) =>
  isLoopback(req.socket?.remoteAddress) && !req.headers["x-forwarded-email"];

// The verbs/paths the fleet MCP child drives (agent-fleet-report-lane +
// agent-fleet-decision-lane + agent-fleet-decision-delegate). Exported so the
// runner-facing mount filters on the SAME set — a second hand-written list is
// how a mount ends up exposing more than the bridge it mirrors.
export const FLEET_BRIDGE_PATHS = new Set([
  "/api/fleets/report",
  "/api/fleets/escalate",
  "/api/fleets/dispatch",
  "/api/fleets/deputy/queue",
  "/api/fleets/deputy/resolve",
  "/api/fleets/deputy/escalate-to-owner",
  // 审计官从自己回合提交结论（2026-11-10）。与 deputy 三件同款：归属在服务端
  // 按当次回合的 preset 解析，auditorGuard 再校验那个岗位确实是 auditor。
  "/api/fleets/auditor/verdict",
]);

// Every bridge the gate opens, in one table: the identity each stamps, how it
// matches, and its scope. Each matcher composes the SAME `isInternalChild`
// guard, so a new bridge cannot arrive with a weaker caller test — the failure
// this table fixes was five inline copies of one guard, one of which was
// missing the identity half for eight of ten bridges.
//
// `match` receives the request; `note` is the route-side attribution that keeps
// a forged loopback caller from acting as anyone it names.
export const INTERNAL_BRIDGES = [
  {
    // The cron MCP child (stdio, spawned by the dsh runtime inside this cell)
    // drives the engine over /api/cron.
    email: "cron@internal",
    match: (req) => req.path === "/api/cron" || req.path.startsWith("/api/cron/"),
    note: "routes act on this cell's own jobs",
  },
  {
    // The tool-registry introspection (debug/toolRegistry, added 2026-12-03).
    // The registry lives in this cell's dsh child, so the cell driving it is
    // the only caller that can mean anything by the answer. READ-ONLY: the
    // handler is a GET and returns tool names, never schemas or arguments.
    email: "registry-bridge@internal",
    match: (req) =>
      req.method === "GET"
      && (req.path === "/api/debug/tool-registry" || req.path.startsWith("/api/debug/tool-registry/")),
    note: "read-only introspection of this cell's own runtime",
  },
  {
    // `chart_bind` (add-chart-data-binding): a dsh-plugin tool declaring the data
    // call behind the chart this turn produced. Only ever acts on the CURRENT
    // turn's chart — it cannot name another session's.
    email: "chart-bridge@internal",
    match: (req) => req.path === "/api/resources/bind-declared",
    note: "acts on the current turn's chart only",
  },
  {
    // The delegation MCP child (add-agent-delegation-tools) drives the task
    // engine's manual path.
    email: "delegation@internal",
    match: (req) => req.path.startsWith("/api/delegation/"),
    note: "task engine's manual path, cell-scoped",
  },
  {
    // The architect MCP child (agent-fleet-architect) reads/drafts/applies fleet
    // structure; routes resolve the acting owner from the cell context.
    email: "fleet-architect@internal",
    match: (req) => req.path.startsWith("/api/fleet-architect/"),
    note: "acting owner resolved server-side from the cell context",
  },
  {
    // The steward MCP child (optimize-steward-default-agent) reads/merges the
    // user's own business memory and coarse-searches the market shelf; routes
    // resolve the acting owner from the cell context. No team/market write.
    email: "steward@internal",
    match: (req) => req.path.startsWith("/api/steward/"),
    note: "acting owner resolved server-side; business memory + market read only",
  },
  {
    // The blueprint-author and pack-author MCP children
    // (add-builder-team-templates) land VALIDATION-GREEN drafts into the owner's
    // pools; neither carries an approve/publish/mint verb — the owner's gates in
    // the Studio and the pack editor stay the only paths to effect.
    email: "builder-author@internal",
    match: (req) =>
      req.path.startsWith("/api/blueprint-author/") || req.path.startsWith("/api/pack-author/"),
    note: "draft landing only — no approve/publish/mint verb",
  },
  {
    // The skill-evolution MCP child (add-skill-self-evolution) lands CANDIDATES;
    // propose-only, because evaluate/promote/reject are the owner's gestures and
    // require a real user (which this stamp is not).
    email: "skill-evolution@internal",
    match: (req) => req.method === "POST" && req.path === "/api/skill-evolution/propose",
    note: "propose verb only — evaluate/promote/reject need a real user",
  },
  {
    // The persona-evolution twin (add-persona-self-evolution), same shape.
    email: "persona-evolution@internal",
    match: (req) => req.method === "POST" && req.path === "/api/persona-evolution/propose",
    note: "propose verb only, same rule as the skill lane",
  },
  {
    // `save_to_library` (add-save-to-library-tool): the dsh child ingests
    // workspace files the CURRENT turn produced; the route resolves the session
    // server-side.
    email: "save-bridge@internal",
    match: (req) => req.path === "/api/resources/save-declared",
    note: "session resolved server-side",
  },
  {
    // The actions MCP child (add-wire-line-board D4) creates a proposal for the
    // user named in its per-user profile env. ONE verb, and only a *pending*
    // proposal: approve/reject/query never take this door. Because the route
    // trusts `proposerEmail` from an internal caller, this entry is exactly why
    // the child guard must exclude identity-bearing proxied requests.
    email: "actions-bridge@internal",
    match: (req) => req.method === "POST" && req.path === "/api/actions/propose",
    note: "one verb, pending proposals only; proposer comes from the child's profile env",
  },
  {
    // The fleet MCP child (agent-fleet-report-lane + -decision-lane +
    // -decision-delegate) reports for / escalates from / dispatches as / rules as
    // the post the CURRENT turn runs under. Every route attributes server-side
    // from the running cluster task or live preset, and the deputy routes also
    // require the attributed post to BE the fleet's deputy (deputyGuard).
    email: "fleet-bridge@internal",
    match: (req) => req.method === "POST" && FLEET_BRIDGE_PATHS.has(req.path),
    note: "post attributed server-side; deputy routes guarded by deputyGuard",
  },
  {
    // The input-request MCP child (add-input-request-cards): 提卡 + 等待/重读。
    // 只有一个写动词（提卡）被信任其自报 owner——那是子进程 per-user profile
    // 注入的邮箱，与 actions 桥同一条纪律。作答/取消永远不走这扇门：它们
    // 必须带登录身份，否则分享会话里的人也能替我填表。
    email: "input-request-bridge@internal",
    match: (req) =>
      (req.method === "POST" && req.path === "/api/input-requests") ||
      (req.method === "GET" && /^\/api\/input-requests\/[^/]+(\/wait)?$/.test(req.path)),
    note: "create + read/wait only; owner comes from the child's profile env",
  },
  {
    // Gateway → cell broadcast read-state sync (sync-broadcast-read-state).
    // The gateway owns the zhiyu IM face; this cell owns the aggregate inbox.
    // When a broadcast notice is read over there, the gateway tells this cell
    // so the same notice is not still unread here. Channel-only: the caller
    // presents the shared secret and names the recipient it already
    // authenticated — it never names a cell-internal notification id.
    email: "broadcast-sync@internal",
    match: (req) => req.method === "POST" && req.path === "/api/notifications/read-by-broadcast",
    note: "marks one (broadcast, recipient) read; recipient comes from the gateway's own auth",
  },
  {
    // The notify MCP child (add-broadcast-and-notification-inbox 3.1): reads
    // the owner\'s own notices and acts on a notice\'s declared action. The
    // owner comes from the child\'s per-user profile env, same as the
    // input-request bridge; the action itself runs through the action gate, so
    // this door grants no authority of its own.
    email: "notify-bridge@internal",
    match: (req) =>
      (req.method === "GET" && /^\/api\/notify\/inbox\/[^/]+$/.test(req.path)) ||
      (req.method === "POST" && /^\/api\/notify\/inbox\/[^/]+\/[^/]+\/act$/.test(req.path)) ||
      // memory_notify (memory-plugin-system): the child's own active-send face.
      // The owner is the same injected identity; the route routes by the
      // preset and delivers through the wired channels.
      (req.method === "POST" && /^\/api\/notify\/send\/[^/]+$/.test(req.path)) ||
      (req.method === "GET" && req.path === "/api/notify/reports"),
    note: "reads, action-proposals, active send and work-report reads; owner comes from the child's profile env",
  },
  {
    // The handoff MCP child (chatwoot-ai-handoff 4.1): the agent's own出口 for
    // "I can't answer this, hand it to a person". The child is launched with the
    // bot id it serves, so this bridge trusts only that bot's own escalate path —
    // never a caller naming someone else's bot.
    email: "handoff-bridge@internal",
    match: (req) =>
      req.method === "POST" && /^\/api\/bots\/[^/]+\/escalate$/.test(req.path),
    note: "escalate only; the bot id comes from the child's profile env",
  },
];

// The bridge identity for this request, or null when nothing bridges it.
export function internalBridgeEmail(req) {
  if (!isInternalChild(req)) return null;
  const hit = INTERNAL_BRIDGES.find((bridge) => bridge.match(req));
  return hit ? hit.email : null;
}

// ── runner fleet bridge: the runner pod is NOT loopback ──────────────────────
//
// The fleet MCP child that runs inside an agent-runner pod cannot use either
// half of `isInternalChild`: it is a different pod (not loopback) and it is not
// the cell's own child. Loosening that guard to cover it would create the
// weakest door in the table — the same reasoning `/api/actions/mandate-verdict`
// already records for the runner's other channel.
//
// So this is a SECOND door with its own credential, not a wider first one: a
// deployment-injected bearer (`FLEET_RUNNER_BRIDGE_TOKEN`, constant-time
// compared) that is only consulted for the `/api/runner-fleet/` prefix. What
// it authenticates is the RUNNER, not a person: the per-turn identity still
// travels separately as `turn_token` in the body and is verified against the
// server's own turn table (`resolveAttribution`'s `turnByToken`). That split is
// deliberate — the runner hosts many homes per pod with ONE shared patch, so
// anything identity-shaped in its env would be a signature for every home in
// the pack.
//
// Postures, in the order they are decided:
//   token not configured → 503 "not configured" (inert: a deployment that never
//                          set the token refuses, it never allows),
//   prefix but no/bad bearer → 401,
//   valid bearer → internal identity, request proceeds.
export const RUNNER_FLEET_PREFIX = "/api/runner-fleet/";
export const RUNNER_FLEET_EMAIL = "runner-fleet@internal";

export function isRunnerFleetPath(pathname) {
  const p = String(pathname || "");
  return p === "/api/runner-fleet" || p.startsWith(RUNNER_FLEET_PREFIX);
}

/**
 * Decide the runner-fleet door for one request.
 * Returns null (not this door), "allow", "unconfigured" (503) or "denied" (401).
 * Exported so the gate and its test read the SAME decision function.
 */
export function runnerFleetGate(req, env = process.env) {
  if (!isRunnerFleetPath(req.path)) return null;
  const expected = String(env.FLEET_RUNNER_BRIDGE_TOKEN || "").trim();
  if (!expected) return "unconfigured";
  const header = String(req.headers?.authorization || "");
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!m || !secretMatches(m[1].trim(), expected)) return "denied";
  // A bearer-authenticated runner never carries proxied user identity; if it
  // does, the request is malformed rather than doubly trusted.
  if (req.headers?.["x-forwarded-email"]) return "denied";
  return "allow";
}

// The header the gateway injects alongside the identity headers in hosted mode.
export const GATEWAY_SECRET_HEADER = "x-cloud-gateway-secret";

// Constant-time secret compare. Exported for the exempt routes that carry their
// own authentication (the bot relay's bearer token) — one implementation, so a
// caller-supplied secret is never compared with `===`.
export function secretMatches(provided, expected) {
  if (typeof provided !== "string" || !expected) return false;
  const given = Buffer.from(provided);
  const want = Buffer.from(expected);
  return given.length === want.length && timingSafeEqual(given, want);
}

// The owner email a hosted cell serves (spawner injects CELL_USER_EMAIL), or ""
// outside hosted mode. Machine doors use it to bind a request's subject to the
// cell that received it (fix-cross-tenant-machine-credential-exposure 3.2).
export function cellOwnerEmail() {
  return String(process.env.CELL_USER_EMAIL || "").trim().toLowerCase();
}

// True when the request was addressed to THIS cell by the gateway. A hosted
// cell's CELL_GATEWAY_SECRET is its own per-cell token, so a sibling cell's
// credential is refused. Outside hosted mode there is none to check.
export function callFromOwnCell(headers) {
  const own = String(process.env.CELL_GATEWAY_SECRET || "");
  if (!own) return true;
  return secretMatches(headers?.[GATEWAY_SECRET_HEADER], own);
}

// `trust` is ctx.headerTrust: null outside hosted mode, `{ secret, cellId? }`
// inside it. When set, identity headers count only if the request also carries
// the gateway secret — an unauthorised caller's headers are treated as absent
// entirely, so the request proceeds as unauthenticated rather than as the
// spoofed identity. `cellId` (harden-cell-isolation 1.1) additionally requires
// the presented token to name THIS cell, so a sibling cell's stolen token is
// refused even if it somehow equalled `secret`.
// Normalize an optional-SSO identity's email (trim + lowercase). The overlay
// keys personal bindings by the normalized address — cross-case headers must
// resolve to one row. Forward-auth identities (req.user, cell routing) are
// deliberately NOT normalized: the gateway's canonical spelling is the
// deployment's identity contract.
export function normalizeSsoEmail(user) {
  if (!user?.email) return user;
  return { ...user, email: String(user.email).trim().toLowerCase() };
}

export function userFromHeaders(headers, trust) {
  if (trust && !secretMatches(headers[GATEWAY_SECRET_HEADER], trust.secret)) return null;
  // A cell-bound token names its cell; a token minted for another cell is not
  // this caller's credential (1.1).
  if (trust?.cellId) {
    const claimed = /^([0-9a-f]{16})\./.exec(String(headers[GATEWAY_SECRET_HEADER] || ""));
    if (claimed && claimed[1] !== trust.cellId) return null;
  }
  const email = String(headers["x-forwarded-email"] || "").trim();
  if (!email) return null;
  const groups = String(headers["x-forwarded-groups"] || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  // Business-role assignment (role-system) rides the SAME trust boundary: the
  // secret check above gates the identity pair, so the role headers are only
  // read after it passes. Carried only when present, so an identity arriving
  // without role headers keeps the exact pre-role-system shape. The deployment
  // layout layer (layout-configuration) travels the same way.
  const gatewayAssignment = parseRoleHeaders(headers);
  const gatewayLayout = parseLayoutHeader(headers);
  const identity = gatewayAssignment ? { email, groups, gatewayAssignment } : { email, groups };
  return gatewayLayout ? { ...identity, gatewayLayout } : identity;
}

// The deployment layout layer the gateway stamped (layout-configuration). Raw
// JSON — the cell parses it with the shared validator, so a malformed value
// degrades to "no header" rather than poisoning resolution.
export function parseLayoutHeader(headers) {
  const raw = headers?.[LAYOUT_HEADER];
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// Mini-program platform token (openspec: miniprogram-auth) — the gateway's
// `resolveUser` Bearer branch, same shape. Returns the token-derived identity
// or null; `mp: true` marks the door (the cell sees the email/groups either
// way). Inert without MP credentials (verifyToken returns null). Shared with
// the WebSocket upgrade gate (server/ws.js).
export function mpUserFromToken(ctx, req) {
  const auth = req.headers.authorization;
  if (typeof auth !== "string" || !auth.startsWith("Bearer ")) return null;
  const payload = ctx.mpAuth?.verifyToken(auth.slice(7));
  if (!payload) return null;
  // Steward-kind device tokens share the JWT secret but are reporting-door
  // only (add-cell-lifecycle 4.1) — the gateway's sessionEligibleToken already
  // refuses them, and this is the same door on the cell side.
  if (payload.kind === "steward") return null;
  return { email: payload.email, groups: payload.groups ?? [], mp: true };
}

// Attach the business-role assignment to an identity at the point it enters
// the request (role-system). The assignment source is the gateway's signed
// header when present, else the cell's local store / env seed; the `standard`
// fallback keeps a deployment without any role data byte-identical to before.
// Attach the business-role assignment to an identity at the point it enters
// the request (role-system). The assignment source is the gateway's signed
// header when present, else the cell's local store / env seed; the `standard`
// fallback keeps a deployment without any role data byte-identical to before.
// Exported for the WS connection path, which resolves identity itself.
export function withRoles(ctx, user) {
  if (!user) return user;
  const assignment = resolveAssignment({
    user,
    gatewayAssignment: user.gatewayAssignment ?? null,
    db: ctx.db ?? null,
    env: process.env,
  });
  const { gatewayAssignment: _drop, ...identity } = user;
  const withRolesUser = {
    ...identity,
    roles: { primary: assignment.primary, secondary: assignment.secondary },
    roleAdmin: assignment.admin === true,
    roleSource: assignment.source,
  };
  // Provenance only when true, so every pre-change identity shape is unchanged.
  if (assignment.selfSelected === true) withRolesUser.roleSelfSelected = true;
  // Admission view (role-system D4): identity groups win when present; with
  // none, the roles' mapped groups stand in. Every existing visibility filter
  // reads `user.groups`, so substituting here is what grants role-mapped
  // admission without touching each filter.
  return admissionView(withRolesUser);
}

// Install the HTTP auth gate. forward_auth trusts proxy-injected identity;
// logto verifies the signed session cookie and ignores those headers.
export function registerAuth(ctx) {  ctx.app.use((req, res, next) => {
    const bridgeEmail = internalBridgeEmail(req);
    if (bridgeEmail) {
      req.user = { email: bridgeEmail, internal: true };
      return next();
    }
    // Runner fleet bridge (add-fleet-bridge-endpoint-for-agent-runner 2.1):
    // a different pod, so neither half of `isInternalChild` can hold. Its own
    // bearer decides; identity for the actual report still comes from the
    // per-turn `turn_token`, never from this door.
    const runnerDoor = runnerFleetGate(req);
    if (runnerDoor === "unconfigured") {
      return res.status(503).json({ error: "runner fleet bridge not configured" });
    }
    if (runnerDoor === "denied") {
      return res.status(401).json({ error: "Authentication required" });
    }
    if (runnerDoor === "allow") {
      req.user = { email: RUNNER_FLEET_EMAIL, internal: true };
      return next();
    }
    const headerUser = userFromHeaders(req.headers, ctx.headerTrust);
    if (ctx.authMode === "logto") {
      // A verified MP Bearer token is a second door into the same identity:
      // cookie first (parity with the gateway's resolveUser), token fallback.
      if (isLogtoPublicRequest(req) || isExempt(req)) {
        const user = ctx.logtoAuth?.authenticate(req, res) || mpUserFromToken(ctx, req);
        if (user) req.user = withRoles(ctx, user);
        return next();
      }
      const user = ctx.logtoAuth?.authenticate(req, res) || mpUserFromToken(ctx, req);
      if (!user) {
        if (req.path.startsWith("/api/")) return res.status(401).json({ error: "Authentication required" });
        if (req.accepts("html")) return res.redirect("/login");
        return res.status(401).json({ error: "Authentication required" });
      }
      req.user = withRoles(ctx, user);
      return next();
    }

    if (ctx.authEnabled) {
      // The app's paired-device Bearer is a second door into the same
      // identity under forward_auth too (logto's gate already does this;
      // without it, a forward_auth deployment can't serve the app at all —
      // first acceptance run, 2026-10-27).
      const user = headerUser ?? mpUserFromToken(ctx, req);
      if (isPublicRequest(req) || isExempt(req)) {
        if (user) req.user = withRoles(ctx, user);
        return next();
      }
      if (!user) return res.status(401).json({ error: "Authentication required" });
      req.user = withRoles(ctx, user);
      return next();
    }
    // Optional SSO is an identity overlay only. It never turns auth off into
    // forward-auth, grants admin rights, or changes route authorization.
    // The overlay's email is normalized (trim + lowercase) at the trust
    // boundary: personal bindings are keyed "by normalized SSO email" (the
    // feature contract), so Alice@Corp.COM and alice@corp.com share one row.
    if (ctx.ssoEnabled && headerUser) req.ssoUser = normalizeSsoEmail(headerUser);
    next();
  });

  // Gate for mutating admin routes (LLM provider CRUD, catalog refresh).
  // Open to any client when auth is off.
  // The admin group name(s). Logto deployments name their org role per-product
  // (e.g. platform-admin) to avoid clashing with other services' roles on the
  // same tenant; forward-auth proxies pass whatever group names they like.
  // ADMIN_GROUPS is a comma-separated list; unset = the historical "admin".
  ctx.adminGroups = (process.env.ADMIN_GROUPS || "admin")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  // Admin composition (role-system D3): the stored/header admin flag OR the
  // admin group — the group path is preserved verbatim, so a deployment that
  // never touches the role store answers exactly as before.
  ctx.isAdminUser = (user) =>
    composeAdmin({
      assignment: user?.roleAdmin === true ? { admin: true } : null,
      user,
      adminGroups: ctx.adminGroups,
    });

  ctx.requireAdmin = (req, res) => {
    if (ctx.authEnabled && !ctx.isAdminUser(req.user)) {
      res.status(403).json({ error: "Admin group required" });
      return false;
    }
    return true;
  };

  // MCP mutation gate, deployment-shaped (extension-runtime-management spec):
  // the admin group in shared deployments; the owning user in a per-user
  // hosted cell, whose cell-local configuration store is theirs alone;
  // anyone when auth is off (machine owner, same as requireAdmin).
  const cellUserEmail = ctx.CLOUD_MODE ? String(process.env.CELL_USER_EMAIL || "") : "";
  ctx.cellUserEmail = cellUserEmail;
  ctx.requireMcpManage = (req, res) => {
    if (!ctx.authEnabled) return true;
    if (ctx.isAdminUser(req.user)) return true;
    if (cellUserEmail && req.user?.email === cellUserEmail) return true;
    res.status(403).json({ error: "Admin group or cell ownership required" });
    return false;
  };

  // Snapshot the cell owner's latest groups (write-on-change) so the next
  // cell boot can role-filter the boot MCP patch.
  if (cellUserEmail) {
    ctx.app.use((req, _res, next) => {
      if (req.user?.email === cellUserEmail) noteOwnerGroups(req.user);
      next();
    });
  }
}
