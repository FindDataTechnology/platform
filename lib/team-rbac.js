// ── 建队期 RBAC 编译与裁决（team-builder us-tb-rbac-by-preference）──────────
//
// 建队规格里的 RBAC 声明在实化时一次编译成每岗的生效权限：
//   用户偏好声明 ∩ 团队授权 ∩ 岗位声明 ∩ pack.allowTools
// 每一层都是 allow 清单；未声明（null/undefined）表示该层不参与约束，空数组
// 表示真实收窄到空。交集只会窄于任一层，永远不会放大。
//
// 未知权限项（未知 action / 未知字段 / 非法资源模式 / 未识别的声明段）在
// 建队校验阶段就 fail-closed 拒收，并在错误信息里明确「待 agent-rbac 裁决」，
// 绝不默认放行。
//
// 运行期复用 lib/rbac-decision.js 的唯一裁决点 evaluate() 与 decisionRecord()：
// 生效权限被编译成该岗的 enforce 策略；撤销某岗一份权限后下一次调用即按现
// 存权限重算（不缓存），落到决策记录的 verdict 前后相反。
//
// 纯函数，无 DB / 无 env（决策记录由调用方落库）。

import { ACTIONS, evaluate, decisionRecord, matchResource } from "./rbac-decision.js";
import { validateConditions } from "./rbac-conditions.js";

/** 未知权限项的统一指路口径（us-tb-rbac-by-preference A3）。 */
export const TEAM_RBAC_PENDING = "待 agent-rbac 裁决";

const PERMISSION_KEYS = new Set(["action", "resource", "effect", "conditions"]);
const MAX_RESOURCE_CHARS = 256;

function pendingError(where, detail) {
  return `${where}: ${detail}（${TEAM_RBAC_PENDING}）`;
}

function isPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** 资源模式只允许：`*`、`prefix*`、精确值；其余 glob/正则一律拒收。 */
function resourcePatternValid(resource) {
  if (typeof resource !== "string") return false;
  const r = resource.trim();
  if (!r || r.length > MAX_RESOURCE_CHARS || /\s/.test(r)) return false;
  if (r === "*") return true;
  const star = r.indexOf("*");
  if (star < 0) return true;
  return star === r.length - 1 && r.indexOf("*", star + 1) < 0;
}

/**
 * 校验一条权限项。未知字段 / 未知 action / 非法资源 / 非 allow effect 都
 * fail-closed，错误里带「待 agent-rbac 裁决」。
 * @returns {{ok:true,item:{action:string,resource:string,effect:"allow"}}|{ok:false,error:string}}
 */
export function validatePermissionItem(item, where = "permission") {
  if (!isPlainObject(item)) return { ok: false, error: pendingError(where, "权限项必须是对象 {action, resource}") };
  for (const key of Object.keys(item)) {
    if (!PERMISSION_KEYS.has(key)) {
      return { ok: false, error: pendingError(where, `未知权限字段 '${key}'`) };
    }
  }
  const action = item.action;
  if (typeof action !== "string" || !ACTIONS.includes(action)) {
    return { ok: false, error: pendingError(where, `未知 action '${String(action)}'（可选 ${ACTIONS.join("/")}）`) };
  }
  if (!resourcePatternValid(item.resource)) {
    return {
      ok: false,
      error: pendingError(where, `resource 非法 '${String(item.resource)}'（只支持 * / prefix* / 精确值）`),
    };
  }
  const effect = item.effect === undefined ? "allow" : item.effect;
  if (effect !== "allow") {
    return {
      ok: false,
      error: pendingError(where, `建队声明仅支持 allow 权限项（deny 规则请在 agent-rbac 策略面配置）`),
    };
  }
  let conditions;
  if (item.conditions !== undefined && item.conditions !== null) {
    const checked = validateConditions(item.conditions);
    if (!checked.ok) {
      return { ok: false, error: pendingError(where, `conditions 非法：${checked.errors[0]}`) };
    }
    conditions = item.conditions;
  }
  return {
    ok: true,
    item: {
      action,
      resource: String(item.resource).trim(),
      effect: "allow",
      ...(conditions !== undefined ? { conditions } : {}),
    },
  };
}

/**
 * 归一化一层权限声明。undefined/null = 该层未声明（null）；数组 = 真实声明
 * （空数组 = 收窄到空）。也接受 `{permissions:[...]}` 形式，未知字段 fail-closed。
 * @returns {{ok:true,items:Array|null}|{ok:false,error:string}}
 */
export function normalizePermissionLayer(value, where = "rbac") {
  if (value === undefined || value === null) return { ok: true, items: null };
  let list = value;
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (key !== "permissions") {
        return { ok: false, error: pendingError(where, `未知声明字段 '${key}'`) };
      }
    }
    list = value.permissions;
    if (list === undefined || list === null) return { ok: true, items: null };
  }
  if (!Array.isArray(list)) {
    return { ok: false, error: pendingError(where, "权限声明必须是数组（或 {permissions:[...]}）") };
  }
  const items = [];
  for (let i = 0; i < list.length; i += 1) {
    const checked = validatePermissionItem(list[i], `${where}[${i}]`);
    if (!checked.ok) return checked;
    items.push(checked.item);
  }
  return { ok: true, items };
}

