// ── RBAC 服务接入清单（规则层：内部系统建设 + 外部系统接入的单一契约）────────
//
// 一个业务服务（内部自建 / 外部接入）通过 `rbac/services/<service>.json` 声明：
//   · 自己是哪套系统（service/domain/kind/owner，shadow→enforce 的切换档）；
//   · 每个业务动作叫什么、属于哪类（read/create/update/delete/call）、对应哪个 HTTP 路由；
//   · 默认角色模板（viewer/operator/admin…）和身份要求；
//   · 可选扫描配置（仓内真实写路由必须被 actions 全覆盖）。
//
// 校验器/匹配器/策略模板均为纯函数，不碰 DB/env；`scripts/rbac-onboarding.mjs`
// 与运行时业务闸、外部接入网关共用这一份实现。
//
// 规范形状：
//   · 资源：`api:<service>/<action>`
//   · 策略动作：read/create/update/delete/call（`write` 归一到 update）
//   · 未知字段/未知动作/重复路由一律显式报错，不静默修正。

import { matchResource } from "./rbac-decision.js";

export const SERVICE_MANIFEST_SCHEMA = "rbac-service/v1";

export const ACTION_KINDS = Object.freeze(["read", "write", "update", "create", "delete", "call"]);
export const HTTP_METHODS = Object.freeze(["GET", "POST", "PUT", "PATCH", "DELETE"]);
export const SERVICE_KINDS = Object.freeze(["internal", "external"]);
export const ROLLOUT_MODES = Object.freeze(["shadow", "enforce"]);

const KIND_TO_RBAC_ACTION = Object.freeze({
  read: "read",
  write: "update",
  update: "update",
  create: "create",
  delete: "delete",
  call: "call",
});

const SLUG_RE = /^[a-z][a-z0-9-]{1,38}$/;
const ROLE_SLUG_RE = /^[a-z][a-z0-9_-]{1,38}$/;
const ENV_RE = /^[A-Z][A-Z0-9_]*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

export function mapKindToRbacAction(kind) {
  return KIND_TO_RBAC_ACTION[String(kind ?? "").toLowerCase()] ?? "call";
}

export function serviceResource(service, actionName) {
  return `api:${service}/${actionName}`;
}

export function normalizeManifestPath(p) {
  let s = String(p ?? "").trim();
  if (!s.startsWith("/")) return s;
  s = s.replace(/\/{2,}/g, "/");
  if (s.length > 1 && s.endsWith("/")) s = s.slice(0, -1);
  return s;
}

