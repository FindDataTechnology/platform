// ── AI 生成 CRUD 的权限内嵌（agent-rbac us-rbac-crud-generation）─────────────
//
// 生成物不许自带一套角色表：每个动作（list/create/modify/delete）的鉴权路径都
// 直接调用统一裁决点 `evaluate()`，资源名 `crud:<name>`。策略由调用方注入，
// 所以同一份生成物既能跑在用户主体（读写自己的行）也能跑在 agent 主体
// （未获写授权时写入被拒）。
//
// 纯函数：generateCrudRouterSource(spec) → 一段可落盘的 ESM 源码。

const CRUD_ACTION_KEYS = Object.freeze(["list", "create", "modify", "delete"]);
const CRUD_ACTION_MAP = Object.freeze({
  list: "read",
  create: "create",
  modify: "update",
  delete: "delete",
});

export function crudResource(name) {
  return `crud:${name}`;
}

export function normalizeCrudSpec(spec = {}) {
  const errors = [];
  const name = typeof spec.name === "string" ? spec.name.trim() : "";
  if (!name || !/^[a-z][a-z0-9_-]*$/i.test(name)) errors.push("name 必填（字母开头的标识符）");
  const ownerField = typeof spec.ownerField === "string" && spec.ownerField.trim() ? spec.ownerField.trim() : "owner";
  const actions = Array.isArray(spec.actions) && spec.actions.length ? spec.actions : [...CRUD_ACTION_KEYS];
  for (const a of actions) {
    if (!CRUD_ACTION_KEYS.includes(a)) errors.push(`未知动作：${String(a)}（可选 ${CRUD_ACTION_KEYS.join("/")}）`);
  }
  const fields = Array.isArray(spec.fields) ? spec.fields : [];
  const decisionModule = typeof spec.decisionModule === "string" && spec.decisionModule.trim() ? spec.decisionModule.trim() : "../lib/rbac-decision.js";
  return {
    ok: errors.length === 0,
    errors,
    spec: { name, ownerField, actions: [...new Set(actions)], fields, decisionModule },
  };
}

/**
 * 生成 CRUD 路由源码。
 * @param {object} spec
 * @param {string} spec.name            资源名（策略资源 crud:<name>）
 * @param {string} [spec.ownerField]    归属字段（默认 owner）
 * @param {string[]} [spec.actions]     list/create/modify/delete 的子集
 * @param {Array}  [spec.fields]        业务字段说明（仅文档性）
 * @param {string} [spec.decisionModule] evaluate 的 import 说明符
 * @returns {string} ESM 源码
 */
export function generateCrudRouterSource(spec) {
  const norm = normalizeCrudSpec(spec);
  if (!norm.ok) throw new Error(`非法 CRUD 规格：${norm.errors.join("；")}`);
  const { name, ownerField, actions, fields, decisionModule } = norm.spec;
  const resource = crudResource(name);
  const enabled = (a) => actions.includes(a);
  const fieldsDoc = fields.length
    ? fields.map((f) => `//   · ${f?.name ?? "(未命名字段)"}${f?.type ? `: ${f.type}` : ""}`).join("\n")
    : "//   · （未声明业务字段）";

  const parts = [];
  parts.push(`// ── 由 lib/rbac-crud-gen.js 生成 —— 资源 ${resource} ─────────────────────────
// 鉴权：每个动作都调用统一裁决点 evaluate()；本文件不持有任何角色表/权限表。
// 动作映射：${actions.map((a) => `${a}→${CRUD_ACTION_MAP[a]}`).join("，")}
${fieldsDoc}
// 生成时间：${new Date().toISOString()}

import { Router } from "express";
import { evaluate } from ${JSON.stringify(decisionModule)};

export const CRUD_RESOURCE = ${JSON.stringify(resource)};
export const CRUD_OWNER_FIELD = ${JSON.stringify(ownerField)};
export const CRUD_ACTION_MAP = Object.freeze(${JSON.stringify(CRUD_ACTION_MAP)});
export const CRUD_ENABLED_ACTIONS = Object.freeze(${JSON.stringify(actions)});

export function createCrudRouter({ policies = () => [], rows = [], onDecision = null } = {}) {
  const router = Router();
  const ownerField = CRUD_OWNER_FIELD;
  const listOfPolicies = () => (typeof policies === "function" ? policies() : policies);
  let seq = rows.reduce((m, r) => Math.max(m, Number(String(r?.id ?? "").split("-").pop()) || 0), 0);

  // 统一裁决调用：每个动作都从这里过，绝不在生成物里另起一套角色判断。
  const decide = (req, action) => {
    const principal = req.rbacPrincipal ?? req.principal ?? req.user ?? null;
    const result = evaluate({
      principal,
      action,
      resource: CRUD_RESOURCE,
      policies: listOfPolicies(),
      defaultEffect: "deny",
    });
    if (typeof onDecision === "function") onDecision(result, principal, req);
    return { principal, result };
  };

  const deny = (res, result, code = "RBAC_DENIED", reason = null) =>
    res.status(403).json({
      error: "permission denied",
      code,
      verdict: result?.verdict ?? "deny",
      policyId: result?.policyId ?? null,
      reason: reason ?? result?.reason ?? null,
    });

  const owned = (row, principal) => Boolean(row && principal && row[ownerField] === principal.id);
`);

  if (enabled("list")) {
    parts.push(`
  router.get("/", (req, res) => {
    const { principal, result } = decide(req, "read");
    if (!result.decision) return deny(res, result);
    const items = rows.filter((r) => owned(r, principal));
    res.json({ items });
  });

  router.get("/:id", (req, res) => {
    const { principal, result } = decide(req, "read");
    if (!result.decision) return deny(res, result);
    const row = rows.find((r) => r.id === req.params.id);
    if (!row) return res.status(404).json({ error: "not found" });
    if (!owned(row, principal)) return deny(res, result, "RBAC_OWNER_DENIED", "只能读自己的行");
    res.json(row);
  });
`);
  }

  if (enabled("create")) {
    parts.push(`
  router.post("/", (req, res) => {
    const { principal, result } = decide(req, "create");
    if (!result.decision) return deny(res, result);
    const body = { ...(req.body ?? {}) };
    delete body.id;
    const row = { ...body, id: \`\${CRUD_RESOURCE.split(":")[1]}-\${++seq}\`, [ownerField]: principal.id };
    rows.push(row);
    res.status(201).json(row);
  });
`);
  }

  if (enabled("modify")) {
    parts.push(`
  router.patch("/:id", (req, res) => {
    const { principal, result } = decide(req, "update");
    if (!result.decision) return deny(res, result);
    const row = rows.find((r) => r.id === req.params.id);
    if (!row) return res.status(404).json({ error: "not found" });
    if (!owned(row, principal)) return deny(res, result, "RBAC_OWNER_DENIED", "只能改自己的行");
    const patch = { ...(req.body ?? {}) };
    delete patch.id;
    delete patch[ownerField];
    Object.assign(row, patch);
    res.json(row);
  });
`);
  }

  if (enabled("delete")) {
    parts.push(`
  router.delete("/:id", (req, res) => {
    const { principal, result } = decide(req, "delete");
    if (!result.decision) return deny(res, result);
    const idx = rows.findIndex((r) => r.id === req.params.id);
    if (idx < 0) return res.status(404).json({ error: "not found" });
    if (!owned(rows[idx], principal)) return deny(res, result, "RBAC_OWNER_DENIED", "只能删自己的行");
    rows.splice(idx, 1);
    res.json({ deleted: true });
  });
`);
  }

  parts.push(`
  return router;
}
`);
  return parts.join("");
}