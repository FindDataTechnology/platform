// ── Ability action registry（ability-actions/1）────────────────────────────
//
// 问题：云端能力接入面的每个入口原来都在路由里手写 `gate(action, resource)` 字面量
// （`/decide` 写 `ability.cloud_access.decide`，`/metering` 写 `read`，`/self` 写
// `read` + `ability-cloud-access:self`）。三个后果：
//   ① 同一件事有两种命名，RBAC 策略没法写一条"云端能力通用"规则；
//   ② 想在策略层给某个入口单独授权时，得先去读路由代码猜字符串；
//   ③ 手写字符串没有校验，写错一个字就变成"另一个动作"，而且**照样放行**（因为
//      authorizer 缺省为 null 时只做身份判定），错误静默。
//
// 这里把动作变成一张可被程序引用的表：动作 → 资源族 → 是否需设备身份 → 最低主体 → 谁在调。
// 路由只引用常量（`ABILITY_ACTIONS.decide`），`gate()` 用 `resolveAbilityAction` 校验
// "动作存在 + 传进来的资源落在该动作的资源族里"。校验不过按**我方实现契约错误**处理
// （500 + 明确 code），不做成 403——403 会让客户以为是自己的权限问题。
//
// 这张表也是后续 `config/rbac/*.policies.json` 能按动作授权的前提：策略里的 action
// 直接取这里的值，`listAbilityActions()` 是唯一出口。

export const ABILITY_ACTIONS_SCHEMA = "ability-actions/1";

/** 最低主体档位：现在云端能力面一律要「设备身份」，把这一点写死在表里，不留在注释里。 */
export const ABILITY_PRINCIPALS = Object.freeze(["device", "user", "operator"]);

/** 调用侧：`client` 是客户本机（客户自助面/裁决/唤醒），`operator` 是我方运维读面。 */
export const ABILITY_SIDES = Object.freeze(["client", "operator"]);

const ENTRIES = [
  {
    action: "ability.cloud_access.catalog",
    resource: "ability-catalog:*",
    side: "client",
    summary: "看云端目录：哪些能力真的被云端承担（含 heavy 标记与投用前评估项）",
  },
  {
    action: "ability.cloud_access.actions",
    resource: "ability-actions:*",
    side: "client",
    summary: "读这张动作表本身（客户端与策略工具据此对齐，不用猜字符串）",
  },
  {
    action: "ability.cloud_access.pair",
    resource: "device:*",
    side: "client",
    summary: "取挑战 / 登记一台设备（挑战一次性，重放拿不到第二台）",
  },
  {
    action: "ability.cloud_access.list_devices",
    resource: "device:*",
    side: "client",
    summary: "列本主体配对过的设备（含已撤销，不含公钥之外的凭据）",
  },
  {
    action: "ability.cloud_access.revoke",
    resource: "device:*",
    side: "client",
    summary: "撤销一台设备（下一请求即失效）",
  },
  {
    action: "ability.cloud_access.grant",
    resource: "ability:*",
    side: "client",
    summary: "授予：能力@版本 × 工具子集 × 额度 × 有效期",
  },
  {
    action: "ability.cloud_access.list_grants",
    resource: "ability-grant:*",
    side: "client",
    summary: "列本主体仍有效的授权",
  },
  {
    action: "ability.cloud_access.revoke_grant",
    resource: "ability:*",
    side: "client",
    summary: "收回一条授权（下一次签发/裁决即失效）",
  },
  {
    action: "ability.cloud_access.mint",
    resource: "ability:*",
    side: "client",
    summary: "签发短期收窄令牌（只回引用，不回能直接用的凭据）",
  },
  {
    action: "ability.cloud_access.decide",
    resource: "ability:*",
    side: "client",
    summary: "裁决一次调用（软配额计数，不在这里收费）",
  },
  {
    action: "ability.cloud_access.wake",
    resource: "ability:*",
    side: "client",
    summary: "按需唤醒：过了访问门才起，起完给租约（不常驻）",
  },
  {
    action: "ability.cloud_access.release_wake",
    resource: "ability:*",
    side: "client",
    summary: "主动释放唤醒（不等 idle 到期）",
  },
  {
    action: "ability.cloud_access.invoke",
    resource: "ability:*",
    side: "client",
    summary: "调一次已唤醒的能力（工具面按授权收窄）",
  },
  {
    action: "ability.cloud_access.self",
    resource: "ability-cloud-access:self",
    side: "client",
    summary: "客户自助面：我配对过哪些设备、有哪些授权、用了多少、还剩多少",
  },
  {
    action: "ability.cloud_access.metering",
    resource: "ability-metering:*",
    side: "client",
    summary: "读计量样本并按其重算用量（只采集，不出金额）",
  },
].map((e) => Object.freeze({ ...e, requiresIdentity: true, minPrincipal: "device" }));

/** 路由引用的常量表。键是动作最后一段，值就是上面的 action 字符串。 */
export const ABILITY_ACTIONS = Object.freeze(
  Object.fromEntries(ENTRIES.map((e) => [e.action.split(".").pop(), e.action])),
);

export const ABILITY_ACTIONS_LIST = Object.freeze(ENTRIES.map((e) => Object.freeze({ ...e })));

/** 资源是否落在该动作的资源族里。族以 `*` 结尾做前缀匹配；族内成员自己也可能带 `*`。 */
export function resourceInFamily(family, resource) {
  const f = String(family ?? "");
  const r = String(resource ?? "");
  if (!f || !r) return false;
  if (f === r) return true;
  if (f.endsWith("*")) return r.startsWith(f.slice(0, -1));
  return false;
}

/**
 * 校验一次 (action, resource) 是否自洽。
 * @returns {{ok:true, entry:object} | {ok:false, code:string, action?:string, resource?:string, reason?:string}}
 */
export function resolveAbilityAction(action, resource) {
  const a = String(action ?? "").trim();
  const entry = ENTRIES.find((e) => e.action === a);
  if (!entry) {
    return { ok: false, code: "ability_action_unknown", action: a, reason: "动作不在 ability-actions/1 表里" };
  }
  if (resource !== undefined && !resourceInFamily(entry.resource, resource)) {
    return {
      ok: false,
      code: "ability_action_resource_mismatch",
      action: a,
      resource: String(resource),
      reason: `该动作的资源族是 ${entry.resource}`,
    };
  }
  return { ok: true, entry };
}

/** 唯一出口：客户端、策略工具、测试都从这里读，不要在别处另抄一份表。 */
export function listAbilityActions() {
  return { schema: ABILITY_ACTIONS_SCHEMA, count: ABILITY_ACTIONS_LIST.length, actions: ABILITY_ACTIONS_LIST };
}