function escapeRegex(seg) {
  return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 编译路由模板：`:id` 与 `{id}` 都视为单个路径参数。 */
export function compileRoutePath(path) {
  const norm = normalizeManifestPath(path);
  const segs = norm.split("/").filter(Boolean);
  const params = [];
  const source = segs
    .map((seg) => {
      const m = seg.match(/^(?::([A-Za-z_][A-Za-z0-9_]*))$/) || seg.match(/^\{([A-Za-z_][A-Za-z0-9_]*)\}$/);
      if (m) {
        params.push(m[1]);
        return `(?<${m[1]}>[^/]+)`;
      }
      return escapeRegex(seg);
    })
    .join("/");
  return {
    path: norm,
    segments: segs.length,
    params,
    regex: new RegExp(`^/${source}/?$`),
  };
}

function validateScan(scan, errors) {
  if (scan === undefined) return;
  if (!isPlainObject(scan)) {
    errors.push("scan 必须是对象");
    return;
  }
  if (typeof scan.repo !== "string" || !scan.repo.trim()) errors.push("scan.repo 必须是非空字符串");
  if (!Array.isArray(scan.files) || scan.files.length === 0) {
    errors.push("scan.files 必须是非空数组（相对 scan.repo 的源码文件）");
  } else {
    for (const f of scan.files) {
      if (typeof f !== "string" || !f.trim()) errors.push("scan.files 每项必须是非空字符串");
      else if (f.startsWith("/") || f.includes("..")) errors.push(`scan.files 只允许仓内相对路径：${f}`);
    }
  }
  if (!["fastapi", "express"].includes(scan.framework)) {
    errors.push("scan.framework 只支持 fastapi | express");
  }
  if (scan.prefix !== undefined) {
    if (typeof scan.prefix !== "string" || !scan.prefix.startsWith("/")) errors.push("scan.prefix 必须以 / 开头");
  }
  if (scan.prefixMode !== undefined && !["framework", "all"].includes(scan.prefixMode)) {
    errors.push("scan.prefixMode 只支持 framework | all");
  }
  if (scan.exclude !== undefined && (!Array.isArray(scan.exclude) || scan.exclude.some((x) => typeof x !== "string"))) {
    errors.push("scan.exclude 必须是字符串数组");
  }
  if (scan.ignoreWrites !== undefined && (!Array.isArray(scan.ignoreWrites) || scan.ignoreWrites.some((x) => typeof x !== "string"))) {
    errors.push("scan.ignoreWrites 必须是字符串数组（形如 POST /path）");
  }
}

/**
 * 校验服务接入清单。只报错不修正：任何一条不合法都返回 ok:false。
 * @returns {{ok:boolean, errors:string[], warnings:string[]}}
 */
export function validateServiceManifest(manifest) {
  const errors = [];
  const warnings = [];
  if (!isPlainObject(manifest)) {
    return { ok: false, errors: ["清单必须是 JSON 对象"], warnings };
  }
  if (manifest.schema !== SERVICE_MANIFEST_SCHEMA) errors.push(`schema 必须是 ${SERVICE_MANIFEST_SCHEMA}`);
  if (typeof manifest.service !== "string" || !SLUG_RE.test(manifest.service)) {
    errors.push("service 必须是 2-39 位小写字母/数字/连字符，且以字母开头");
  }
  if (typeof manifest.title !== "string" || !manifest.title.trim()) errors.push("title 必须是非空字符串");
  if (typeof manifest.domain !== "string" || !manifest.domain.trim()) errors.push("domain 必须是非空字符串");
  if (!SERVICE_KINDS.includes(manifest.kind)) errors.push(`kind 必须是 ${SERVICE_KINDS.join(" | ")}`);
  if (typeof manifest.owner !== "string" || !manifest.owner.trim()) errors.push("owner 必须是非空字符串");
  if (!ROLLOUT_MODES.includes(manifest.mode)) errors.push(`mode 必须是 ${ROLLOUT_MODES.join(" | ")}`);

  if (manifest.rollout !== undefined) {
    if (!isPlainObject(manifest.rollout)) {
      errors.push("rollout 必须是对象");
    } else {
      if (!ROLLOUT_MODES.includes(manifest.rollout.stage)) errors.push("rollout.stage 必须是 shadow | enforce");
      if (manifest.rollout.since !== undefined && !DATE_RE.test(String(manifest.rollout.since))) {
        errors.push("rollout.since 必须是 YYYY-MM-DD");
      }
      if (manifest.rollout.stage && manifest.mode && manifest.rollout.stage !== manifest.mode) {
        errors.push(`rollout.stage(${manifest.rollout.stage}) 必须与 mode(${manifest.mode}) 一致`);
      }
    }
  }

  if (manifest.identity !== undefined) {
    if (!isPlainObject(manifest.identity)) {
      errors.push("identity 必须是对象");
    } else {
      if (typeof manifest.identity.require !== "boolean") errors.push("identity.require 必须是布尔值");
      if (manifest.identity.audience !== undefined && (typeof manifest.identity.audience !== "string" || !manifest.identity.audience.trim())) {
        errors.push("identity.audience 必须是非空字符串");
      }
    }
  } else if (manifest.kind === "external") {
    warnings.push("外部接入系统未声明 identity；公网/多租户入口应显式写 identity.require=true");
  }

  if (manifest.upstream !== undefined) {
    if (!isPlainObject(manifest.upstream)) errors.push("upstream 必须是对象");
    else {
      if (manifest.upstream.baseUrlEnv !== undefined && (typeof manifest.upstream.baseUrlEnv !== "string" || !ENV_RE.test(manifest.upstream.baseUrlEnv))) {
        errors.push("upstream.baseUrlEnv 必须是大写环境变量名");
      }
      if (manifest.upstream.repo !== undefined && typeof manifest.upstream.repo !== "string") errors.push("upstream.repo 必须是字符串");
    }
  }

  if (manifest.guard !== undefined) {
    if (!isPlainObject(manifest.guard)) errors.push("guard 必须是对象");
    else if (manifest.guard.unmatched !== undefined && !["next", "deny"].includes(manifest.guard.unmatched)) {
      errors.push("guard.unmatched 只能是 next | deny");
    }
  }

  validateScan(manifest.scan, errors);

  const actions = manifest.actions;
  const actionNames = new Set();
  const seenRoute = new Map();
  const seenPathShape = new Map();
  if (!Array.isArray(actions) || actions.length === 0) {
    errors.push("actions 必须是非空数组");
  } else {
    actions.forEach((a, i) => {
      const at = `actions[${i}]`;
      if (!isPlainObject(a)) {
        errors.push(`${at} 必须是对象`);
        return;
      }
      if (typeof a.name !== "string" || !SLUG_RE.test(a.name)) errors.push(`${at}.name 必须是合法动作 slug`);
      if (typeof a.title !== "string" || !a.title.trim()) errors.push(`${at}.title 必须是非空字符串`);
      if (!ACTION_KINDS.includes(a.kind)) errors.push(`${at}.kind 必须是 ${ACTION_KINDS.join(" | ")}`);
      const method = String(a.method ?? "").toUpperCase();
      if (!HTTP_METHODS.includes(method)) errors.push(`${at}.method 必须是 ${HTTP_METHODS.join(" | ")}`);
      if (typeof a.path !== "string" || !a.path.startsWith("/") || a.path.includes("?") || a.path.includes("#") || a.path.includes("*")) {
        errors.push(`${at}.path 必须是合法路径（/ 开头、无查询串、无通配符）`);
      }
      if (typeof a.name === "string") {
        if (actionNames.has(a.name)) errors.push(`${at}.name 重复：${a.name}`);
        actionNames.add(a.name);
      }
      if (method && typeof a.path === "string" && a.path.startsWith("/")) {
        const key = `${method} ${normalizeManifestPath(a.path)}`;
        if (seenRoute.has(key)) errors.push(`${at} 路由重复：${key}（与 ${seenRoute.get(key)} 冲突）`);
        else seenRoute.set(key, at);
        const shape = key.replace(/\{[^}]+\}|:[A-Za-z_][A-Za-z0-9_]*/g, ":p");
        if (seenPathShape.has(shape) && seenPathShape.get(shape) !== key) {
          errors.push(`${at} 路由与 ${seenPathShape.get(shape)} 只差参数名：${key}`);
        } else {
          seenPathShape.set(shape, key);
        }
      }
      if (a.conditions !== undefined && (a.conditions === null || typeof a.conditions !== "object")) {
        errors.push(`${at}.conditions 必须是对象（策略条件由入口/策略表统一维护）`);
      }
    });
  }

  if (manifest.roles !== undefined) {
    if (!Array.isArray(manifest.roles)) {
      errors.push("roles 必须是数组");
    } else {
      const roleIds = new Set();
      manifest.roles.forEach((r, i) => {
        const at = `roles[${i}]`;
        if (!isPlainObject(r)) {
          errors.push(`${at} 必须是对象`);
          return;
        }
        if (typeof r.id !== "string" || !ROLE_SLUG_RE.test(r.id)) errors.push(`${at}.id 必须是合法角色 slug`);
        else if (roleIds.has(r.id)) errors.push(`${at}.id 重复：${r.id}`);
        else roleIds.add(r.id);
        if (r.title !== undefined && typeof r.title !== "string") errors.push(`${at}.title 必须是字符串`);
        if (!Array.isArray(r.actions) || r.actions.length === 0) {
          errors.push(`${at}.actions 必须是非空数组`);
        } else {
          for (const ref of r.actions) {
            if (ref === "*") continue;
            if (typeof ref !== "string" || !actionNames.has(ref)) {
              errors.push(`${at}.actions 引用了未声明动作：${ref}`);
            }
          }
        }
      });
    }
  }

  if (manifest.kind === "internal" && manifest.mode === "enforce" && !manifest.scan) {
    warnings.push("内部系统未配 scan：构建期无法自动核对「写路由全覆盖」，建议补 scan");
  }

  return { ok: errors.length === 0, errors, warnings };
}

