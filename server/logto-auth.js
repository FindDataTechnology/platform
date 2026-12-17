import {
  createHash,
  createPublicKey,
  randomBytes,
  verify,
} from "node:crypto";
import {
  clearCookie,
  parseCookies,
  sessionCookie,
  verifySessionCookie,
  verifySignedCookie,
  STATE_TTL_MS,
} from "./session.js";
import { fetchWithTimeout, isRetryableFetchError, isRetryableHttpStatus } from "../lib/fetch-with-timeout.js";

const SESSION_COOKIE = "paas_session";
const STATE_COOKIE = "paas_oauth_state";
// Two independent Logto scopes: `organizations` yields the org IDs, while
// `organization_roles` yields "<org_id>:<role_name>" — the only place a role's
// NAME appears. Requesting just the first leaves mapGroups() with org IDs and
// no group names, so an ADMIN_GROUPS entry can never match.
const ORGANIZATION_SCOPE = "urn:logto:scope:organizations";
const ORGANIZATION_ROLES_SCOPE = "urn:logto:scope:organization_roles";

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

function decodeJson(value) {
  return JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function requestBase(req, configured) {
  if (configured) return configured.replace(/\/+$/, "");
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "http").split(",")[0].trim();
  return `${proto}://${req.headers.host}`;
}

// Same-origin return path for the post-login redirect: relative, one leading
// "/", not "//" (protocol-relative = open redirect). An absolute URL counts
// only when its origin IS this deployment's — the web client passes
// window.location.href verbatim — and is reduced to its path. Anything else
// (other hosts, non-URLs) → "/".
function safeReturnPath(value, base) {
  if (typeof value !== "string" || value === "") return "/";
  if (/^\/(?!\/)/.test(value)) return value;
  try {
    const url = new URL(value);
    if (base && url.origin === new URL(base).origin) return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    /* not an absolute URL */
  }
  return "/";
}

// ui_locales passthrough: any ≤10-char [a-zA-Z-] value; Logto ignores unknowns.
function safeUiLocales(value) {
  if (typeof value !== "string" || !/^[a-zA-Z-]{1,10}$/.test(value)) return undefined;
  return value;
}

function isPublicClient(config) {
  return config.LOGTO_CLIENT_TYPE === "public";
}

function tokenError(res, kind = "token") {
  res.redirect(`/?auth_error=${kind}`);
}

function redirectUrl(discovery, params) {
  const url = new URL(discovery.authorization_endpoint);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, value);
  }
  return url.toString();
}

// Outbound call discipline: every Logto face (discovery, JWKS, token endpoint)
// rides the shared deadline wrapper (default env bound) — a stalled IdP fails
// the sign-in as a retryable failure instead of hanging the browser redirect;
// fetchImpl stays the test seam.
async function fetchJson(fetchImpl, url, options) {
  const response = await fetchWithTimeout(url, options, { fetchImpl });
  // LogtoRequestError (not a bare Error) so the boot retry below can tell a
  // transient 5xx/429 from a semantic 4xx. Message shape is unchanged.
  if (!response.ok) throw new LogtoRequestError(`Logto HTTP ${response.status}`, response.status);
  return response.json();
}

// Boot-time discovery is the one place where a SINGLE transient network blip is
// fatal: createLogtoAuth runs before the server listens, so one 10s timeout
// exits the process and kubelet restarts the whole platform — every cell with
// it (fd-prod 2026-11-08: three consecutive restarts on
// auth.finddatatech.cloud/oidc/.well-known/openid-configuration, which also
// takes the admin surface down while it retries). Retry the TRANSIENT classes
// (timeout, connect/DNS failure, 408/429/5xx) with bounded backoff; semantic
// failures (bad config, incomplete discovery, 4xx) still fail fast so a real
// misconfiguration stays loud instead of becoming a slow crash loop.
class LogtoRequestError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "LogtoRequestError";
    this.status = status;
  }
}

function retryable(err) {
  if (err instanceof LogtoRequestError) return isRetryableHttpStatus(err.status);
  return isRetryableFetchError(err);
}

