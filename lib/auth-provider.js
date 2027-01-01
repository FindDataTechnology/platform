// auth-provider — 人类身份的可插拔鉴权层（跨机 expose P1：开源可配置 provider）。
//
// 设计要点（见 openspec/specs/cross-machine-expose/spec.md）：
// - 「登录用哪个 IdP」是配置，不是写死的实现。开源默认 `local`（零外部依赖），
//   企业可 `oidc`（通用 OIDC / Logto 只是 preset）、`forward-auth`（复用 nginx /
//   oauth2-proxy 等前置代理的身份头）、`tailscale`（tailnet 身份头）、`none`
//   （仅回环单用户，绝不对外）。
// - 机器身份（Ed25519 节点密钥）与任务授权（签名 delegation grant）不在这里，
//   它们不依赖人类 IdP。
// - 所有模式都收敛成同一个内部身份形状 `{ email, groups, name, provider, via }`；
//   授权裁决（RBAC / expose）只认这个形状，不认 IdP 的 sub。
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const AUTH_MODES = Object.freeze(["local", "oidc", "forward-auth", "tailscale", "none"]);
export const LOCAL_OWNER_EMAIL = "owner@local";
const DEFAULT_SESSION_TTL_SEC = 12 * 3600;
const BOOTSTRAP_TTL_MS = 24 * 3600 * 1000;
const MIN_PASSWORD_LEN = 8;

const b64url = (buf) => Buffer.from(buf).toString("base64url");
const fromB64url = (s) => Buffer.from(String(s), "base64url");

function trimmed(v) {
  return typeof v === "string" ? v.trim() : "";
}