/**
 * 归一化清单：补 resource / rbacAction / 编译后的正则，不改原对象。
 */
export function normalizeServiceManifest(manifest) {
  const check = validateServiceManifest(manifest);
  if (!check.ok) {
    const err = new Error(`服务接入清单不合法：${check.errors.join("；")}`);
    err.errors = check.errors;
    throw err;
  }
  const actions = manifest.actions.map((a) => {
    const compiled = compileRoutePath(a.path);
    const kind = a.kind;
    return {
      ...a,
      method: a.method.toUpperCase(),
      path: compiled.path,
      resource: serviceResource(manifest.service, a.name),
      rbacAction: mapKindToRbacAction(kind),
      compiled,
    };
  });
  const roles = (manifest.roles ?? []).map((r) => ({
    ...r,
    resolvedActions: r.actions.includes("*") ? actions.map((a) => a.name) : [...new Set(r.actions)],
  }));
  return { ...manifest, actions, roles };
}

/**
 * 把 (method, pathname) 映射到清单里的规范业务动作。
 * @returns {{service:string, name:string, title:string, kind:string, resource:string, rbacAction:string, params:object}|null}
 */
export function matchManifestRoute(manifest, method, pathname) {
  const m = String(method ?? "").toUpperCase();
  const clean = String(pathname ?? "").split("?")[0] || "/";
  const normPath = normalizeManifestPath(clean);
  const actions = manifest.actions ?? [];
  for (const a of actions) {
    const actionMethod = String(a.method ?? "").toUpperCase();
    if (actionMethod !== m) continue;
    const compiled = a.compiled ?? compileRoutePath(a.path);
    if (!compiled.regex.test(normPath)) continue;
    const params = {};
    const exec = compiled.regex.exec(normPath);
    for (const key of compiled.params) {
      try {
        params[key] = decodeURIComponent(exec.groups?.[key] ?? "");
      } catch {
        params[key] = exec.groups?.[key] ?? "";
      }
    }
    const name = a.name;
    const kind = a.kind;
    return {
      service: manifest.service,
      name,
      title: a.title,
      kind,
      resource: serviceResource(manifest.service, name),
      rbacAction: mapKindToRbacAction(kind),
      params,
    };
  }
  return null;
}