/** 从 pack manifest 的 mcpServers[].allowTools 得到 pack 工具面层（null=未声明）。 */
export function packAllowToolsFromManifest(manifest) {
  const servers = manifest?.mcpServers;
  if (!Array.isArray(servers)) return null;
  const patterns = [];
  for (const entry of servers) {
    if (!isPlainObject(entry)) continue;
    if (!Array.isArray(entry.allowTools)) {
      patterns.push("*");
      continue;
    }
    for (const tool of entry.allowTools) {
      if (typeof tool === "string" && tool.trim()) patterns.push(tool.trim());
    }
  }
  return [...new Set(patterns)];
}

/** 两个资源模式的交集；无法相交返回 null。 */
export function intersectResourcePatterns(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return null;
  const A = a.trim();
  const B = b.trim();
  if (!A || !B) return null;
  if (A === "*") return B;
  if (B === "*") return A;
  const aWild = A.endsWith("*");
  const bWild = B.endsWith("*");
  if (!aWild && !bWild) return A === B ? A : null;
  if (aWild && bWild) {
    const pa = A.slice(0, -1);
    const pb = B.slice(0, -1);
    if (pa.startsWith(pb)) return A;
    if (pb.startsWith(pa)) return B;
    return null;
  }
  const exact = aWild ? B : A;
  const prefix = (aWild ? A : B).slice(0, -1);
  return exact.startsWith(prefix) ? exact : null;
}

/** 两层都带条件时取交集（both），只有一层带时保留该层；都不带则无条件。 */
function combineConditions(a, b) {
  if (!a && !b) return undefined;
  if (!a) return b;
  if (!b) return a;
  return { all: [a, b] };
}

function intersectItemLists(base, other) {
  const out = [];
  for (const x of base) {
    for (const y of other) {
      if (x.action !== y.action) continue;
      const resource = intersectResourcePatterns(x.resource, y.resource);
      if (resource) {
        const conditions = combineConditions(x.conditions, y.conditions);
        out.push({ action: x.action, resource, ...(conditions !== undefined ? { conditions } : {}) });
      }
    }
  }
  return dedupeItems(out);
}

