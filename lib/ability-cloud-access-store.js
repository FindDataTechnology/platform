// ── Cloud access store (ability-cloud-access store) ─────────────────────────
//
// 云端能力访问三张表的小口径内存实现：设备（配对 / 撤销）、授权（能力@版本 ×
// 工具 × 额度）、用量（软配额计数）。PG 版按同一行形状落地，调用方不感知后端。
//
// 纪律：撤销是**时间戳**不是删除——已撤销设备留在表里可见可审计；读侧每次现读，
// 不缓存，所以撤销对下一个请求立刻生效（与 lib/rbac-decision.js 同一口径）。

export const DEVICE_FIELDS = Object.freeze(["subject", "deviceId", "name", "pairedAt", "revokedAt"]);

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

const key = (...parts) => parts.map((p) => String(p ?? "")).join("\u0000");

export function createMemoryCloudAccessStore({ now = () => Date.now() } = {}) {
  const devices = new Map(); // subject\u0000deviceId → row
  const grants = new Map(); // subject\u0000abilityId → row
  const usage = new Map(); // subject\u0000abilityId → { calls, seconds, lastAt }

  function pairDevice({ subject, deviceId, name = null, at = now() } = {}) {
    const s = String(subject ?? "").trim();
    const d = String(deviceId ?? "").trim();
    if (!s) throw new TypeError("pairDevice requires subject");
    if (!d) throw new TypeError("pairDevice requires deviceId");
    const k = key(s, d);
    const existing = devices.get(k);
    // 重复配对不刷新 pairedAt：配对时间是一次事实，不是每次心跳。
    const row = existing ?? { subject: s, deviceId: d, name, pairedAt: Number(at), revokedAt: null };
    if (existing && name) row.name = name;
    devices.set(k, row);
    return { ...row };
  }

  function listDevices({ subject } = {}) {
    const s = String(subject ?? "").trim();
    return [...devices.values()].filter((row) => row.subject === s).map((row) => ({ ...row }));
  }

  function getDevice({ subject, deviceId } = {}) {
    const row = devices.get(key(subject, deviceId));
    return row ? { ...row } : null;
  }

  function revokeDevice({ subject, deviceId, at = now() } = {}) {
    const k = key(subject, deviceId);
    const row = devices.get(k);
    if (!row) return null;
    if (!row.revokedAt) row.revokedAt = Number(at);
    return { ...row };
  }

  function setGrant({ subject, abilityId, version = null, digest = null, tools = [], quota = null, expiresAt = null } = {}) {
    const s = String(subject ?? "").trim();
    const a = String(abilityId ?? "").trim();
    if (!s || !a) throw new TypeError("setGrant requires subject and abilityId");
    const row = {
      subject: s,
      abilityId: a,
      version,
      digest,
      tools: Array.isArray(tools) ? [...new Set(tools.map(String))].sort() : [],
      quota: isObj(quota) ? { ...quota } : null,
      expiresAt: expiresAt === null ? null : Number(expiresAt),
    };
    grants.set(key(s, a), row);
    return { ...row, tools: [...row.tools] };
  }

  function getGrant({ subject, abilityId } = {}) {
    const row = grants.get(key(subject, abilityId));
    if (!row) return null;
    if (row.expiresAt !== null && row.expiresAt <= now()) return null; // 过期授权视同不存在
    return { ...row, tools: [...row.tools] };
  }

  function bumpUsage({ subject, abilityId, calls = 1, seconds = 0, at = now() } = {}) {
    const k = key(subject, abilityId);
    const row = usage.get(k) ?? { calls: 0, seconds: 0, lastAt: null };
    row.calls += Number(calls) || 0;
    row.seconds += Number(seconds) || 0;
    row.lastAt = Number(at);
    usage.set(k, row);
    return { ...row };
  }

  function getUsage({ subject, abilityId } = {}) {
    const row = usage.get(key(subject, abilityId));
    return row ? { ...row } : { calls: 0, seconds: 0, lastAt: null };
  }

  return { pairDevice, listDevices, getDevice, revokeDevice, setGrant, getGrant, bumpUsage, getUsage };
}