/** 展开角色（`*` = 该服务全部已声明动作），返回 resource×action 项。 */
export function resolveRoleGrants(manifest, role) {
  const actions = manifest.actions ?? [];
  const wanted = new Set(role.actions.includes("*") ? actions.map((a) => a.name) : role.actions);
  return actions
    .filter((a) => wanted.has(a.name))
    .map((a) => ({
      action: mapKindToRbacAction(a.kind),
      resource: serviceResource(manifest.service, a.name),
    }));
}

/**
 * 由清单角色模板生成可直接 POST /api/rbac/policies 的扁平策略骨架（每条策略一个 resource）。
 * 策略 id 为 `<service>-<roleId>-<actionName>`；默认 enforce，调用方负责确认是否落库。
 */
export function manifestPolicyTemplates(manifest, { mode = "enforce" } = {}) {
  const prefix = `api:${manifest.service}/`;
  const out = [];
  for (const role of manifest.roles ?? []) {
    const byResource = new Map();
    for (const g of resolveRoleGrants(manifest, role)) {
      const arr = byResource.get(g.resource) ?? [];
      if (!arr.includes(g.action)) arr.push(g.action);
      byResource.set(g.resource, arr);
    }
    for (const [resource, actions] of byResource.entries()) {
      const actionName = resource.startsWith(prefix) ? resource.slice(prefix.length) : resource;
      out.push({
        id: `${manifest.service}-${role.id}-${actionName}`,
        principal: role.principal ?? { kind: "role", id: role.id },
        effect: "allow",
        mode,
        service: manifest.service,
        role: role.id,
        title: `${role.title ?? role.id} · ${actionName}`,
        resource,
        actions,
      });
    }
  }
  return out;
}

export { matchResource };
