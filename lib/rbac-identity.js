// ── RBAC 短期签名身份凭证（规则层 P2 / 可信身份边界）────────────────────────
//
// `x-facet-agent-id` / `x-fleet-*` 这类头只是入口坐标：入口后面若没有先做
// 鉴权/剥离，外部调用方随便写一个 agent id 就能冒充别人。进入公网/多租户
// 之前，主体坐标必须由可信入口签发成短期凭证，RBAC 只认验签通过的主体。
//
// 形态：`rbac1.<base64url(payload)>.<base64url(hmac-sha256)>`
//   · HMAC-SHA256，密钥来自 `RBAC_IDENTITY_SECRET`（建议 ≥32 字节）；
//   · payload 只带主体坐标（kind/id/teamId/roleId/ownerId/persona/fleetId/
//     memberId）+ iat/exp/iss/aud，不放策略；
//   · 默认 TTL 15 分钟，最大 24 小时；过期、签名不对、字段非法一律 fail-closed；
//   · 可选严格模式：`RBAC_IDENTITY_REQUIRE=1` 时没有凭证的身份头直接拒。
//
// 纯函数模块（不碰 DB/env，除 CLI 外），Facet / Platform / MCP adapter 共用。

import { createHmac, timingSafeEqual } from "node:crypto";

const TOKEN_PREFIX = "rbac1";
const DEFAULT_TTL_SEC = 15 * 60;
const MAX_TTL_SEC = 24 * 60 * 60;
const CLOCK_SKEW_SEC = 60;
const KINDS = new Set(["user", "agent", "team", "role", "service"]);
const PRINCIPAL_FIELDS = ["kind", "id", "teamId", "roleId", "ownerId", "persona", "fleetId", "memberId"];

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromB64url(str) {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  return Buffer.from(str.replace(/-/g, "+").replace(/_/g, "/") + pad, "base64");
}

function requireSecret(secret) {
  const s = typeof secret === "string" ? secret : "";
  if (s.length < 16) throw new TypeError("RBAC_IDENTITY_SECRET 至少 16 个字符");
  return s;
}

function cleanPrincipal(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("principal 必须是对象");
  }
  const kind = typeof input.kind === "string" ? input.kind.trim() : "";
  const id = typeof input.id === "string" ? input.id.trim() : "";
  if (!KINDS.has(kind)) throw new TypeError(`不支持的 principal.kind: ${kind || "(空)"}`);
  if (!id) throw new TypeError("principal.id 不能为空");
  const out = { kind, id };
  for (const key of PRINCIPAL_FIELDS) {
    if (key === "kind" || key === "id") continue;
    const v = input[key];
    if (typeof v === "string" && v.trim()) out[key] = v.trim();
    else if (v != null && v !== "") throw new TypeError(`principal.${key} 必须是字符串`);
  }
  return out;
}

function signBody(body, secret) {
  return b64url(createHmac("sha256", secret).update(body).digest());
}

/**
 * 签发主体凭证。返回 compact token 字符串。
 * @param {object} principal {kind,id,teamId?,roleId?,ownerId?,persona?,fleetId?,memberId?}
 * @param {{secret:string, ttlSec?:number, now?:number, issuer?:string, audience?:string|null}} opts
 */
export function signIdentity(principal, { secret, ttlSec = DEFAULT_TTL_SEC, now = Date.now(), issuer = "facet", audience = null } = {}) {
  const key = requireSecret(secret);
  const p = cleanPrincipal(principal);
  const ttl = Number(ttlSec);
  if (!Number.isFinite(ttl) || ttl < 1 || ttl > MAX_TTL_SEC) {
    throw new TypeError(`ttlSec 必须在 1..${MAX_TTL_SEC} 秒之间`);
  }
  const iat = Math.floor(Number(now) / 1000);
  if (!Number.isFinite(iat) || iat <= 0) throw new TypeError("now 非法");
  const payload = { v: 1, ...p, iat, exp: iat + Math.floor(ttl), iss: String(issuer || "facet") };
  if (audience) payload.aud = String(audience);
  const body = b64url(JSON.stringify(payload));
  const sig = signBody(body, key);
  return `${TOKEN_PREFIX}.${body}.${sig}`;
}

/**
 * 验签并校验声明。成功 `{ok:true, principal, payload}`；失败 `{ok:false, code, error}`。
 * 失败原因分级：MALFORMED / BAD_SIGNATURE / EXPIRED / NOT_YET_VALID / BAD_CLAIMS / BAD_AUDIENCE。
 */
