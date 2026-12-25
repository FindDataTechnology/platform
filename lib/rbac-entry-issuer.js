// ── RBAC 入口签发方（可信入口 → 短时效身份凭证）──────────────────────────────
//
// 规则层已有 `rbac1.…` 凭证的签验（lib/rbac-identity.js），这里补的是「入口谁有
// 权签」：
//   · 人类管理员/owner 会话可直接在控制面签发，用于本地调试与应急；
//   · 网关/平台入口持独立 `RBAC_ENTRY_ISSUER_TOKEN`（x-rbac-issuer-token），
//     不拿普通 RBAC 凭证自签，避免 agent 自己给自己/别人签票的提权链；
//   · 只能为 agent/service 签发；TTL 受上限约束；audience 按入口配置收口；
//   · 纯逻辑模块，不碰 DB/env（除 configFromEnv），路由层负责审计落库。

import { timingSafeEqual } from "node:crypto";
import {
  RBAC_IDENTITY_LIMITS,
  identityConfigFromEnv,
  signIdentity,
  verifyIdentityToken,
} from "./rbac-identity.js";

export const ENTRY_ISSUER_HEADER = "x-rbac-issuer-token";
export const ENTRY_ISSUER_MIN_TOKEN_LEN = 16;
const ISSUABLE_KINDS = new Set(["agent", "service"]);

function headerValue(headers, name) {
  if (!headers || typeof headers !== "object") return "";
  const lower = String(name).toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (String(k).toLowerCase() !== lower) continue;
    if (Array.isArray(v)) return v[0] != null ? String(v[0]) : "";
    return v != null ? String(v) : "";
  }
  return "";
}

function issuerError(code, status, message) {
  const e = new Error(message);
  e.code = code;
  e.status = status;
  return e;
}

/**
 * 读进程 env 的入口签发配置（不泄露 secret 到返回值以外的地方；调用方不要序列化 secret）。
 */
export function issuerConfigFromEnv(env = process.env) {
  const base = identityConfigFromEnv(env);
  const rawMax = Number(env.RBAC_IDENTITY_MAX_TTL_SEC);
  const maxTtlSec =
    Number.isFinite(rawMax) && rawMax >= 1
      ? Math.min(Math.floor(rawMax), RBAC_IDENTITY_LIMITS.MAX_TTL_SEC)
      : RBAC_IDENTITY_LIMITS.MAX_TTL_SEC;
  const issuerToken = typeof env.RBAC_ENTRY_ISSUER_TOKEN === "string" ? env.RBAC_ENTRY_ISSUER_TOKEN : null;
  return {
    secret: base.secret,
    require: base.require,
    expectedAudience: base.expectedAudience,
    maxTtlSec,
    issuerToken,
    issuerTokenConfigured: Boolean(issuerToken && issuerToken.length >= ENTRY_ISSUER_MIN_TOKEN_LEN),
    configured: Boolean(base.secret && String(base.secret).length >= 16),
  };
}

