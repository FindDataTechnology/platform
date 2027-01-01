// ── Ability access token (ability-access-token/1) ───────────────────────────
//
// 本地调云端的通行证：一台已配对设备换到一枚**短期、按能力收窄**的令牌。
// 令牌里写死「能给谁、哪一版、哪几个工具、到什么时候为止」；服务端只校验，
// 不查库猜权限。凭据本体只在两端内存里，日志/审计只允许出现摘要。
//
// 纯函数 + node:crypto。不落盘、不取时钟（`now` 由调用方给）。

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const ABILITY_TOKEN_VERSION = 1;

const DEFAULT_TTL_SEC = 300;

function b64url(buf) {
  return Buffer.from(buf).toString("base64url");
}

function sign(secret, body) {
  return createHmac("sha256", String(secret)).update(body).digest();
}

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function stableJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(",")}}`;
}

/**
 * 签发。`scope` 是授权五元组的运行时形态：
 *   { tenant, sub:{type,id}, abilities:[{id, version, digest, tools:[]}], quota:{calls, seconds} }
 * `ttlSec` 越界会被夹到 [1, 3600]：短期是硬性语义，不允许签发长期令牌。
 */
export function mintAbilityToken({ scope, secret, now, ttlSec = DEFAULT_TTL_SEC, jti } = {}) {
  if (!isObj(scope) || !Array.isArray(scope.abilities) || scope.abilities.length === 0) {
    return { ok: false, code: "ABILITY_TOKEN_SCOPE_EMPTY", token: null, claims: null };
  }
  if (!secret) return { ok: false, code: "ABILITY_TOKEN_SECRET_MISSING", token: null, claims: null };
  if (!Number.isFinite(now)) return { ok: false, code: "ABILITY_TOKEN_CLOCK_MISSING", token: null, claims: null };

  const ttl = Math.min(3600, Math.max(1, Math.floor(ttlSec)));
  const claims = {
    v: ABILITY_TOKEN_VERSION,
    tenant: scope.tenant ?? null,
    sub: isObj(scope.sub) ? { type: String(scope.sub.type ?? "device"), id: String(scope.sub.id ?? "") } : null,
    abilities: scope.abilities.map((a) => ({
      id: String(a.id),
      version: String(a.version ?? ""),
      digest: String(a.digest ?? ""),
      tools: Array.isArray(a.tools) ? [...new Set(a.tools.map(String))].sort() : [],
    })),
    quota: isObj(scope.quota) ? { calls: Number(scope.quota.calls ?? 0), seconds: Number(scope.quota.seconds ?? 0) } : null,
    iat: Math.floor(now),
    exp: Math.floor(now) + ttl * 1000,
    jti: jti ?? `t.${randomBytes(9).toString("base64url")}`,
  };
  const body = b64url(stableJson(claims));
  const token = `${body}.${b64url(sign(secret, body))}`;
  return { ok: true, token, claims };
}

/**
 * 校验。可带 `abilityId` / `version` / `digest` / `tool` 做逐项收窄核对：
 * 令牌是「上限」，服务端要对每一次调用再收一次。
 */
export function verifyAbilityToken({ token, secret, now, abilityId, version, digest, tool } = {}) {
  if (typeof token !== "string" || !token.includes(".")) return { ok: false, code: "ABILITY_TOKEN_MALFORMED", claims: null };
  if (!secret) return { ok: false, code: "ABILITY_TOKEN_SECRET_MISSING", claims: null };
  const [body, sig] = token.split(".");
  if (!body || !sig) return { ok: false, code: "ABILITY_TOKEN_MALFORMED", claims: null };

  const expected = sign(secret, body);
  let given;
  try {
    given = Buffer.from(sig, "base64url");
  } catch {
    return { ok: false, code: "ABILITY_TOKEN_MALFORMED", claims: null };
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, code: "ABILITY_TOKEN_SIGNATURE_INVALID", claims: null };
  }

  let claims;
  try {
    claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return { ok: false, code: "ABILITY_TOKEN_MALFORMED", claims: null };
  }
  if (!isObj(claims) || claims.v !== ABILITY_TOKEN_VERSION) {
    return { ok: false, code: "ABILITY_TOKEN_VERSION_UNSUPPORTED", claims: null };
  }
  if (!Number.isFinite(now)) return { ok: false, code: "ABILITY_TOKEN_CLOCK_MISSING", claims: null };
  if (!Number.isFinite(claims.exp) || claims.exp <= Math.floor(now)) {
    return { ok: false, code: "ABILITY_TOKEN_EXPIRED", claims, expiredAt: claims.exp ?? null };
  }

  const abilities = Array.isArray(claims.abilities) ? claims.abilities : [];
  if (abilityId !== undefined) {
    const hit = abilities.find((a) => a.id === String(abilityId));
    if (!hit) return { ok: false, code: "ABILITY_TOKEN_SCOPE_MISMATCH", claims, field: "abilityId" };
    if (version !== undefined && hit.version !== String(version)) {
      return { ok: false, code: "ABILITY_TOKEN_SCOPE_MISMATCH", claims, field: "version" };
    }
    if (digest !== undefined && hit.digest !== String(digest)) {
      return { ok: false, code: "ABILITY_TOKEN_SCOPE_MISMATCH", claims, field: "digest" };
    }
    if (tool !== undefined && !hit.tools.includes(String(tool))) {
      return { ok: false, code: "ABILITY_TOOL_NOT_GRANTED", claims, field: "tool", tool: String(tool) };
    }
  }
  return { ok: true, claims };
}

/**
 * 审计摘要：只允许出现计数与时间，不出现令牌本体、签名、凭据。
 */
export function summarizeAbilityToken(claims) {
  if (!isObj(claims)) return null;
  const abilities = Array.isArray(claims.abilities) ? claims.abilities : [];
  return {
    tenant: claims.tenant ?? null,
    subject: claims.sub ? `${claims.sub.type}:${claims.sub.id}` : null,
    abilities: abilities.map((a) => ({ id: a.id, version: a.version ?? null, tools: Array.isArray(a.tools) ? a.tools.length : 0 })),
    exp: Number.isFinite(claims.exp) ? claims.exp : null,
    jti: claims.jti ?? null,
  };
}
