// ── Ability host profile (ability-host-profile/1) ───────────────────────────
//
// 宿主能力档案：一台宿主（客户本地 cell / 万星会话面 / 云端能力服务）自报
// 它能以什么形态承载能力。档案存在的唯一目的，是把「本地与云的差异」变成可读
// 的声明，而不是文案：云侧每项增强，本地缺省时必须在档案里读到「不支持」。
//
// 纯函数：不 IO、不取时钟。字段集合封闭——未知键拒绝（避免档案变成杂物袋）。

export const HOST_PROFILE_SCHEMA = "ability-host-profile/1";

/** 封闭字段表：键 → 允许取值。缺失键解释为「不支持」，不得由其它键推断。 */
export const HOST_PROFILE_FIELDS = Object.freeze({
  mountModes: Object.freeze(["resident", "spawn", "service"]),
  isolation: Object.freeze(["cell", "pod", "process"]),
  egress: Object.freeze(["declared-only", "open"]),
  warmPool: Object.freeze(["hot", "warm", "cold"]),
  redundancy: Object.freeze(["none", "multi-node"]),
  channelRouting: Object.freeze(["stable", "canary"]),
  releaseLag: Object.freeze(["seconds", "minutes", "hours", "days"]),
});

const MULTI_VALUED = new Set(["mountModes"]);

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function uniq(values) {
  return [...new Set(values)];
}

/**
 * 校验档案。返回 `{ ok, errors }`，每条错误带 `code` 与 `field`。
 * 缺失字段不算错误（语义是「不支持」），但未知字段与非法取值算。
 */
export function validateAbilityHostProfile(source) {
  const errors = [];
  if (source === undefined || source === null) return { ok: true, errors };
  if (!isObj(source)) {
    return { ok: false, errors: [{ error: "host profile must be an object", code: "HOST_PROFILE_INVALID" }] };
  }
  for (const [field, value] of Object.entries(source)) {
    if (field === "schema") continue;
    const allowed = HOST_PROFILE_FIELDS[field];
    if (!allowed) {
      errors.push({ error: `unknown host profile field "${field}"`, code: "HOST_PROFILE_UNKNOWN_FIELD", field });
      continue;
    }
    if (MULTI_VALUED.has(field)) {
      if (!Array.isArray(value)) {
        errors.push({ error: `"${field}" must be an array`, code: "HOST_PROFILE_INVALID_VALUE", field });
        continue;
      }
      for (const item of value) {
        if (!allowed.includes(item)) {
          errors.push({ error: `"${field}" does not allow "${item}"`, code: "HOST_PROFILE_INVALID_VALUE", field });
        }
      }
      continue;
    }
    if (!allowed.includes(value)) {
      errors.push({ error: `"${field}" does not allow "${value}"`, code: "HOST_PROFILE_INVALID_VALUE", field });
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * 规范化：已知字段按声明取值，未声明字段显式落 `null`（标量）或 `[]`（多值），
 * 并在 `unsupported` 里列出键名。调用方不得把 `null` 当成默认值猜测。
 */
export function normalizeAbilityHostProfile(source) {
  const src = isObj(source) ? source : {};
  const out = { schema: HOST_PROFILE_SCHEMA };
  const unsupported = [];
  for (const [field, allowed] of Object.entries(HOST_PROFILE_FIELDS)) {
    const declared = src[field];
    if (MULTI_VALUED.has(field)) {
      const list = Array.isArray(declared) ? uniq(declared.filter((v) => allowed.includes(v))) : [];
      out[field] = list;
      if (list.length === 0) unsupported.push(field);
      continue;
    }
    if (declared !== undefined && allowed.includes(declared)) {
      out[field] = declared;
    } else {
      out[field] = null;
      unsupported.push(field);
    }
  }
  out.unsupported = unsupported;
  return out;
}

/**
 * 判定宿主是否满足一组承载需求。需求里每项都必须被声明且命中，缺失即不满足——
 * 这是「缺省即不支持」的执行点。
 */
export function hostProfileSupports(profile, requirement = {}) {
  const p = normalizeAbilityHostProfile(profile);
  const missing = [];
  for (const [field, need] of Object.entries(requirement)) {
    if (!(field in HOST_PROFILE_FIELDS)) {
      missing.push({ field, need, have: null, reason: "unknown-field" });
      continue;
    }
    if (MULTI_VALUED.has(field)) {
      const have = p[field] || [];
      if (!have.includes(need)) {
        missing.push({ field, need, have, reason: have.length === 0 ? "unsupported" : "missing-value" });
      }
      continue;
    }
    if (p[field] === null) {
      missing.push({ field, need, have: null, reason: "unsupported" });
    } else if (p[field] !== need) {
      missing.push({ field, need, have: p[field], reason: "mismatch" });
    }
  }
  return { ok: missing.length === 0, missing, profile: p };
}

/**
 * 两档宿主的差异摘要（用于部署选址与 SLA 判定）：只报声明差异，不推断优劣。
 */
export function diffHostProfiles(a, b) {
  const pa = normalizeAbilityHostProfile(a);
  const pb = normalizeAbilityHostProfile(b);
  const fields = {};
  for (const field of Object.keys(HOST_PROFILE_FIELDS)) {
    const va = pa[field];
    const vb = pb[field];
    if (JSON.stringify(va) !== JSON.stringify(vb)) fields[field] = { a: va, b: vb };
  }
  return { same: Object.keys(fields).length === 0, fields };
}