async function fetchJsonWithRetry(fetchImpl, url, options, { attempts = 5, backoffMs = 1000, log = console } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= Math.max(1, attempts); attempt += 1) {
    try {
      return await fetchJson(fetchImpl, url, options);
    } catch (err) {
      lastError = err;
      if (attempt === attempts || !retryable(err)) break;
      const delay = backoffMs * 2 ** (attempt - 1);
      log.warn(
        `[auth] ${url} failed (${err?.message || err}); retry ${attempt}/${attempts - 1} in ${delay}ms`,
      );
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastError;
}

function keyForHeader(header, jwks) {
  const key = jwks.keys?.find((candidate) => candidate.kid === header.kid);
  if (!key) throw new Error("Logto JWKS key not found");
  return createPublicKey({ key, format: "jwk" });
}

// JWS alg -> the digest Node needs. ECDSA signatures are verified in JWS encoding
// (raw r||s, "ieee-p1363"), not DER; dsaEncoding is ignored for RSA, so RS256 rides
// the same call. Logto's stock tenant key signs ES384 — supporting only
// RS256/ES256 rejects every token it issues.
const ID_TOKEN_ALGS = { RS256: "sha256", ES256: "sha256", ES384: "sha384", ES512: "sha512" };

function verifyIdToken(token, discovery, clientId, nonce, now = Date.now()) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new Error("Invalid ID token");
  const header = decodeJson(parts[0]);
  const payload = decodeJson(parts[1]);
  const signature = Buffer.from(parts[2], "base64url");
  const hash = ID_TOKEN_ALGS[header.alg];
  if (!hash) throw new Error("Unsupported ID token algorithm");
  const discoveryKeys = discovery.jwks || {};
  const key = keyForHeader(header, discoveryKeys);
  if (!verify(hash, Buffer.from(`${parts[0]}.${parts[1]}`), { key, dsaEncoding: "ieee-p1363" }, signature)) {
    throw new Error("Invalid ID token signature");
  }
  const audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud].filter(Boolean);
  if (payload.iss !== discovery.issuer || !audience.includes(clientId)) throw new Error("Invalid ID token claims");
  if (!Number.isFinite(payload.exp) || payload.exp <= now / 1000) throw new Error("Expired ID token");
  if (!nonce || typeof nonce !== "string" || payload.nonce !== nonce) throw new Error("Invalid ID token nonce");
  return payload;
}

// Role names are group names. A namespaced role (`finance:admin`) is a
// DIFFERENT group from the platform's bare `admin`: shortening it would let any
// unrelated sub-group grant deployment administration. Case is normalized on
// both sides because IdP consoles and platform config disagree on it.
const ROLE_GROUP_ALIASES = { creator: "creators" };

function groupName(value) {
  if (typeof value !== "string") return "";
  return value.trim().toLowerCase();
}

function mapGroups(claims) {
  const organizations = Array.isArray(claims.organizations) ? claims.organizations : [];
  const roles = Array.isArray(claims.organization_roles) ? claims.organization_roles : [];
  const groups = [];
  for (const org of organizations) {
    const name = groupName(org);
    if (name) groups.push(name);
  }
  for (const role of roles) {
    const name = groupName(role);
    if (name) groups.push(ROLE_GROUP_ALIASES[name] ?? name);
  }
  return unique(groups);
}