export function verifyIdentityToken(token, { secret, now = Date.now(), expectedAudience = null, maxTtlSec = MAX_TTL_SEC } = {}) {
  const fail = (code, error) => ({ ok: false, code, error });
  if (typeof token !== "string" || !token.trim()) return fail("MALFORMED", "缺少身份凭证");
  let key;
  try {
    key = requireSecret(secret);
  } catch (e) {
    return fail("SECRET_INVALID", e.message);
  }
  const raw = token.trim();
  const parts = raw.split(".");
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) return fail("MALFORMED", "身份凭证格式非法");
  const [, body, sig] = parts;
  if (!body || !sig) return fail("MALFORMED", "身份凭证格式非法");
  let expected;
  try {
    expected = Buffer.from(signBody(body, key), "utf8");
  } catch {
    return fail("MALFORMED", "身份凭证格式非法");
  }
  const given = Buffer.from(sig, "utf8");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return fail("BAD_SIGNATURE", "身份凭证签名不匹配");
  }
  let payload;
  try {
    payload = JSON.parse(fromB64url(body).toString("utf8"));
  } catch {
    return fail("MALFORMED", "身份凭证载荷不是合法 JSON");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return fail("MALFORMED", "身份凭证载荷不是对象");
  }
  if (payload.v !== 1) return fail("BAD_CLAIMS", "身份凭证版本不支持");
  const nowSec = Math.floor(Number(now) / 1000);
  if (!Number.isFinite(nowSec)) return fail("BAD_CLAIMS", "校验时间非法");
  if (!Number.isFinite(payload.iat) || !Number.isFinite(payload.exp)) {
    return fail("BAD_CLAIMS", "身份凭证缺少 iat/exp");
  }
  if (payload.exp <= nowSec) return fail("EXPIRED", "身份凭证已过期");
  if (payload.iat > nowSec + CLOCK_SKEW_SEC) return fail("NOT_YET_VALID", "身份凭证签发时间在未来");
  const max = Number.isFinite(Number(maxTtlSec)) ? Math.max(1, Number(maxTtlSec)) : MAX_TTL_SEC;
  if (payload.exp - payload.iat > max) return fail("BAD_CLAIMS", `身份凭证有效期超过上限 ${max}s`);
  if (expectedAudience != null && String(payload.aud ?? "") !== String(expectedAudience)) {
    return fail("BAD_AUDIENCE", "身份凭证受众不匹配");
  }
  let principal;
  try {
    principal = cleanPrincipal(payload);
  } catch (e) {
    return fail("BAD_CLAIMS", e.message);
  }
  return { ok: true, principal, payload };
}

function headerValue(headers, name) {
  if (!headers || typeof headers !== "object") return "";
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== lower) continue;
    if (Array.isArray(v)) return v[0] != null ? String(v[0]) : "";
    return v != null ? String(v) : "";
  }
  return "";
}

/** 从请求头取凭证：优先 `x-rbac-identity`，其次 `Authorization: Bearer rbac1.…`。 */
export function tokenFromHeaders(headers = {}) {
  const direct = headerValue(headers, "x-rbac-identity").trim();
  if (direct) return direct;
  const auth = headerValue(headers, "authorization").trim();
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (m && m[1].trim().startsWith(`${TOKEN_PREFIX}.`)) return m[1].trim();
  return "";
}

/**
 * 校验请求头里的身份凭证。
 * @param {object} headers
 * @param {{secret?:string|null, require?:boolean, expectedAudience?:string|null, now?:number, maxTtlSec?:number}} opts
 * @returns {{ok:true, principal:object|null, source:"token"|"none", payload?:object} | {ok:false, code:string, error:string}}
 */
export function verifyIdentityHeaders(headers = {}, { secret = null, require = false, expectedAudience = null, now = Date.now(), maxTtlSec } = {}) {
  const token = tokenFromHeaders(headers);
  if (!token) {
    if (require) return { ok: false, code: "RBAC_IDENTITY_REQUIRED", error: "缺少 RBAC 身份凭证（x-rbac-identity 或 Authorization: Bearer rbac1.…）" };
    return { ok: true, principal: null, source: "none" };
  }
  const out = verifyIdentityToken(token, { secret, now, expectedAudience, maxTtlSec });
  if (!out.ok) return out;
  return { ok: true, principal: out.principal, source: "token", payload: out.payload };
}

/** 环境开关：只有显式 `RBAC_IDENTITY_REQUIRE=1` 才拒绝无凭证的身份头（滚动上线用）。 */
export function identityConfigFromEnv(env = process.env) {
  return {
    secret: env.RBAC_IDENTITY_SECRET || null,
    require: String(env.RBAC_IDENTITY_REQUIRE ?? "0") === "1",
    expectedAudience: env.RBAC_IDENTITY_AUDIENCE || null,
  };
}

export const RBAC_IDENTITY_LIMITS = Object.freeze({
  DEFAULT_TTL_SEC,
  MAX_TTL_SEC,
  CLOCK_SKEW_SEC,
  KINDS: [...KINDS],
});