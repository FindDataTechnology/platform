// ── 客户自助面（ability-cloud-self/1）────────────────────────────────────────
//
// 「我有什么、用了多少、还剩多少」——客户在自己机器上就能回答，而不是去读平台日志或
// 找我方运维问。这是 P6 的第一块：能力体系的价值要让客户**看得见**，不是只看得见 401 和 200。
//
// 三条语义边界（写给下一个改这里的人）：
//
//   1. **quota 为 null ≠ 无限**。`null` 的意思是"这个维度没设软配额"，不是"我们承诺随便用"。
//      所以 `remaining` 只在设了该维度时才是数字，否则就是 null，不能让客户把 null 读成
//      "还剩无穷"。`notes[]` 里会明说这一点，前端照着显示。
//   2. **已撤销的设备仍要列出来**（带 `revoked`），客户要能看见"哪台机器已经不认了"；
//      而 `activeDevices` 只数没撤销的。隐藏撤销记录会让"为什么这台调不了"变成猜谜。
//   3. **过期授权不在这里出现**（store 的 listGrants 已经按 expiresAt 过滤），但**快过期的
//      要能看出快过期**——`expiresInSeconds` 就是给这个用的，客户据此续期。
//
// 本模块只做**纯函数**（store 的读取在路由里），这样额度/剩余/撤销/过期这些边界
// 都能用单测钉住，不必起库。

export const ABILITY_CLOUD_SELF_SCHEMA = "ability-cloud-self/1";

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function intOf(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

/** 单条授权 → 带 used/remaining/exhausted 的视图。 */
export function grantView(grant, usage, now) {
  const quota = isObj(grant?.quota) ? grant.quota : null;
  const quotaCalls = intOf(quota?.calls);
  const quotaSeconds = intOf(quota?.seconds);
  const used = {
    calls: intOf(usage?.calls) ?? 0,
    seconds: intOf(usage?.seconds) ?? 0,
    lastAt: intOf(usage?.lastAt),
  };
  const remaining = {
    calls: quotaCalls === null ? null : Math.max(quotaCalls - used.calls, 0),
    seconds: quotaSeconds === null ? null : Math.max(quotaSeconds - used.seconds, 0),
  };
  const expiresAt = intOf(grant?.expiresAt);
  return {
    abilityId: String(grant?.abilityId ?? ""),
    version: grant?.version ?? null,
    digest: grant?.digest ?? null,
    tools: Array.isArray(grant?.tools) ? [...grant.tools].sort() : [],
    expiresAt,
    expiresInSeconds: expiresAt === null ? null : Math.max(Math.floor((expiresAt - now) / 1000), 0),
    quota: quotaCalls === null && quotaSeconds === null ? null : { calls: quotaCalls, seconds: quotaSeconds },
    used,
    remaining,
    // 任一维度触底即视为用尽；没有配额的维度不参与判定（null 不是 0）。
    exhausted: (remaining.calls === 0 && quotaCalls !== null) || (remaining.seconds === 0 && quotaSeconds !== null),
  };
}

/**
 * 组装自助面。`devices` / `grants` / `usageOf` 都来自 cloud access store；
 * `usageOf(abilityId)` 是个函数，避免调用方提前把所有 usage 读一遍。
 */
export function buildAbilityCloudSelf({ subject, hostProfileId = null, devices = [], grants = [], usageOf = () => null, now = Date.now() } = {}) {
  const deviceList = (Array.isArray(devices) ? devices : []).map((d) => ({
    deviceId: String(d?.deviceId ?? ""),
    name: d?.name ?? null,
    pairedAt: intOf(d?.pairedAt),
    revoked: Boolean(d?.revokedAt),
    revokedAt: intOf(d?.revokedAt),
  }));
  const rows = (Array.isArray(grants) ? grants : []).map((g) => {
    const abilityId = String(g?.abilityId ?? "");
    return grantView(g, usageOf(abilityId), now);
  });
  rows.sort((a, b) => (a.abilityId < b.abilityId ? -1 : a.abilityId > b.abilityId ? 1 : 0));

  const notes = [];
  if (rows.some((r) => r.quota === null)) {
    notes.push("有些授权没有配额字段（quota=null）：意思是没设软配额，不是承诺无限使用。");
  }
  if (rows.some((r) => r.exhausted)) {
    notes.push("有用尽的授权（exhausted=true）：调用会被门挡下，需要续额度或换目标。");
  }
  if (deviceList.some((d) => d.revoked)) {
    notes.push("有已撤销的设备：它们出现在列表里是为了让你看见，调用会被拒。");
  }

  return {
    schema: ABILITY_CLOUD_SELF_SCHEMA,
    subject: subject ?? null,
    host: { profile: "cloud", profileId: hostProfileId },
    generatedAt: now,
    devices: deviceList,
    grants: rows,
    totals: {
      devices: deviceList.length,
      activeDevices: deviceList.filter((d) => !d.revoked).length,
      grants: rows.length,
      exhaustedGrants: rows.filter((r) => r.exhausted).length,
      calls: rows.reduce((n, r) => n + r.used.calls, 0),
      seconds: rows.reduce((n, r) => n + r.used.seconds, 0),
    },
    notes,
  };
}