function dedupeItems(items) {
  const seen = new Set();
  const out = [];
  for (const it of items) {
    const key = `${it.action}\u0000${it.resource}\u0000${JSON.stringify(it.conditions ?? null)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      action: it.action,
      resource: it.resource,
      ...(it.conditions !== undefined ? { conditions: it.conditions } : {}),
    });
  }
  return out;
}

/**
 * 编译一个岗位的生效权限：四层交集。
 *
 * @param {object} input
 * @param {Array|null} input.userPreferences  用户偏好声明
 * @param {Array|null} input.teamGrants       团队授权
 * @param {Array|null} input.roleDeclaration  岗位声明
 * @param {Array<string>|null} input.packAllowTools  pack allowTools（工具名/模式）
 * @returns {{ok:true, permissions:Array|null, restricted:boolean, layers:object}|{ok:false, error:string}}
 */
export function compileTeamRbac({ userPreferences = null, teamGrants = null, roleDeclaration = null, packAllowTools = null } = {}) {
  const u = normalizePermissionLayer(userPreferences, "userPreferences");
  if (!u.ok) return u;
  const t = normalizePermissionLayer(teamGrants, "teamGrants");
  if (!t.ok) return t;
  const r = normalizePermissionLayer(roleDeclaration, "roleDeclaration");
  if (!r.ok) return r;

  let packItems = null;
  if (packAllowTools !== null && packAllowTools !== undefined) {
    if (!Array.isArray(packAllowTools)) {
      return { ok: false, error: pendingError("pack.allowTools", "allowTools 必须是字符串数组或 null") };
    }
    packItems = dedupeItems(
      packAllowTools
        .filter((p) => typeof p === "string" && p.trim())
        .map((p) => ({ action: "call", resource: `tool:${p.trim()}` })),
    );
  }

  const nonToolLayers = [
    { name: "userPreferences", items: u.items },
    { name: "teamGrants", items: t.items },
    { name: "roleDeclaration", items: r.items },
  ];
  const declared = nonToolLayers.filter((l) => l.items !== null);
  const anyDeclared = declared.length > 0 || packItems !== null;
  if (!anyDeclared) {
    return {
      ok: true,
      permissions: null,
      restricted: false,
      layers: {
        userPreferences: null,
        teamGrants: null,
        roleDeclaration: null,
        packAllowTools: null,
      },
    };
  }

  let acc;
  if (declared.length > 0) {
    acc = dedupeItems(declared[0].items);
    for (const layer of declared.slice(1)) {
      acc = intersectItemLists(acc, layer.items);
    }
  } else {
    // 只有 pack 工具面声明时，生效面就是 pack.allowTools（工具调用）。
    acc = dedupeItems(packItems);
  }

  if (packItems !== null) {
    const toolPart = intersectItemLists(
      acc.filter((it) => it.resource.startsWith("tool:")),
      packItems,
    );
    const nonToolPart = acc.filter((it) => !it.resource.startsWith("tool:"));
    acc = dedupeItems([...nonToolPart, ...toolPart]);
  }

  return {
    ok: true,
    permissions: dedupeItems(acc),
    restricted: true,
    layers: {
      userPreferences: u.items,
      teamGrants: t.items,
      roleDeclaration: r.items,
      packAllowTools: packItems,
    },
  };
}

/**
 * 把建队模板里的 RBAC 声明编译成每岗的持久化载荷。
 * templateRbac = { userPreferences?, teamGrants? }；member.roleRbac 为岗位声明。
 */
export function compileTemplateRbac({ templateRbac = null, members = [], manifest = null } = {}) {
  const declarations = templateRbac && typeof templateRbac === "object" ? templateRbac : {};
  const user = normalizePermissionLayer(declarations.userPreferences, "fleet.rbac.userPreferences");
  if (!user.ok) return user;
  const team = normalizePermissionLayer(declarations.teamGrants, "fleet.rbac.teamGrants");
  if (!team.ok) return team;
  const packAllowTools = packAllowToolsFromManifest(manifest);

  const byRef = {};
  for (const m of members) {
    const role = normalizePermissionLayer(m.rbac ?? null, `member '${m.ref}' rbac`);
    if (!role.ok) return role;
    const compiled = compileTeamRbac({
      userPreferences: user.items,
      teamGrants: team.items,
      roleDeclaration: role.items,
      packAllowTools,
    });
    if (!compiled.ok) return compiled;
    byRef[m.ref] = {
      version: 1,
      userPreferences: user.items,
      teamGrants: team.items,
      roleDeclaration: role.items,
      packAllowTools,
      permissions: compiled.permissions,
      restricted: compiled.restricted,
    };
  }
  return { ok: true, templateRbac: { userPreferences: user.items, teamGrants: team.items, packAllowTools }, byMemberRef: byRef };
}

/** 把编译后的生效权限变成该岗的 enforce 策略集合（交给统一裁决点 evaluate）。 */
export function policiesFromMemberRbac({ principal, memberRbac }) {
  const perms = Array.isArray(memberRbac?.permissions) ? memberRbac.permissions : [];
  return perms.map((p, i) => ({
    id: `team-rbac:${principal.teamId ?? "*"}:${principal.id}:${i}`,
    principal: { kind: "agent", id: principal.id },
    resource: p.resource,
    actions: [p.action],
    effect: "allow",
    mode: "enforce",
    ...(p.conditions !== undefined ? { conditions: p.conditions } : {}),
  }));
}

/**
 * 运行期裁决一次岗位调用：复用唯一裁决点 evaluate()，默认拒绝（fail-closed）。
 * @returns {object} evaluate 结果 + record（decisionRecord）
 */
export function evaluateTeamMemberCall({
  principal,
  memberRbac,
  action,
  resource,
  channel = null,
  requestId = null,
  at = null,
  policies = undefined,
  context = null,
} = {}) {
  const effective = policies ?? policiesFromMemberRbac({ principal, memberRbac });
  const result = evaluate({
    principal,
    action,
    resource,
    policies: effective,
    defaultEffect: "deny",
    context,
  });
  const record = decisionRecord(result, { at: at ?? new Date().toISOString(), channel, requestId });
  return { ...result, record, allowed: result.decision === true };
}

/**
 * 撤销某岗一份权限（只改持久化的生效权限清单；不登出、不换令牌）。
 * 返回 { ok, rbac, removed }；没命中返回 ok:false，由路由转 404。
 */
export function revokeTeamPermission(memberRbac, { action, resource } = {}) {
  if (!memberRbac || !Array.isArray(memberRbac.permissions)) {
    return { ok: false, error: "该岗位没有可撤销的 RBAC 声明" };
  }
  const next = [];
  let removed = 0;
  for (const p of memberRbac.permissions) {
    if (p.action === action && p.resource === resource) {
      removed += 1;
      continue;
    }
    next.push(p);
  }
  if (!removed) return { ok: false, error: "未找到匹配的权限项" };
  return { ok: true, removed, rbac: { ...memberRbac, permissions: next } };
}

/** 便于读面展示：某权限是否落在生效权限内（展示用途，不是裁决点）。 */
export function memberRbacAllows(memberRbac, action, resource) {
  const perms = Array.isArray(memberRbac?.permissions) ? memberRbac.permissions : [];
  return perms.some((p) => p.action === action && matchResource(p.resource, resource));
}