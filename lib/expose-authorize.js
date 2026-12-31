// expose-authorize — 对外入口的唯一授权裁决点（纯函数，不缓存、默认拒绝）。
//
// 三种模式：
//   private          同账号登录态（OIDC/local 会话）→ 放行；无登录 401；别人的账号 403
//   granted          指定人/agent 的短时 delegation grant → 验签 + 目录记录 + 服务归属 + scope 路径
//   public-anonymous 显式 pathPrefixes + 限流 + 服务 TTL；其他人一律 404
// 撤销即时：grant 记录每次请求现读，revokedAt 一票否决，没有缓存。
import { normalizePathPrefixes } from "./expose-catalog.js";

/** pathname 是否命中前缀（"/" 命中全部；"/api/chat" 命中 "/api/chat" 及 "/api/chat/..."，不命中 "/api/chatx"）。 */
export function pathMatchesPrefixes(pathname, prefixes) {
  const list = Array.isArray(prefixes) ? prefixes : [];
  if (!list.length) return false;
  const p = String(pathname || "/");
  return list.some((raw) => {
    const norm = String(raw || "").trim();
    if (!norm) return false;
    if (norm === "/" || norm === "/*") return true;
    const base = (norm.endsWith("*") ? norm.slice(0, -1) : norm).replace(/\/+$/, "");
    return p === base || p.startsWith(`${base}/`);
  });
}

function deny(status, reason) {
  return { allow: false, status, reason };
}
function allow(subject) {
  return { allow: true, status: 200, reason: "allowed", subject };
}

/**
 * 裁决一次访问。纯函数。
 * @param {object} a
 * @param {object|null} a.service   目录里的 service 记录
 * @param {number} a.now            当前毫秒
 * @param {object|null} a.user      whoami() 的身份（可能为 null）
 * @param {object|null} a.grant     已验签的 grant：{ payload, record, error? }（无令牌时 null）
 * @param {string} a.pathname       请求路径（不含 query）
 * @param {{ok:boolean}|null} [a.rate] 限流结果（null=未限流）
 * @param {{attempted:boolean, machine?:object, error?:string}} [a.machineCaller]
 *        携节点凭据的机器调用方（只对带 `ability` 的服务生效；attempted=true 但凭据无效 → 401）
 */
export function decideExposeAccess({ service, now = Date.now(), user = null, grant = null, pathname = "/", rate = null, machineCaller = null } = {}) {
  if (!service) return deny(404, "service-not-found");
  if (service.enabled === false) return deny(404, "service-disabled");
  if (service.expiresAt && now >= service.expiresAt) return deny(410, "service-expired");

  // 能力端点：同账号已登记机器的节点凭据可直达（不看 private/granted 的人类登录面）。
  // 服务没有 ability 标记时机器凭据不产生任何特权，照常走下面的模式裁决。
  if (service.ability && machineCaller?.attempted) {
    if (!machineCaller.machine) return deny(401, machineCaller.error || "machine-credential-invalid");
    const caller = machineCaller.machine;
    if (String(caller.account ?? "").toLowerCase() !== String(service.account ?? "").toLowerCase()) {
      return deny(403, "machine-not-owner");
    }
    if (Array.isArray(service.pathPrefixes) && service.pathPrefixes.length > 0 && !pathMatchesPrefixes(pathname, service.pathPrefixes)) {
      return deny(404, "path-not-exposed");
    }
    return allow(`machine:${caller.name || caller.id}`);
  }

  const mode = service.mode;
  if (mode === "private") {
    if (!user?.email) return deny(401, "login-required");
    if (String(user.email).toLowerCase() !== String(service.account).toLowerCase()) return deny(403, "not-owner");
    if (Array.isArray(service.pathPrefixes) && service.pathPrefixes.length > 0 && !pathMatchesPrefixes(pathname, service.pathPrefixes)) {
      return deny(404, "path-not-exposed");
    }
    return allow(user.email);
  }

  if (mode === "granted") {
    if (!grant) return deny(401, "grant-required");
    if (grant.error) return deny(401, `grant-${grant.error}`);
    const p = grant.payload;
    if (!p || typeof p !== "object") return deny(401, "grant-malformed");
    if (p.svc !== service.id && p.svc !== service.slug) return deny(403, "grant-service-mismatch");
    if (!(typeof p.exp === "number" && p.exp * 1000 > now)) return deny(403, "grant-expired");
    const rec = grant.record;
    if (!rec) return deny(403, "grant-unknown");
    if (rec.revokedAt) return deny(403, "grant-revoked");
    if (rec.expiresAt && now >= rec.expiresAt) return deny(403, "grant-expired");
    if (rec.serviceId !== service.id) return deny(403, "grant-service-mismatch");
    const scope = Array.isArray(p.scope) && p.scope.length ? p.scope : ["/"];
    if (!pathMatchesPrefixes(pathname, scope)) return deny(403, "path-not-in-grant");
    if (Array.isArray(service.pathPrefixes) && service.pathPrefixes.length > 0 && !pathMatchesPrefixes(pathname, service.pathPrefixes)) {
      return deny(404, "path-not-exposed");
    }
    return allow(p.sub);
  }

  if (mode === "public-anonymous") {
    if (!Array.isArray(service.pathPrefixes) || service.pathPrefixes.length === 0) return deny(404, "path-not-exposed");
    if (!pathMatchesPrefixes(pathname, service.pathPrefixes)) return deny(404, "path-not-exposed");
    if (rate && rate.ok === false) return deny(429, "rate-limited");
    return allow("anonymous");
  }

  return deny(403, "unknown-mode");
}

/**
 * 固定窗口限流器（每 key 每 windowMs 最多 limit 次）。返回 { check(key) → {ok, count, retryAfterSec}, size }。
 * `now` 可注入测试；定期清理过期桶防内存涨。
 */
export function createRateLimiter({ limit = 120, windowMs = 60_000, now = () => Date.now() } = {}) {
  const buckets = new Map();
  function check(key) {
    const t = now();
    let b = buckets.get(key);
    if (!b || t - b.windowStart >= windowMs) {
      b = { windowStart: t, count: 0 };
      buckets.set(key, b);
    }
    b.count += 1;
    if (buckets.size > 5000) {
      for (const [k, v] of buckets) {
        if (t - v.windowStart >= windowMs) buckets.delete(k);
      }
    }
    const ok = b.count <= limit;
    return { ok, count: b.count, retryAfterSec: ok ? 0 : Math.ceil((b.windowStart + windowMs - t) / 1000) };
  }
  return { check, limit, windowMs, get size() { return buckets.size; } };
}

export { normalizePathPrefixes };