function timingSafeStr(a, b) {
  const ba = Buffer.from(String(a ?? ""));
  const bb = Buffer.from(String(b ?? ""));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/** scrypt 口令哈希（盐由调用方给；hex 形式方便落盘）。导出供单测。 */
export function scryptHash(password, saltHex) {
  return crypto.scryptSync(String(password), Buffer.from(saltHex, "hex"), 32).toString("hex");
}

function parseCsv(v) {
  return String(v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

// ── 配置归一 ────────────────────────────────────────────────────────────────

/**
 * 把环境变量归一成 auth 配置。纯函数。
 * 显式 FACET_AUTH_MODE 优先；否则「配了 OIDC/Logto 就走 oidc，否则 local」。
 * 未知模式抛错（fail-fast，宁可起不来也不静默降级成开放）。
 */
export function resolveAuthConfig(env = process.env) {
  const oidcEnv = {
    preset: trimmed(env.FACET_AUTH_OIDC_PRESET) || (trimmed(env.LOGTO_ENDPOINT) ? "logto" : "generic"),
    issuer: trimmed(env.OIDC_ISSUER) || trimmed(env.LOGTO_ENDPOINT),
    clientId: trimmed(env.OIDC_CLIENT_ID) || trimmed(env.LOGTO_APP_ID),
    clientSecret: trimmed(env.OIDC_CLIENT_SECRET) || trimmed(env.LOGTO_APP_SECRET),
    scopes: trimmed(env.OIDC_SCOPES) || "openid profile email",
    redirectUri: trimmed(env.FACET_AUTH_REDIRECT_URI),
  };
  let mode = trimmed(env.FACET_AUTH_MODE).toLowerCase();
  let source = "env";
  if (!mode) {
    if (oidcEnv.issuer && oidcEnv.clientId) {
      mode = "oidc";
      source = "derived_oidc";
    } else {
      mode = "local";
      source = "default";
    }
  }
  if (!AUTH_MODES.includes(mode)) {
    throw new Error(`FACET_AUTH_MODE=${mode} 不受支持（可选：${AUTH_MODES.join(" / ")}）`);
  }
  const base = {
    mode,
    source,
    sessionTtlSec: Number(env.FACET_AUTH_SESSION_TTL_SEC) > 0 ? Number(env.FACET_AUTH_SESSION_TTL_SEC) : DEFAULT_SESSION_TTL_SEC,
    ownerEmail: trimmed(env.FACET_AUTH_OWNER_EMAIL).toLowerCase() || LOCAL_OWNER_EMAIL,
    ownerEmailExplicit: Boolean(trimmed(env.FACET_AUTH_OWNER_EMAIL)),
  };
  if (mode === "oidc") {
    if (!oidcEnv.issuer || !oidcEnv.clientId) {
      throw new Error("FACET_AUTH_MODE=oidc 需要 OIDC_ISSUER + OIDC_CLIENT_ID（或 LOGTO_ENDPOINT + LOGTO_APP_ID）");
    }
    return { ...base, oidc: oidcEnv };
  }
  if (mode === "forward-auth") {
    return {
      ...base,
      forwardAuth: {
        emailHeader: (trimmed(env.FACET_AUTH_FA_EMAIL_HEADER) || "x-auth-request-email").toLowerCase(),
        userHeader: (trimmed(env.FACET_AUTH_FA_USER_HEADER) || "x-auth-request-user").toLowerCase(),
        groupsHeader: (trimmed(env.FACET_AUTH_FA_GROUPS_HEADER) || "x-auth-request-groups").toLowerCase(),
        secretHeader: (trimmed(env.FACET_AUTH_FA_SECRET_HEADER) || "x-facet-proxy-secret").toLowerCase(),
        secret: trimmed(env.FACET_AUTH_FA_SECRET),
        trustedProxies: parseCsv(env.FACET_AUTH_TRUSTED_PROXIES),
      },
    };
  }
  if (mode === "tailscale") {
    return {
      ...base,
      tailscale: {
        loginHeader: (trimmed(env.FACET_AUTH_TS_HEADER) || "tailscale-user-login").toLowerCase(),
        allow: parseCsv(env.FACET_AUTH_TS_ALLOW).map((s) => s.toLowerCase()),
      },
    };
  }
  return base;
}

// ── 回环 / 可信代理解析（纯函数）─────────────────────────────────────────────

export function isLoopbackAddress(addr) {
  const raw = String(addr ?? "").trim().toLowerCase();
  if (!raw) return false;
  const bare = raw.startsWith("::ffff:") ? raw.slice(7) : raw;
  return bare === "127.0.0.1" || bare === "::1" || bare === "0:0:0:0:0:0:0:1" || bare.startsWith("127.");
}

export function isLoopbackHostHeader(hostHeader) {
  const h = String(hostHeader ?? "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  const name = h.split(":")[0] ?? h;
  return name === "localhost" || name === "127.0.0.1" || name === "::1" || name === "0:0:0:0:0:0:0:1";
}

/** 仅「回环连接 + Host 也是回环」才算本机直连（tailscale serve / 反代进来的请求 Host 不是回环）。 */
export function isDirectLoopbackRequest(req) {
  const addr = req?.socket?.remoteAddress ?? req?.connection?.remoteAddress ?? "";
  if (!isLoopbackAddress(addr)) return false;
  return isLoopbackHostHeader(req?.headers?.host);
}

function ipv4ToInt(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

/** 地址是否命中允许列表（IPv4 精确 / CIDR；空列表 = 仅回环地址）。 */
export function addressInTrustedList(addr, list = []) {
  const bare = String(addr ?? "").toLowerCase().startsWith("::ffff:") ? String(addr).slice(7) : String(addr ?? "").toLowerCase();
  if (!list.length) return isLoopbackAddress(addr);
  const ipNum = ipv4ToInt(bare);
  for (const entry of list) {
    const e = entry.toLowerCase();
    if (e === bare) return true;
    const m = /^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/.exec(e);
    if (m && ipNum !== null) {
      const base = ipv4ToInt(m[1]);
      const bits = Number(m[2]);
      if (base === null || bits < 0 || bits > 32) continue;
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      if ((ipNum & mask) === (base & mask)) return true;
    }
  }
  return false;
}

// ── 会话令牌（HMAC 签名，无状态）──────────────────────────────────────────────

export function signSessionToken(payload, secret) {
  const body = b64url(JSON.stringify(payload));
  const sig = crypto.createHmac("sha256", secret).update(`fs1.${body}`).digest("base64url");
  return `fs1.${body}.${sig}`;
}

export function verifySessionToken(token, secret, { nowMs = Date.now() } = {}) {
  const parts = String(token ?? "").split(".");
  if (parts.length !== 3 || parts[0] !== "fs1") return { ok: false, error: "malformed" };
  const expected = crypto.createHmac("sha256", secret).update(`fs1.${parts[1]}`).digest("base64url");
  if (!timingSafeStr(expected, parts[2])) return { ok: false, error: "bad-signature" };
  let payload;
  try {
    payload = JSON.parse(fromB64url(parts[1]).toString("utf8"));
  } catch {
    return { ok: false, error: "malformed" };
  }
  if (!payload || typeof payload.exp !== "number" || payload.exp * 1000 <= nowMs) return { ok: false, error: "expired" };
  return { ok: true, payload };
}

export function parseCookies(cookieHeader) {
  const out = {};
  for (const part of String(cookieHeader ?? "").split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

// ── OIDC（通用 discovery + PKCE + JWKS）────────────────────────────────────────

export function createPkcePair() {
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

const OIDC_ALGS = {
  RS256: { hash: "sha256" },
  RS384: { hash: "sha384" },
  RS512: { hash: "sha512" },
  PS256: { hash: "sha256", padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 },
  ES256: { hash: "sha256", dsaEncoding: "ieee-p1363" },
  ES384: { hash: "sha384", dsaEncoding: "ieee-p1363" },
  ES512: { hash: "sha512", dsaEncoding: "ieee-p1363" },
};

/**
 * 验证 OIDC id_token（本地验签，不信任未验签的 claims）。返回 { ok, claims } / { ok:false, error }。
 * `jwks` 是 discovery 拿到的 JWKS 对象；`nowSec` 可注入测试。
 */
export function verifyIdToken(idToken, { issuer, clientId, jwks, nowSec = Math.floor(Date.now() / 1000), skewSec = 60 } = {}) {
  const parts = String(idToken ?? "").split(".");
  if (parts.length !== 3) return { ok: false, error: "malformed" };
  let header;
  let claims;
  try {
    header = JSON.parse(fromB64url(parts[0]).toString("utf8"));
    claims = JSON.parse(fromB64url(parts[1]).toString("utf8"));
  } catch {
    return { ok: false, error: "malformed" };
  }
  const alg = OIDC_ALGS[header?.alg];
  if (!alg) return { ok: false, error: "unsupported-alg" };
  const keys = Array.isArray(jwks?.keys) ? jwks.keys : [];
  const jwk = header.kid ? keys.find((k) => k.kid === header.kid) : keys[0];
  if (!jwk) return { ok: false, error: "no-matching-key" };
  let key;
  try {
    key = crypto.createPublicKey({ key: jwk, format: "jwk" });
  } catch {
    return { ok: false, error: "bad-key" };
  }
  let valid = false;
  try {
    const opts = { key };
    if (alg.padding) {
      opts.padding = alg.padding;
      opts.saltLength = alg.saltLength;
    }
    if (alg.dsaEncoding) opts.dsaEncoding = alg.dsaEncoding;
    valid = crypto.verify(alg.hash, Buffer.from(`${parts[0]}.${parts[1]}`), opts, fromB64url(parts[2]));
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, error: "bad-signature" };
  const normIss = (s) => String(s ?? "").replace(/\/+$/, "");
  if (normIss(claims?.iss) !== normIss(issuer)) return { ok: false, error: "bad-issuer" };
  const aud = Array.isArray(claims?.aud) ? claims.aud : [claims?.aud];
  if (!aud.includes(clientId)) return { ok: false, error: "bad-audience" };
  if (typeof claims?.exp !== "number" || claims.exp + skewSec <= nowSec) return { ok: false, error: "expired" };
  if (typeof claims?.nbf === "number" && claims.nbf - skewSec > nowSec) return { ok: false, error: "not-yet-valid" };
  return { ok: true, claims };
}

// ── AuthProvider ─────────────────────────────────────────────────────────────

/**
 * 创建鉴权 provider。`dataDir` 只存 local provider 的 users.json / session-secret
 * 与 bootstrap 令牌；其它 provider 不落盘。`fetchImpl` 可注入供单测。
 */
export function createAuthProvider({ config, dataDir, env = process.env, now = () => Date.now(), fetchImpl = globalThis.fetch, log = console } = {}) {
  if (!config || !AUTH_MODES.includes(config.mode)) throw new Error(`auth provider 配置无效: ${config?.mode}`);
  const mode = config.mode;
  const ttlSec = config.sessionTtlSec || DEFAULT_SESSION_TTL_SEC;
  const secret = trimmed(env.FACET_AUTH_SECRET) || loadOrCreateSecret(path.join(dataDir, "session-secret"));
  const usersFile = path.join(dataDir, "users.json");
  const state = { oidcDiscovery: null, jwks: null, jwksAt: 0 };

  // ── local provider 状态 ──
  function readUsers() {
    try {
      const parsed = JSON.parse(fs.readFileSync(usersFile, "utf8"));
      if (parsed && Array.isArray(parsed.users)) return parsed;
    } catch (e) {
      if (e?.code !== "ENOENT") throw e;
    }
    return { schema: "facet-auth-users/1", users: [], bootstrap: null };
  }
  function writeUsers(data) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${usersFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, usersFile);
  }
  function bootstrapTokenFile() {
    return path.join(dataDir, "bootstrap-token.txt");
  }
  /** 首次启动：没有管理员账号时生成一次性 bootstrap 令牌（24h 有效），写 0600 文件。 */
  function ensureBootstrap() {
    if (mode !== "local") return null;
    const data = readUsers();
    if (data.users.length > 0) return null;
    if (data.bootstrap && data.bootstrap.expiresAt > now()) return { token: null, tokenFile: bootstrapTokenFile() };
    const token = `fbt_${crypto.randomBytes(24).toString("hex")}`;
    data.bootstrap = {
      tokenHash: crypto.createHash("sha256").update(token).digest("hex"),
      createdAt: now(),
      expiresAt: now() + BOOTSTRAP_TTL_MS,
    };
    writeUsers(data);
    fs.writeFileSync(bootstrapTokenFile(), `${token}\n`, { mode: 0o600 });
    return { token, tokenFile: bootstrapTokenFile() };
  }
  /** 本地 CLI 用：读取当前可用的 bootstrap 令牌（不存在返回 null）。 */
  function readBootstrapToken() {
    try {
      return fs.readFileSync(bootstrapTokenFile(), "utf8").trim() || null;
    } catch {
      return null;
    }
  }

  function issueSession(user, { via = mode } = {}) {
    const iat = Math.floor(now() / 1000);
    const payload = {
      sub: user.email,
      email: user.email,
      name: user.name || user.email,
      groups: Array.isArray(user.groups) ? user.groups : [],
      prov: user.provider || mode,
      via,
      iat,
      exp: iat + ttlSec,
    };
    const token = signSessionToken(payload, secret);
    return {
      token,
      cookie: `facet_auth=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ttlSec}`,
      user: { email: payload.email, name: payload.name, groups: payload.groups, provider: payload.prov, via: payload.via },
    };
  }

  // ── OIDC 发现 / JWKS / 换码 ──
  async function oidcDiscovery() {
    if (state.oidcDiscovery) return state.oidcDiscovery;
    const issuer = config.oidc.issuer.replace(/\/+$/, "");
    const res = await fetchImpl(`${issuer}/.well-known/openid-configuration`, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`OIDC discovery ${res.status}`);
    const doc = await res.json();
    if (!doc?.authorization_endpoint || !doc?.token_endpoint || !doc?.jwks_uri) throw new Error("OIDC discovery 缺字段");
    state.oidcDiscovery = doc;
    return doc;
  }
  async function oidcJwks(force = false) {
    if (!force && state.jwks && now() - state.jwksAt < 3600 * 1000) return state.jwks;
    const doc = await oidcDiscovery();
    const res = await fetchImpl(doc.jwks_uri, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`OIDC jwks ${res.status}`);
    state.jwks = await res.json();
    state.jwksAt = now();
    return state.jwks;
  }
  async function oidcAuthorizeUrl({ redirectUri, state: txState, nonce, codeChallenge }) {
    const doc = await oidcDiscovery();
    const u = new URL(doc.authorization_endpoint);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("client_id", config.oidc.clientId);
    u.searchParams.set("redirect_uri", redirectUri);
    u.searchParams.set("scope", config.oidc.scopes);
    u.searchParams.set("state", txState);
    u.searchParams.set("nonce", nonce);
    u.searchParams.set("code_challenge", codeChallenge);
    u.searchParams.set("code_challenge_method", "S256");
    return u.toString();
  }
  async function oidcExchangeCode({ code, redirectUri, codeVerifier }) {
    const doc = await oidcDiscovery();
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: config.oidc.clientId,
      code_verifier: codeVerifier,
    });
    const headers = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
    if (config.oidc.clientSecret) {
      body.set("client_secret", config.oidc.clientSecret);
    }
    const res = await fetchImpl(doc.token_endpoint, { method: "POST", headers, body });
    if (!res.ok) return { ok: false, error: `token-endpoint-${res.status}` };
    const tok = await res.json();
    if (!tok?.id_token) return { ok: false, error: "no-id-token" };
    let verified = verifyIdToken(tok.id_token, {
      issuer: config.oidc.issuer,
      clientId: config.oidc.clientId,
      jwks: await oidcJwks(),
      nowSec: Math.floor(now() / 1000),
    });
    if (!verified.ok && verified.error === "no-matching-key") {
      verified = verifyIdToken(tok.id_token, {
        issuer: config.oidc.issuer,
        clientId: config.oidc.clientId,
        jwks: await oidcJwks(true),
        nowSec: Math.floor(now() / 1000),
      });
    }
    if (!verified.ok) return { ok: false, error: verified.error };
    const c = verified.claims;
    const email = trimmed(c.email || c.preferred_username || c.sub).toLowerCase();
    if (!email) return { ok: false, error: "no-email-claim" };
    return {
      ok: true,
      claims: c,
      user: { email, name: c.name || c.preferred_username || email, groups: Array.isArray(c.groups) ? c.groups : [], provider: "oidc" },
    };
  }

  // ── 登录 / 登出 ──
  async function loginLocal({ email, password, bootstrapToken } = {}) {
    if (mode !== "local") return { ok: false, status: 404, error: "local provider 未启用" };
    const mail = trimmed(email).toLowerCase();
    const pw = String(password ?? "");
    if (!mail || !mail.includes("@")) return { ok: false, status: 400, error: "邮箱格式不正确" };
    const data = readUsers();
    if (data.users.length === 0) {
      const boot = data.bootstrap;
      if (!boot || boot.expiresAt <= now()) {
        ensureBootstrap();
        return { ok: false, status: 401, error: "bootstrap 令牌缺失或已过期，请查看 bootstrap-token.txt 后重试" };
      }
      if (!timingSafeStr(crypto.createHash("sha256").update(String(bootstrapToken ?? "")).digest("hex"), boot.tokenHash)) {
        return { ok: false, status: 401, error: "bootstrap 令牌不正确" };
      }
      if (pw.length < MIN_PASSWORD_LEN) return { ok: false, status: 400, error: `密码至少 ${MIN_PASSWORD_LEN} 位` };
      const salt = crypto.randomBytes(16).toString("hex");
      const user = { email: mail, groups: ["owner"], salt, hash: scryptHash(pw, salt), createdAt: now() };
      data.users.push(user);
      data.bootstrap = null;
      writeUsers(data);
      try {
        fs.rmSync(bootstrapTokenFile(), { force: true });
      } catch {
        /* 令牌文件可能已被删 */
      }
      return { ok: true, ...issueSession(user, { via: "local" }) };
    }
    const user = data.users.find((u) => u.email === mail);
    if (!user) return { ok: false, status: 401, error: "邮箱或密码不正确" };
    const candidate = scryptHash(pw, user.salt);
    if (!timingSafeStr(candidate, user.hash)) return { ok: false, status: 401, error: "邮箱或密码不正确" };
    return { ok: true, ...issueSession(user, { via: "local" }) };
  }

  function logoutCookie() {
    return "facet_auth=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0";
  }

  // ── 身份解析（唯一入口）──
  async function whoami(req) {
    // 1) 会话 cookie（local / oidc 登录后签发）
    const cookies = parseCookies(req?.headers?.cookie);
    if (cookies.facet_auth) {
      const v = verifySessionToken(cookies.facet_auth, secret, { nowMs: now() });
      if (v.ok) {
        const p = v.payload;
        return { email: p.email, name: p.name || p.email, groups: Array.isArray(p.groups) ? p.groups : [], provider: p.prov || "session", via: p.via || "session" };
      }
    }
    // 2) forward-auth：可信代理 + 可选共享密钥头
    if (mode === "forward-auth") {
      const cfg = config.forwardAuth;
      const addr = req?.socket?.remoteAddress ?? "";
      if (!addressInTrustedList(addr, cfg.trustedProxies)) return null;
      if (cfg.secret && !timingSafeStr(req?.headers?.[cfg.secretHeader] ?? "", cfg.secret)) return null;
      const email = trimmed(req?.headers?.[cfg.emailHeader]).toLowerCase();
      if (!email) return null;
      const groups = parseCsv(req?.headers?.[cfg.groupsHeader]);
      const name = trimmed(req?.headers?.[cfg.userHeader]) || email;
      return { email, name, groups, provider: "forward-auth", via: "forward-auth" };
    }
    // 3) tailscale：只信本机 tailscale serve 转进来的身份头
    if (mode === "tailscale") {
      const cfg = config.tailscale;
      const addr = req?.socket?.remoteAddress ?? "";
      if (!isLoopbackAddress(addr)) return null;
      const login = trimmed(req?.headers?.[cfg.loginHeader]).toLowerCase();
      if (!login) return null;
      if (cfg.allow.length && !cfg.allow.some((rule) => (rule.startsWith("@") ? login.endsWith(rule) : login === rule))) return null;
      return { email: login, name: login, groups: [], provider: "tailscale", via: "tailscale" };
    }
    // 4) local / none：本机直连（回环连接 + 回环 Host）隐式 owner
    if (mode === "local" || mode === "none") {
      if (isDirectLoopbackRequest(req)) {
        // local 单管理员模式下，bootstrap 建好的管理员就是本机 owner：本机 CLI 直连与
        // 浏览器登录拿到的必须是同一个账号（否则 CLI 建的机器/服务登录后看不见）。
        let email = config.ownerEmail || LOCAL_OWNER_EMAIL;
        if (mode === "local" && !config.ownerEmailExplicit) {
          try {
            const d = readUsers();
            if (d.users.length > 0) email = d.users[0].email;
          } catch {
            /* 读取失败退回默认 owner */
          }
        }
        return { email, name: email, groups: ["owner"], provider: mode, via: "loopback" };
      }
    }
    return null;
  }

  /** 给浏览器 / CLI 看的公开配置（不含任何密钥）。 */
  function describe() {
    let bootstrapRequired = false;
    if (mode === "local") {
      try {
        bootstrapRequired = readUsers().users.length === 0;
      } catch {
        bootstrapRequired = true;
      }
    }
    return {
      mode,
      source: config.source,
      ownerEmail: config.ownerEmail,
      sessionTtlSec: ttlSec,
      bootstrapRequired,
      bootstrapTokenFile: mode === "local" && bootstrapRequired ? bootstrapTokenFile() : null,
      providers: {
        local: { enabled: mode === "local", credentialsUrl: "/api/expose/auth/local/login" },
        oidc: { enabled: mode === "oidc", preset: mode === "oidc" ? config.oidc.preset : null, loginUrl: "/api/expose/auth/oidc/login" },
        forwardAuth: { enabled: mode === "forward-auth", trustedProxyCount: mode === "forward-auth" ? config.forwardAuth.trustedProxies.length : 0 },
        tailscale: { enabled: mode === "tailscale" },
        none: { enabled: mode === "none" },
      },
    };
  }

  // local 模式：首次启动即准备好 bootstrap 令牌文件（幂等）
  if (mode === "local") {
    try {
      ensureBootstrap();
    } catch (e) {
      log?.warn?.(`[auth] bootstrap 初始化失败: ${e?.message || e}`);
    }
  }

  return {
    mode,
    config,
    whoami,
    describe,
    issueSession,
    loginLocal,
    logoutCookie,
    ensureBootstrap,
    readBootstrapToken,
    bootstrapTokenFile,
    oidcAuthorizeUrl,
    oidcExchangeCode,
  };
}

function loadOrCreateSecret(file) {
  try {
    const s = fs.readFileSync(file, "utf8").trim();
    if (s.length >= 32) return s;
  } catch (e) {
    if (e?.code !== "ENOENT") throw e;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const s = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(file, `${s}\n`, { mode: 0o600 });
  return s;
}