/** 入口 bearer 校验：大小写不敏感取头，长度不等直接 false，相等时 timing-safe 比较。 */
export function verifyIssuerToken(headers = {}, expectedToken = null) {
  const expected = typeof expectedToken === "string" ? expectedToken : "";
  if (expected.length < ENTRY_ISSUER_MIN_TOKEN_LEN) return false;
  const provided = headerValue(headers, ENTRY_ISSUER_HEADER).trim();
  if (!provided || provided.length !== expected.length) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * 创建入口签发器。
 * @param {{secret:string, issuerToken?:string|null, expectedAudience?:string|null, maxTtlSec?:number, defaultTtlSec?:number, issuer?:string, now?:number|(()=>number)}} opts
 */
export function createEntryIssuer({
  secret,
  issuerToken = null,
  expectedAudience = null,
  maxTtlSec = RBAC_IDENTITY_LIMITS.MAX_TTL_SEC,
  defaultTtlSec = RBAC_IDENTITY_LIMITS.DEFAULT_TTL_SEC,
  issuer = "facet",
  now = null,
} = {}) {
  if (typeof secret !== "string" || secret.length < 16) {
    throw issuerError("SECRET_MISSING", 503, "RBAC_IDENTITY_SECRET 未配置或长度不足 16");
  }
  const rawCap = Number(maxTtlSec);
  const cap =
    Number.isFinite(rawCap) && rawCap >= 1
      ? Math.min(Math.floor(rawCap), RBAC_IDENTITY_LIMITS.MAX_TTL_SEC)
      : RBAC_IDENTITY_LIMITS.MAX_TTL_SEC;
  const rawDefault = Number(defaultTtlSec);
  const def =
    Number.isFinite(rawDefault) && rawDefault >= 1
      ? Math.min(Math.floor(rawDefault), cap)
      : Math.min(RBAC_IDENTITY_LIMITS.DEFAULT_TTL_SEC, cap);
  const clock = typeof now === "function" ? now : () => (now != null && Number.isFinite(Number(now)) ? Number(now) : Date.now());

  return {
    configured: true,
    issuerTokenConfigured: Boolean(
      typeof issuerToken === "string" && issuerToken.length >= ENTRY_ISSUER_MIN_TOKEN_LEN,
    ),
    maxTtlSec: cap,
    defaultTtlSec: def,
    verifyIssuerToken(headers) {
      return verifyIssuerToken(headers, issuerToken);
    },
    /**
     * 签票。返回 `{token, expiresAt, expiresAtMs, ttlSec, audience, principal}`。
     * 错误抛带 `code`/`status` 的 Error，由路由层映射 400/503。
     */
    sign(body = {}) {
      const input = body && typeof body === "object" && !Array.isArray(body) ? body : {};
      const principalInput = input.principal;
      if (!principalInput || typeof principalInput !== "object" || Array.isArray(principalInput)) {
        throw issuerError("PRINCIPAL_REQUIRED", 400, "principal 必须是对象");
      }
      const kind = typeof principalInput.kind === "string" ? principalInput.kind.trim() : "";
      if (!ISSUABLE_KINDS.has(kind)) {
        throw issuerError("UNSUPPORTED_PRINCIPAL_KIND", 400, "入口只能为 agent 或 service 主体签发凭证");
      }
      let ttlSec = def;
      if (input.ttlSec !== undefined && input.ttlSec !== null) {
        const n = Number(input.ttlSec);
        if (!Number.isInteger(n) || n < 1) {
          throw issuerError("TTL_INVALID", 400, "ttlSec 必须是 >=1 的整数");
        }
        if (n > cap) {
          throw issuerError("TTL_EXCEEDS_MAX", 400, `ttlSec 超过上限 ${cap} 秒`);
        }
        ttlSec = n;
      }
      let audience = expectedAudience || null;
      if (input.audience !== undefined && input.audience !== null && input.audience !== "") {
        const requested = String(input.audience);
        if (expectedAudience && requested !== String(expectedAudience)) {
          throw issuerError("AUDIENCE_MISMATCH", 400, "audience 与入口配置不一致");
        }
        if (!expectedAudience) audience = requested;
      }
      const nowMs = clock();
      if (!Number.isFinite(Number(nowMs)) || Number(nowMs) <= 0) {
        throw issuerError("CLOCK_INVALID", 500, "签发时钟非法");
      }
      let token;
      try {
        token = signIdentity(principalInput, { secret, ttlSec, now: Number(nowMs), issuer, audience });
      } catch (e) {
        throw issuerError("INVALID_PRINCIPAL", 400, e.message);
      }
      const verified = verifyIdentityToken(token, {
        secret,
        now: Number(nowMs),
        expectedAudience: audience,
        maxTtlSec: cap,
      });
      if (!verified.ok) {
        throw issuerError("SIGN_FAILED", 500, verified.error || "签发后验签失败");
      }
      return {
        token,
        expiresAt: new Date(verified.payload.exp * 1000).toISOString(),
        expiresAtMs: verified.payload.exp * 1000,
        ttlSec,
        audience,
        principal: verified.principal,
      };
    },
  };
}