export async function createLogtoAuth(config, { fetchImpl = fetch } = {}) {
  const mode = config.AUTH_MODE;
  if (mode !== "logto") return null;
  const endpoint = String(config.LOGTO_ENDPOINT || "").replace(/\/+$/, "");
  const clientId = String(config.LOGTO_APP_ID || "").trim();
  const clientSecret = String(config.LOGTO_APP_SECRET || "").trim();
  const publicClient = isPublicClient(config);
  if (!endpoint || !clientId || (publicClient ? false : !clientSecret)) {
    throw new Error("AUTH_MODE=logto requires LOGTO_ENDPOINT, LOGTO_APP_ID, and LOGTO_APP_SECRET for confidential clients");
  }

  const discoveryUrl = endpoint.endsWith("/oidc")
    ? `${endpoint}/.well-known/openid-configuration`
    : `${endpoint}/oidc/.well-known/openid-configuration`;
  const attempts = Number(config.LOGTO_DISCOVERY_ATTEMPTS || 5);
  const backoffMs = Number(config.LOGTO_DISCOVERY_BACKOFF_MS || 1000);
  const retryOpts = { attempts: Number.isFinite(attempts) && attempts > 0 ? attempts : 5, backoffMs: Number.isFinite(backoffMs) && backoffMs >= 0 ? backoffMs : 1000 };
  // Degraded boot (platform-idp-degraded-boot): a long IdP outage must not take
  // the whole platform down. The OLD behaviour here was fatal by construction —
  // fetchJsonWithRetry exhausted (≈31s) → throw → process exit → kubelet
  // CrashLoop, and every NON-login face (projects, the tide board, knowledge,
  // the MCP proxy) died with the login face (live 2026-12-17: a ~20min
  // auth.finddatatech.cloud 500 502'd platform.finddatatech.cloud for the whole
  // window). Now: a TRANSIENT discovery/jwks failure at boot flips the identity
  // face to `degraded`, the server still listens, login routes answer 503 naming
  // idp_unreachable, and discovery is retried in the background — recovering to
  // ok in-process, no pod restart. A SEMANTIC failure (bad config, incomplete
  // discovery, a non-retryable 4xx) still throws so a real misconfiguration
  // stays loud instead of becoming a silent login-less deployment.
  let discovery = null;
  let jwks = null;
  let degraded = false;
  let degradedReason = null;
  const rawRetryInterval = Number(config.LOGTO_RETRY_INTERVAL_MS);
  const retryIntervalMs = Number.isFinite(rawRetryInterval) && rawRetryInterval > 0 ? rawRetryInterval : 60_000;

  // One discovery+jwks round-trip. Never throws: it returns { ok }, or
  // { ok:false, semantic:true, error } for a failure that will not self-heal,
  // or { ok:false } (degraded=true) for a transient IdP failure.
  async function attemptBootstrap() {
    try {
      const d = await fetchJsonWithRetry(fetchImpl, discoveryUrl, undefined, retryOpts);
      if (!d.authorization_endpoint || !d.token_endpoint || !d.jwks_uri) {
        throw new Error("Logto OIDC discovery response is incomplete");
      }
      const j = await fetchJsonWithRetry(fetchImpl, d.jwks_uri, undefined, retryOpts);
      discovery = d;
      jwks = j;
      degraded = false;
      degradedReason = null;
      return { ok: true };
    } catch (err) {
      if (!retryable(err)) return { ok: false, semantic: true, error: err };
      degraded = true;
      degradedReason = err?.message || String(err);
      return { ok: false };
    }
  }

  // Background retry tick (platform-idp-degraded-boot item 2). Stops on success,
  // stops on a semantic error (it will not self-heal and looping buries the log),
  // keeps looping on a transient error. unref'd so it never blocks process exit.
  let retryTimer = null;
  function scheduleRetry() {
    if (!degraded) return;
    retryTimer = setTimeout(async () => {
      if (!degraded) return;
      const r = await attemptBootstrap();
      if (r.ok) {
        console.log("[auth] Logto discovery recovered; identity face is ok");
        return;
      }
      if (r.semantic) {
        console.error(`[auth] Logto discovery semantic error; identity stays degraded, retry stopped: ${r.error?.message || r.error}`);
        return;
      }
      if (degraded) scheduleRetry();
    }, retryIntervalMs);
    retryTimer.unref?.();
  }

  // Public retry seam (tests + operator-triggered refresh): returns whether the
  // identity face is ok after the attempt. Transient failures stay degraded; a
  // semantic error is surfaced so a misconfig does not masquerade as an outage.
  async function retryDiscovery() {
    const r = await attemptBootstrap();
    if (r.ok) console.log("[auth] Logto discovery recovered; identity face is ok");
    if (r.semantic) throw r.error;
    return r.ok;
  }

  const first = await attemptBootstrap();
  if (!first.ok) {
    if (first.semantic) throw first.error;
    console.warn(
      `[auth] Logto discovery unavailable at boot; starting in degraded identity mode (reason: ${degradedReason}); non-login routes served, login routes answer 503 idp_unreachable, discovery retried every ${retryIntervalMs}ms`,
    );
    scheduleRetry();
  }
  const sessionSecret = await config.resolveSessionSecret();
  const ttlMs = Math.max(1, Number(config.SESSION_TTL_HRS || 24)) * 60 * 60 * 1000;
  // Absolute lifetime: sliding renewal may never take a session past this.
  // It is also how long a stale IdP claim set (groups/admin) can survive —
  // at the cap the user re-authenticates and the claims are re-fetched.
  const configuredAbsolute = Number(config.SESSION_ABSOLUTE_TTL_HRS || 0) * 60 * 60 * 1000;
  const absoluteTtlMs = Math.max(ttlMs, configuredAbsolute || ttlMs);
  // Server-side revocation epoch by email: sessions issued before the epoch
  // are dead even though their cookie still verifies (logout, fix-session-revocation).
  // shortcut: process-local map (one cell = one process); move to a shared
  // store if several replicas ever verify the same cookie.
  const revokedAt = new Map();
  const endSessionEnabled = config.LOGTO_END_SESSION === "true";

  function secureCookie(req) {
    return requestBase(req, config.PAAS_BASE_URL).startsWith("https://") || req.secure;
  }

  function sessionFromCookie(header, now = Date.now()) {
    const value = parseCookies(header)[SESSION_COOKIE];
    const payload = value ? verifySessionCookie(value, sessionSecret, now) : null;
    if (!payload || !Number.isFinite(payload.iat)) return null;
    if (payload.iat * 1000 + absoluteTtlMs <= now) return null;
    const revoked = revokedAt.get(payload.email);
    if (revoked && payload.iat < revoked) return null;
    return payload;
  }

  function slideCookie(req, res, payload) {
    if (!payload || payload.exp * 1000 > Date.now() + ttlMs / 2) return;
    const exp = Math.min(
      Math.floor(Date.now() / 1000) + ttlMs / 1000,
      payload.iat + absoluteTtlMs / 1000,
    );
    if (exp <= payload.exp) return;
    const renewed = { ...payload, exp };
    res.append("Set-Cookie", sessionCookie(SESSION_COOKIE, renewed, sessionSecret, Math.max(0, (exp - Date.now() / 1000) * 1000), secureCookie(req)));
  }

  async function login(req, res) {
    // Degraded boot: no discovery, so no authorization_endpoint to redirect to.
    // Answer 503 naming the cause rather than throwing (the handler would crash
    // on `new URL(undefined)`) or silently redirecting to a dead IdP.
    if (degraded) return res.status(503).json({ error: "idp_unreachable", reason: "idp_unreachable" });
    const state = base64url(randomBytes(24));
    const nonce = base64url(randomBytes(24));
    const codeVerifier = publicClient ? base64url(randomBytes(32)) : null;
    const codeChallenge = codeVerifier ? base64url(createHash("sha256").update(codeVerifier).digest()) : null;
    const redirectUri = `${requestBase(req, config.PAAS_BASE_URL)}/auth/callback`;
    const rd = safeReturnPath(req.query.rd, requestBase(req, config.PAAS_BASE_URL));
    const uiLocales = safeUiLocales(req.query.ui_locales);
    const statePayload = { typ: "oauth_state", state, nonce, codeVerifier, rd, exp: Math.floor(Date.now() / 1000) + STATE_TTL_MS / 1000 };
    res.append("Set-Cookie", sessionCookie(STATE_COOKIE, statePayload, sessionSecret, STATE_TTL_MS, secureCookie(req)));
    res.redirect(redirectUrl(discovery, {
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: ["openid", "profile", "email", ORGANIZATION_SCOPE, ORGANIZATION_ROLES_SCOPE].join(" "),
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: codeChallenge ? "S256" : undefined,
      ui_locales: uiLocales,
    }));
  }

  async function callback(req, res) {
    // Degraded boot: token exchange and JWKS verification both need discovery,
    // which is absent — answer 503 idp_unreachable instead of crashing on a
    // null discovery or failing the JWKS check with an unhelpful token error.
    if (degraded) return res.status(503).json({ error: "idp_unreachable", reason: "idp_unreachable" });
    const cookies = parseCookies(req.headers.cookie);
    const statePayload = cookies[STATE_COOKIE] ? verifySignedCookie(cookies[STATE_COOKIE], sessionSecret) : null;
    res.append("Set-Cookie", clearCookie(STATE_COOKIE, secureCookie(req)));
    // Type + non-empty state on BOTH sides. Without this a session cookie
    // (same signer, same format) could stand in for the state cookie, and a
    // callback with no `state` compared undefined===undefined as a match.
    const stateParam = req.query.state;
    if (
      !statePayload ||
      statePayload.typ !== "oauth_state" ||
      typeof stateParam !== "string" || !stateParam ||
      statePayload.state !== stateParam
    ) {
      return tokenError(res, "state");
    }
    if (!req.query.code) return tokenError(res);

    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code: req.query.code,
      redirect_uri: `${requestBase(req, config.PAAS_BASE_URL)}/auth/callback`,
      client_id: clientId,
    });
    if (publicClient) {
      if (!statePayload.codeVerifier) return tokenError(res);
      body.set("code_verifier", statePayload.codeVerifier);
    } else {
      body.set("client_secret", clientSecret);
    }

    try {
      const tokens = await fetchJson(fetchImpl, discovery.token_endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      });
      const claims = verifyIdToken(tokens.id_token, { ...discovery, jwks }, clientId, statePayload.nonce);
      const email = claims.email;
      if (!email) throw new Error("ID token has no email");
      const sessionPayload = { email, groups: mapGroups(claims), iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + ttlMs / 1000 };
      res.append("Set-Cookie", sessionCookie(SESSION_COOKIE, sessionPayload, sessionSecret, ttlMs, secureCookie(req)));
      res.redirect(safeReturnPath(statePayload.rd, requestBase(req, config.PAAS_BASE_URL)));
    } catch (error) {
      console.error("[logto] callback failed:", error.message);
      tokenError(res);
    }
  }

  async function logout(req, res) {
    // Clearing the browser cookie is not revocation: a copied cookie would
    // still verify until exp. Bump this identity's epoch first.
    const user = sessionFromCookie(req.headers.cookie);
    if (user?.email) revokedAt.set(user.email, Math.floor(Date.now() / 1000));
    res.append("Set-Cookie", clearCookie(SESSION_COOKIE, secureCookie(req)));
    // Degraded boot (or end-session off / endpoint absent): the session cookie is
    // already revoked above; skip the IdP end-session redirect (no discovery to
    // build it from) and just return home.
    if (degraded || !endSessionEnabled || !discovery?.end_session_endpoint) return res.redirect("/");
    const url = new URL(discovery.end_session_endpoint);
    // Logto honors post_logout_redirect_uri only when the request names the
    // client: without client_id the flow dead-ends on its sign-out success
    // page instead of returning here (live-probed 2026-10-03).
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("post_logout_redirect_uri", `${requestBase(req, config.PAAS_BASE_URL)}/`);
    res.redirect(url.toString());
  }

  function register(app) {
    app.get("/auth/login", login);
    app.get("/auth/callback", callback);
    app.get("/api/auth/logout", logout);
    app.post("/api/auth/logout", logout);
  }

  return {
    register,
    userFromCookie: sessionFromCookie,
    authenticate(req, res) {
      const user = sessionFromCookie(req.headers.cookie);
      slideCookie(req, res, user);
      return user;
    },
    // Live view: after an in-process recovery the caller sees the new discovery,
    // not the null captured at a degraded boot. Getter (not a value) so it tracks
    // the closure reassignment made by attemptBootstrap.
    get discovery() { return discovery; },
    // Identity face state for /api/health (platform-idp-degraded-boot item 3).
    identityState() { return degraded ? "degraded" : "ok"; },
    identityReason() { return degradedReason; },
    retryDiscovery,
  };
}

// /api/health identity slice (platform-idp-degraded-boot item 3 / spec scenario
// "boot during an IdP outage": health.identity=degraded). Pure so the response
// SHAPE the edge probes is pinned by tests, not by an inline literal in server.js.
// `ok` when auth is off (no logtoAuth at all — no IdP dependency to degrade).
function healthIdentity(auth) {
  const identity = auth?.identityState?.() ?? "ok";
  if (identity !== "degraded") return { identity };
  return { identity, identityReason: auth?.identityReason?.() ?? "idp_unreachable" };
}

export { healthIdentity, mapGroups, verifyIdToken };
