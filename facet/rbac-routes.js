// ── Agent RBAC 读写面 + 运行时闸（agent-rbac 地基）────────────────────────────
//
// 三件事，一件比一件靠上：
//   1. 策略存储：`rbac_policies`（一条策略 = 主体 × 资源 × 动作集合 → allow/deny，
//      带 mode=shadow|enforce 与 revoked_at 软撤销）。
//   2. 决策记录：`rbac_decisions`（每次裁决一行，schema 由 lib/rbac-decision.js
//      decisionRecord() 统一给，读面/前端/落库不再各写一套字段名）。
//   3. 运行时闸：`rbacMiddleware()` 把 /api 写方法接到裁决点上。
//
// 默认档已经收编：Agent/服务默认拒绝（构造时 fallbackDefaultEffect=deny，
// 可在 rbac_settings.default_effect 里显式切回 allow），人类账号沿用既有登录/
// 管理员鉴权默认放行（显式 deny 策略仍可拦）。新建策略默认 mode=enforce。
//
// 撤销即时生效：策略每次请求现查（不做进程内缓存），us-rbac-live-revocation-audit
// A1 的「下一请求即被拒」由此成立。查询失败时按「空策略集」处理并记一条原因，
// 不让 DB 抖动变成放行或不放行的静默决定。

import { randomUUID } from "node:crypto";
import { DEFAULT_ROLE_TEMPLATES } from "../lib/dashboard-rbac.js";
import {
  ACTIONS,
  PRINCIPAL_KINDS,
  decisionRecord,
  evaluate,
  validatePolicy,
} from "../lib/rbac-decision.js";
import { parseRolePrincipalId, roleScopeReport, validateRoleDeclaration } from "../lib/rbac-roles.js";
import { declaredToolFaceInputs, effectiveToolFace, evaluateToolCall, patternMatchesTool } from "../lib/rbac-toolface.js";
import { evaluateDirAccess } from "../lib/rbac-directory.js";
import { mcpToolsForPrincipal, projectViews } from "../lib/rbac-projection.js";
import { RESOURCE_CATALOG } from "../lib/rbac-resource-catalog.js";
import { businessRouteCatalog, matchBusinessRoute } from "../lib/rbac-wire.js";
import { aggregateSurface } from "../lib/rbac-surface-alarm.js";
import { identityConfigFromEnv, verifyIdentityHeaders } from "../lib/rbac-identity.js";
import {
  createEntryIssuer,
  issuerConfigFromEnv,
  verifyIssuerToken,
} from "../lib/rbac-entry-issuer.js";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
// 设备配对门用 bind code / Ed25519 挑战签名自证（facet/pairing.js）；
// pack.distribute 的公开遥测上报（/api/pack-distribute/events）是浏览器 sendBeacon
// 的无 Cookie 公开写面，只有事件白名单 + 按 IP/siteId 限流 + 按 siteId+shareId 归因，
// 不读取也不要求身份凭据。这些路由自身就是边界，匿名调用必须能到达路由而不是被
// RBAC_IDENTITY_REQUIRE=1 的缺凭证 401 挡在门外。
const PUBLIC_WRITE_PATHS = new Set([
  "/api/app/challenge",
  "/api/app/login",
  "/api/app/pair",
  "/api/pack-distribute/events",
]);
const METHOD_ACTION = {
  GET: "read",
  HEAD: "read",
  OPTIONS: "read",
  POST: "create",
  PUT: "update",
  PATCH: "update",
  DELETE: "delete",
};

const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS rbac_policies (
     id text PRIMARY KEY,
     principal_kind text NOT NULL,
     principal_id text NOT NULL,
     resource text NOT NULL,
     actions text[] NOT NULL,
     effect text NOT NULL,
     mode text NOT NULL DEFAULT 'enforce',
     conditions jsonb,
     note text,
     created_by text,
     created_at timestamptz NOT NULL DEFAULT now(),
     revoked_at timestamptz,
     revoked_by text
   )`,
  `CREATE INDEX IF NOT EXISTS rbac_policies_live_idx
     ON rbac_policies (principal_kind, principal_id)
     WHERE revoked_at IS NULL`,
  `CREATE TABLE IF NOT EXISTS rbac_decisions (
     id bigserial PRIMARY KEY,
     at timestamptz NOT NULL DEFAULT now(),
     principal_kind text,
     principal_id text,
     team_id text,
     action text,
     resource text,
     verdict text NOT NULL,
     decision boolean NOT NULL,
     enforced boolean NOT NULL DEFAULT false,
     policy_id text,
     mode text,
     reason text,
     channel text,
     request_id text
   )`,
  `CREATE INDEX IF NOT EXISTS rbac_decisions_at_idx ON rbac_decisions (at DESC)`,
  `CREATE INDEX IF NOT EXISTS rbac_decisions_principal_idx
     ON rbac_decisions (principal_id, at DESC)`,
  // 全局档位设置（目前只有 default_effect）：唯一一行 key='default_effect'。
  // 之前「默认档 allow」硬编码在代码里，读面只能写死「当前默认档：放行」；
  // 收到这里之后，档位可查可改，读面读的是同一份事实。
  `CREATE TABLE IF NOT EXISTS rbac_settings (
     key text PRIMARY KEY,
     value jsonb NOT NULL,
     updated_by text,
     updated_at timestamptz NOT NULL DEFAULT now()
   )`,
  // 既有库上新建策略的默认档从 shadow 收紧为 enforce（老策略行不动）。
  `ALTER TABLE rbac_policies ALTER COLUMN mode SET DEFAULT 'enforce'`,
  // 统一权限内核 v1：策略可选条件表达式（jsonb；结构与求值见 lib/rbac-conditions.js）。
  `ALTER TABLE rbac_policies ADD COLUMN IF NOT EXISTS conditions jsonb`,
  // 角色模板与显式角色绑定：dashboard/workbench 等复合资源按模板裁决；
  // 个人编辑（dashboard:self:*）自服务，团队模板发布（dashboard:team:*）要求 approver+。
  `CREATE TABLE IF NOT EXISTS rbac_role_templates (
     id text PRIMARY KEY,
     name text NOT NULL,
     description text,
     actions text[] NOT NULL,
     resources text[] NOT NULL,
     groups text[] NOT NULL DEFAULT '{}',
     created_by text,
     created_at timestamptz NOT NULL DEFAULT now(),
     updated_at timestamptz NOT NULL DEFAULT now(),
     revoked_at timestamptz
   )`,
  `CREATE TABLE IF NOT EXISTS rbac_role_assignments (
     id bigserial PRIMARY KEY,
     principal_kind text NOT NULL,
     principal_id text NOT NULL,
     role_id text NOT NULL,
     scope text NOT NULL DEFAULT 'platform',
     created_by text,
     created_at timestamptz NOT NULL DEFAULT now(),
     revoked_at timestamptz
   )`,
  `CREATE INDEX IF NOT EXISTS rbac_role_assignments_live_idx
     ON rbac_role_assignments (principal_kind, principal_id)
     WHERE revoked_at IS NULL`,
];

/** 一行 DB row → 策略对象（读面与裁决共用同形）。 */
function rowToPolicy(row) {
  if (!row) return null;
  return {
    id: row.id,
    principal: { kind: row.principal_kind, id: row.principal_id },
    resource: row.resource,
    actions: Array.isArray(row.actions) ? row.actions : [],
    effect: row.effect,
    mode: row.mode ?? "enforce",
    ...(row.conditions !== undefined && row.conditions !== null ? { conditions: row.conditions } : {}),
    note: row.note ?? null,
    createdBy: row.created_by ?? null,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    revokedAt: row.revoked_at
      ? (row.revoked_at instanceof Date ? row.revoked_at.toISOString() : row.revoked_at)
      : null,
    revokedBy: row.revoked_by ?? null,
  };
}

function rowToRoleTemplate(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? "",
    actions: Array.isArray(row.actions) ? row.actions : [],
    resources: Array.isArray(row.resources) ? row.resources : [],
    groups: Array.isArray(row.groups) ? row.groups : [],
    createdBy: row.created_by ?? null,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
    revokedAt: row.revoked_at ? (row.revoked_at instanceof Date ? row.revoked_at.toISOString() : row.revoked_at) : null,
  };
}

function rowToRoleAssignment(row) {
  if (!row) return null;
  return {
    id: row.id,
    principalKind: row.principal_kind,
    principalId: row.principal_id,
    roleId: row.role_id,
    scope: row.scope ?? "platform",
    createdBy: row.created_by ?? null,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    revokedAt: row.revoked_at ? (row.revoked_at instanceof Date ? row.revoked_at.toISOString() : row.revoked_at) : null,
  };
}

/**
 * 策略/决策的存取层。`query` 注入以便单测用内存假实现（与仓库其他 lib 同一条
 * 纪律：不 import 全局池，测试不该碰真库）。
 */
export function createRbacStore({ query, defaultEffect = "allow" } = {}) {
  if (typeof query !== "function") throw new TypeError("createRbacStore requires query(sql, params)");
  let schemaReady = null;
  const fallbackDefaultEffect = defaultEffect === "deny" ? "deny" : "allow";
  // 默认档的短缓存：设置很少改，但热路径每次都读 DB 会把一次抖动放大成全员拒绝。
  // 5s TTL + 本进程 setDefaultEffect 立即写缓存；DB 读失败时退回上次已知值。
  let cachedDefaultEffect = null;
  let cachedDefaultAt = 0;
  const DEFAULT_EFFECT_TTL_MS = 5000;

  async function ensureSchema() {
    if (!schemaReady) {
      schemaReady = (async () => {
        for (const sql of SCHEMA_SQL) await query(sql);
        // 默认角色模板只种一次（不覆盖已有编辑）；应用层仍可修改/撤销。
        for (const t of DEFAULT_ROLE_TEMPLATES) {
          await query(
            `INSERT INTO rbac_role_templates (id, name, description, actions, resources, groups, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,'system')
             ON CONFLICT (id) DO NOTHING`,
            [t.id, t.name, t.description, t.actions, t.resources, t.groups],
          );
        }
      })().catch((e) => {
        schemaReady = null;
        throw e;
      });
    }
    return schemaReady;
  }

  async function listPolicies({ includeRevoked = false } = {}) {
    await ensureSchema();
    const sql = includeRevoked
      ? "SELECT * FROM rbac_policies ORDER BY created_at DESC"
      : "SELECT * FROM rbac_policies WHERE revoked_at IS NULL ORDER BY created_at DESC";
    const r = await query(sql);
    return (r.rows ?? []).map(rowToPolicy);
  }

  /** 裁决热路径：只要活策略。失败抛错，由调用方决定降级口径。 */
  async function livePolicies() {
    await ensureSchema();
    const r = await query("SELECT * FROM rbac_policies WHERE revoked_at IS NULL");
    return (r.rows ?? []).map(rowToPolicy);
  }

  async function upsertPolicy(policy, { actor } = {}) {
    const check = validatePolicy(policy);
    if (!check.ok) {
      const err = new Error(check.errors.join("；"));
      err.code = "INVALID_POLICY";
      err.errors = check.errors;
      throw err;
    }
    await ensureSchema();
    const id = policy.id.trim();
    const r = await query(
      `INSERT INTO rbac_policies
         (id, principal_kind, principal_id, resource, actions, effect, mode, conditions, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (id) DO UPDATE SET
         principal_kind = EXCLUDED.principal_kind,
         principal_id   = EXCLUDED.principal_id,
         resource       = EXCLUDED.resource,
         actions        = EXCLUDED.actions,
         effect         = EXCLUDED.effect,
         mode           = EXCLUDED.mode,
         conditions     = EXCLUDED.conditions,
         note           = EXCLUDED.note,
         revoked_at     = NULL,
         revoked_by     = NULL
       RETURNING *`,
      [
        id,
        policy.principal.kind,
        policy.principal.id,
        policy.resource,
        policy.actions,
        policy.effect,
        policy.mode ?? "enforce",
        policy.conditions === undefined || policy.conditions === null
          ? null
          : JSON.stringify(policy.conditions),
        policy.note ?? null,
        actor ?? null,
      ],
    );
    return rowToPolicy(r.rows?.[0]);
  }

  async function revokePolicy(id, { actor } = {}) {
    await ensureSchema();
    const r = await query(
      `UPDATE rbac_policies SET revoked_at = now(), revoked_by = $2
        WHERE id = $1 AND revoked_at IS NULL RETURNING *`,
      [id, actor ?? null],
    );
    return rowToPolicy(r.rows?.[0] ?? null);
  }

  async function recordDecision(record) {
    await ensureSchema();
    const r = await query(
      `INSERT INTO rbac_decisions
         (principal_kind, principal_id, team_id, action, resource, verdict,
          decision, enforced, policy_id, mode, reason, channel, request_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       RETURNING id`,
      [
        record.principalKind, record.principalId, record.teamId,
        record.action, record.resource, record.verdict,
        record.decision, record.enforced, record.policyId, record.mode,
        record.reason, record.channel, record.requestId,
      ],
    );
    // 返回行 id：拒绝响应要带 decisionId，和 rbac_decisions 里的那一行对得上。
    return r?.rows?.[0]?.id ?? null;
  }

  async function listDecisions({ principalId = null, principalKind = null, since = null, until = null, limit = 100 } = {}) {
    await ensureSchema();
    const capped = Math.min(Math.max(Number(limit) || 100, 1), 500);
    // 过滤条件按需拼（全部走参数化，值不进 SQL 文本）。
    //  · principalId 单独给：按 id 匹配，不限 kind（email 过滤同时命中 user 行）
    //  · principalKind 单独给：`agent:legal-1` 这类带前缀写法按 kind 消歧
    //  · since / until：按时间窗检索（ISO 时间串，含端点）
    const where = [];
    const params = [];
    if (principalId) {
      params.push(String(principalId));
      where.push(`principal_id = $${params.length}`);
    }
    if (principalKind) {
      params.push(String(principalKind));
      where.push(`principal_kind = $${params.length}`);
    }
    if (since) {
      params.push(since);
      where.push(`at >= $${params.length}`);
    }
    if (until) {
      params.push(until);
      where.push(`at <= $${params.length}`);
    }
    params.push(capped);
    // 同一毫秒里落两条时 at 会打平：id 兜底，保证「按时间序读」稳定可复现。
    const sql = `SELECT * FROM rbac_decisions${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY at DESC, id DESC LIMIT $${params.length}`;
    const r = await query(sql, params);
    return (r.rows ?? []).map((row) => ({
      at: row.at instanceof Date ? row.at.toISOString() : row.at,
      principalKind: row.principal_kind,
      principalId: row.principal_id,
      teamId: row.team_id,
      action: row.action,
      resource: row.resource,
      verdict: row.verdict,
      decision: row.decision === true,
      enforced: row.enforced === true,
      policyId: row.policy_id,
      mode: row.mode,
      reason: row.reason,
      channel: row.channel,
      requestId: row.request_id ?? null,
    }));
  }

  async function getSettings() {
    await ensureSchema();
    const r = await query("SELECT key, value, updated_by, updated_at FROM rbac_settings");
    const out = {};
    for (const row of r.rows ?? []) {
      out[row.key] = {
        value: row.value,
        updatedBy: row.updated_by ?? null,
        updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
      };
    }
    return out;
  }

  async function setSetting(key, value, { actor } = {}) {
    await ensureSchema();
    const r = await query(
      `INSERT INTO rbac_settings (key, value, updated_by, updated_at)
       VALUES ($1, $2::jsonb, $3, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()
       RETURNING key, value, updated_by, updated_at`,
      [key, JSON.stringify(value), actor ?? null],
    );
    const row = r.rows?.[0];
    return {
      key,
      value: row?.value ?? value,
      updatedBy: row?.updated_by ?? actor ?? null,
      updatedAt: row?.updated_at instanceof Date ? row.updated_at.toISOString() : row?.updated_at ?? null,
    };
  }

  /**
   * 全局默认档：DB 里有 rbac_settings.default_effect 用它，没有就用构造时的
   * fallback（生产传 deny：Agent/服务默认拒绝；人类账号在中间件里始终默认放行）。
   */
  function peekDefaultEffect() {
    return cachedDefaultEffect ?? fallbackDefaultEffect;
  }

  async function getDefaultEffect({ fresh = false } = {}) {
    if (!fresh && cachedDefaultEffect && Date.now() - cachedDefaultAt < DEFAULT_EFFECT_TTL_MS) {
      return cachedDefaultEffect;
    }
    try {
      await ensureSchema();
      const r = await query("SELECT value FROM rbac_settings WHERE key = 'default_effect'");
      const raw = r.rows?.[0]?.value;
      const effect = typeof raw === "string" ? raw : raw?.effect;
      const value = effect === "allow" || effect === "deny" ? effect : fallbackDefaultEffect;
      cachedDefaultEffect = value;
      cachedDefaultAt = Date.now();
      return value;
    } catch (err) {
      if (cachedDefaultEffect) return cachedDefaultEffect;
      throw err;
    }
  }

  async function listRoleTemplates({ includeRevoked = false } = {}) {
    await ensureSchema();
    const r = await query(
      includeRevoked
        ? "SELECT * FROM rbac_role_templates ORDER BY created_at ASC"
        : "SELECT * FROM rbac_role_templates WHERE revoked_at IS NULL ORDER BY created_at ASC",
    );
    return (r.rows ?? []).map(rowToRoleTemplate);
  }

  async function upsertRoleTemplate(input = {}, { actor } = {}) {
    await ensureSchema();
    const id = String(input.id ?? "").trim();
    const actions = Array.isArray(input.actions) ? [...new Set(input.actions.map((x) => String(x).trim()).filter(Boolean))] : [];
    const resources = Array.isArray(input.resources) ? [...new Set(input.resources.map((x) => String(x).trim()).filter(Boolean))] : [];
    const groups = Array.isArray(input.groups) ? [...new Set(input.groups.map((x) => String(x).trim()).filter(Boolean))] : [];
    if (!/^[a-z][a-z0-9_-]{1,40}$/.test(id)) {
      const e = new Error("role template id must match ^[a-z][a-z0-9_-]{1,40}$");
      e.code = "INVALID_ROLE_TEMPLATE";
      throw e;
    }
    if (actions.length === 0 || resources.length === 0) {
      const e = new Error("role template requires non-empty actions[] and resources[]");
      e.code = "INVALID_ROLE_TEMPLATE";
      throw e;
    }
    const badAction = actions.find((a) => a !== "*" && !["read", "create", "update", "delete", "call"].includes(a));
    if (badAction) {
      const e = new Error(`unsupported action: ${badAction}`);
      e.code = "INVALID_ROLE_TEMPLATE";
      throw e;
    }
    const r = await query(
      `INSERT INTO rbac_role_templates (id, name, description, actions, resources, groups, created_by, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,now())
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name, description = EXCLUDED.description,
         actions = EXCLUDED.actions, resources = EXCLUDED.resources, groups = EXCLUDED.groups,
         updated_at = now(), revoked_at = NULL
       RETURNING *`,
      [id, String(input.name ?? id), String(input.description ?? ""), actions, resources, groups, actor ?? null],
    );
    return rowToRoleTemplate(r.rows?.[0]);
  }

  async function revokeRoleTemplate(id, { actor } = {}) {
    await ensureSchema();
    const r = await query(
      "UPDATE rbac_role_templates SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING *",
      [String(id)],
    );
    void actor;
    return rowToRoleTemplate(r.rows?.[0]);
  }

  async function listRoleAssignments({ includeRevoked = false } = {}) {
    await ensureSchema();
    const r = await query(
      includeRevoked
        ? "SELECT * FROM rbac_role_assignments ORDER BY created_at DESC"
        : "SELECT * FROM rbac_role_assignments WHERE revoked_at IS NULL ORDER BY created_at DESC",
    );
    return (r.rows ?? []).map(rowToRoleAssignment);
  }

  async function assignRole(input = {}, { actor } = {}) {
    await ensureSchema();
    const principalKind = String(input.principalKind ?? input.principal_kind ?? "user").trim();
    const principalId = String(input.principalId ?? input.principal_id ?? "").trim();
    const roleId = String(input.roleId ?? input.role_id ?? "").trim();
    const scope = String(input.scope ?? "platform").trim() || "platform";
    if (!["user", "agent", "service", "role", "group"].includes(principalKind) || !principalId || !roleId) {
      const e = new Error("principalKind/principalId/roleId required");
      e.code = "INVALID_ROLE_ASSIGNMENT";
      throw e;
    }
    const r = await query(
      `INSERT INTO rbac_role_assignments (principal_kind, principal_id, role_id, scope, created_by)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [principalKind, principalId, roleId, scope, actor ?? null],
    );
    return rowToRoleAssignment(r.rows?.[0]);
  }

  async function revokeRoleAssignment(id) {
    await ensureSchema();
    const r = await query(
      "UPDATE rbac_role_assignments SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING *",
      [Number(id)],
    );
    return rowToRoleAssignment(r.rows?.[0]);
  }

  async function setDefaultEffect(effect, { actor } = {}) {
    if (effect !== "allow" && effect !== "deny") {
      const err = new Error("defaultEffect 只能是 allow 或 deny");
      err.code = "INVALID_SETTING";
      throw err;
    }
    const saved = await setSetting("default_effect", { effect }, { actor });
    cachedDefaultEffect = effect;
    cachedDefaultAt = Date.now();
    return saved;
  }

  return {
    ensureSchema,
    listPolicies,
    livePolicies,
    upsertPolicy,
    revokePolicy,
    recordDecision,
    listDecisions,
    getSettings,
    setSetting,
    getDefaultEffect,
    peekDefaultEffect,
    setDefaultEffect,
    fallbackDefaultEffect,
    listRoleTemplates,
    upsertRoleTemplate,
    revokeRoleTemplate,
    listRoleAssignments,
    assignRole,
    revokeRoleAssignment,
  };
}

/**
 * 主体推导。人 → user(email)；agent 走 A2A/内部调用头（x-facet-agent-id /
 * x-facet-team-id），这是 us-rbac-role-inheritance 里 team 继承的入口。
 */
export function principalFromRequest(req, resolveUser) {
  // 可信身份凭证优先：验签通过的主体覆盖裸 header；凭证存在但验签失败/过期则
  // fail-closed（标记 rbacIdentityError，由中间件/requireUser 回 401），绝不悄悄
  // 回退到未签名的 x-facet-agent-id。无凭证时的旧 header 仍按显式开关收口：
  // RBAC_IDENTITY_REQUIRE=1 时一律要求凭证（滚动上线期间默认 0 兼容旧客户端）。
  const headerSource =
    req.headers && typeof req.headers === "object"
      ? req.headers
      : {
          "x-rbac-identity": req.get?.("x-rbac-identity"),
          authorization: req.get?.("authorization"),
        };
  const identityConfig = identityConfigFromEnv();
  // 先不启用 require 验票：无凭证时还要看是不是人类登录会话（严格模式只约束
  // agent/service 身份头，不能把 owner 的浏览器会话一并 401 掉）。
  const verified = verifyIdentityHeaders(headerSource, { ...identityConfig, require: false });
  if (!verified.ok) {
    if (req && typeof req === "object") req.rbacIdentityError = { code: verified.code, error: verified.error };
    return null;
  }
  if (verified.principal) {
    const p = { ...verified.principal };
    if (p.kind === "user" && typeof resolveUser === "function") {
      const user = resolveUser(req);
      if (!user?.email || String(user.email).toLowerCase() !== String(p.id).toLowerCase()) {
        req.rbacIdentityError = { code: "RBAC_IDENTITY_MISMATCH", error: "身份凭证与登录会话不一致" };
        return null;
      }
    }
    return p;
  }
  const agentId = req.get?.("x-facet-agent-id");
  if (agentId) {
    if (identityConfig.require) {
      if (req && typeof req === "object") {
        req.rbacIdentityError = {
          code: "RBAC_IDENTITY_REQUIRED",
          error: "缺少 RBAC 身份凭证（x-rbac-identity 或 Authorization: Bearer rbac1.…）",
        };
      }
      return null;
    }
    return {
      kind: "agent",
      id: agentId,
      teamId: req.get("x-facet-team-id") || null,
      roleId: req.get("x-facet-role-id") || null,
      ownerId: req.get("x-facet-agent-owner") || null,
    };
  }
  const user = typeof resolveUser === "function" ? resolveUser(req) : null;
  if (user?.email) return { kind: "user", id: user.email };
  if (identityConfig.require && req && typeof req === "object") {
    req.rbacIdentityError = {
      code: "RBAC_IDENTITY_REQUIRED",
      error: "缺少 RBAC 身份凭证（x-rbac-identity 或 Authorization: Bearer rbac1.…）",
    };
  }
  return null;
}

/** 读面查询里的主体写法：`agent:legal-1` / `user:owner@local`，缺省回退到请求主体。 */
function principalFromQuery(req, resolveUser) {
  const raw = typeof req.query?.principal === "string" ? req.query.principal.trim() : "";
  if (raw) {
    const i = raw.indexOf(":");
    if (i > 0) {
      const kind = raw.slice(0, i);
      const id = raw.slice(i + 1);
      return {
        kind,
        id,
        teamId: req.query?.teamId || null,
        roleId: req.query?.roleId || null,
        ownerId: req.query?.ownerId || null,
      };
    }
    return { kind: "agent", id: raw, teamId: req.query?.teamId || null, roleId: req.query?.roleId || null };
  }
  return principalFromRequest(req, resolveUser);
}

/**
 * 决策检索里的主体过滤写法（us-rbac-live-revocation-audit A2「按主体过滤」）：
 *   · `agent:legal-1` / `user:owner@local` 带已知 kind 前缀 → 同时按 kind 消歧；
 *   · 裸 id（email / agent id）→ 只按 principal_id 匹配，不限 kind
 *     （界面过滤框收的是 email，不能把 user 行漏掉）。
 * 空值 → 不过滤（决策面读全部，受 limit 约束）。
 */
function decisionPrincipalFilter(raw) {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return { principalId: null, principalKind: null };
  const i = s.indexOf(":");
  if (i > 0) {
    const kind = s.slice(0, i);
    if (PRINCIPAL_KINDS.includes(kind)) {
      const id = s.slice(i + 1);
      return { principalKind: kind, principalId: id || null };
    }
  }
  return { principalKind: null, principalId: s };
}

/** 决策检索的时间窗（since/until）：接受任何 Date 可解析的时间串，统一成 ISO；非法 → 400。 */
function parseTimeBound(raw) {
  if (raw === undefined || raw === null || raw === "") return { value: null, error: null };
  const t = new Date(String(raw));
  if (Number.isNaN(t.getTime())) {
    return { value: null, error: `time filter is not a valid timestamp: ${String(raw).slice(0, 60)}` };
  }
  return { value: t.toISOString(), error: null };
}

/**
 * 运行时闸。canonical 用法：
 *   app.use(rbacMiddleware({ resolveUser, store, channel: "facet-api" }))
 * 必须在业务路由之前挂，且排除自身读写面。
 *
 * 失败口径：策略读不出来 → 按空策略集裁决（default 档），并把 DB 错误写进 reason；
 * 绝不把 DB 抖动翻译成「全部放行」或「全部拒绝」的静默决定。
 */
function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时 ${ms}ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function rbacMiddleware({
  resolveUser,
  store,
  channel = "facet-api",
  shouldCheck = (req) =>
    WRITE_METHODS.has(req.method) && !req.path.startsWith("/api/rbac") && !PUBLIC_WRITE_PATHS.has(req.path),
  // 匿名（完全没带身份坐标）时要交给"路由自己的登录门"回话的路径前缀。
  //
  // 背景（2027-01-02 实测）：严格身份模式下，一个**什么都没带**的 POST 会先被这里
  // 判成 RBAC_IDENTITY_INVALID（"invalid identity credential"），而路由自己的门本来
  // 会答 `ability_login_required` + `loginUrl`。客户拿到的话术因此变成"凭证非法"，
  // 而不是"请先登录"——两条门都说 401，但说的不是一件事。
  //
  // 只在前缀命中、且错误码正是 RBAC_IDENTITY_REQUIRED（= 压根没带凭证）时放行到路由；
  // 带了坏凭证（签名/过期/受众不对）仍旧 fail-closed 401，绝不放宽。
  anonymousFallThroughPaths = [],
  onError = null,
  // 策略读面是热路径：DB 抖动不能把每个写请求拖成 5s 等待。超时即熔断 30s，
  // 期间按空策略集走默认档（并如实写进 reason），恢复后自动再试。
  policyTimeoutMs = 800,
  degradeForMs = 30000,
} = {}) {
  if (!store) throw new TypeError("rbacMiddleware requires a store");
  let degradedUntil = 0;
  return async function rbacGate(req, res, next) {
    let proceed = true;
    try {
      if (!shouldCheck(req)) return next();
      const principal = principalFromRequest(req, resolveUser);
      // 身份凭证存在但非法/过期/缺失（严格模式）→ 401，不能当成匿名放过；
      // 没有携带任何身份坐标的匿名请求仍交给各路由自己的登录/令牌鉴权处理。
      if (req.rbacIdentityError) {
        // 完全没带凭证 + 命中"路由自己有登录门"的前缀 → 交给路由答 login_required。
        // 只认 RBAC_IDENTITY_REQUIRED：带坏凭证、过期、受众不对一律仍在这里 401。
        const bareAnonymous = req.rbacIdentityError.code === "RBAC_IDENTITY_REQUIRED";
        const pathOf = String(req.path || "");
        if (
          bareAnonymous &&
          anonymousFallThroughPaths.some((prefix) => prefix && pathOf.startsWith(prefix))
        ) {
          return next();
        }
        proceed = false;
        return res.status(401).json({ error: "invalid identity credential", code: "RBAC_IDENTITY_INVALID", reasonCode: req.rbacIdentityError.code, reason: req.rbacIdentityError.error });
      }
      // 没有可识别主体（匿名 / 服务间无会话调用）不在这里判死：各路由自己的
      // 登录/令牌鉴权负责 401，RBAC 只对认得出的主体裁决，避免把内部调用全误杀。
      if (!principal) return next();
      // 命中规范业务动作就记 `api:<service>/<action>`（策略可稳定书写），
      // 否则回退 raw path，漏配一条不会绕过闸。
      const wire = matchBusinessRoute(req.method, req.path);
      const action = wire?.rbacAction ?? METHOD_ACTION[req.method] ?? "call";
      const resource = wire?.resource ?? req.path;
      const context = {
        args: req.body && typeof req.body === "object" ? req.body : {},
        resource: {
          id: resource,
          path: req.path,
          method: req.method,
          ...(wire ? { service: wire.service, wireAction: wire.name } : {}),
        },
        principal,
        env: {},
        meta: {
          channel,
          requestId: req.get?.("x-request-id") || null,
        },
      };
      let policies = [];
      let degraded = null;
      if (Date.now() < degradedUntil) {
        degraded = "策略读面熔断中（上一轮超时，30s 内不再试）";
      } else {
        try {
          policies = await withTimeout(store.livePolicies(), policyTimeoutMs, "策略读面");
        } catch (e) {
          degradedUntil = Date.now() + degradeForMs;
          degraded = e.message;
          if (typeof onError === "function") onError(e);
        }
      }
      // 默认档：人类账号沿用既有登录/管理员鉴权（默认放行，显式 deny 策略仍可拦）；
      // Agent/服务走全局档位（生产默认 deny），未授权即拒。
      let defaultEffect = "allow";
      if (principal.kind !== "user") {
        if (Date.now() < degradedUntil) {
          // 熔断期内不再碰 DB：用上次已知默认档，从未读到过才退回构造 fallback。
          defaultEffect =
            typeof store.peekDefaultEffect === "function"
              ? store.peekDefaultEffect()
              : (store.fallbackDefaultEffect ?? "allow");
        } else {
          try {
            defaultEffect =
              typeof store.getDefaultEffect === "function"
                ? await withTimeout(store.getDefaultEffect(), policyTimeoutMs, "默认档读面")
                : (store.fallbackDefaultEffect ?? "allow");
          } catch (e) {
            defaultEffect =
              typeof store.peekDefaultEffect === "function"
                ? store.peekDefaultEffect()
                : (store.fallbackDefaultEffect ?? "allow");
            degraded = degraded ? `${degraded}；${e.message}` : e.message;
            if (typeof onError === "function") onError(e);
          }
        }
      }
      let result = evaluate({ principal, action, resource, policies, defaultEffect, context });
      if (degraded) result = { ...result, reason: `${result.reason}（策略读面降级：${degraded}）` };
      const record = decisionRecord(result, {
        channel,
        requestId: req.get?.("x-request-id") || null,
      });
      // 记录失败不能影响业务：审计是旁路。
      store.recordDecision(record).catch(() => {});
      if (!result.decision) {
        proceed = false;
        return res.status(403).json({
          error: "permission denied",
          code: "RBAC_DENIED",
          verdict: result.verdict,
          policyId: result.policyId,
          reason: result.reason,
          principal,
          action,
          resource,
          ...(wire ? { wire: { service: wire.service, action: wire.name } } : {}),
        });
      }
      res.set?.("x-rbac-verdict", result.verdict);
      if (wire) res.set?.("x-rbac-resource", wire.resource);
      return next();
    } catch (e) {
      if (typeof onError === "function") onError(e);
      if (proceed) return next();
      return res.status(403).json({ error: "permission check failed", code: "RBAC_ERROR" });
    }
  };
}

function rejectAnonymous(res) {
  return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
}

/** 给 /check 与 /authorize 组装统一裁决上下文；调用方可用 body.context 覆盖/补充。 */
function decisionContextFromBody(body, { principal = null, resource = null, channel = null } = {}) {
  const extra = body?.context && typeof body.context === "object" && !Array.isArray(body.context) ? body.context : {};
  const args =
    extra.args !== undefined
      ? extra.args
      : body?.args && typeof body.args === "object" && !Array.isArray(body.args)
        ? body.args
        : {};
  return {
    args,
    resource:
      extra.resource !== undefined
        ? extra.resource
        : { id: resource ?? body?.resource ?? null },
    principal: extra.principal ?? principal ?? body?.principal ?? null,
    env: extra.env && typeof extra.env === "object" ? extra.env : {},
    meta: { channel, ...(extra.meta && typeof extra.meta === "object" ? extra.meta : {}) },
  };
}

/** HTTP 面：策略与决策的读写。Anonymous 401（与 overview/role-prefs 同规）。 */
export function registerRbacRoutes(app, { resolveUser, store, actorOf = null, getSessionSnapshots = null, getInstalledPack = null } = {}) {
  if (!store) throw new TypeError("registerRbacRoutes requires a store");
  const actor = (req) => {
    if (typeof actorOf === "function") return actorOf(req);
    const p = principalFromRequest(req, resolveUser);
    return p ? `${p.kind}:${p.id}` : null;
  };
  const requireUser = (req, res) => {
    const user = typeof resolveUser === "function" ? resolveUser(req) : null;
    const principal = principalFromRequest(req, resolveUser);
    if (req.rbacIdentityError) {
      res.status(401).json({ error: "invalid identity credential", code: "RBAC_IDENTITY_INVALID", reasonCode: req.rbacIdentityError.code, reason: req.rbacIdentityError.error });
      return null;
    }
    if (!user?.email && !principal) {
      rejectAnonymous(res);
      return null;
    }
    // 调用方只把返回值当“是否放行”用；签名凭证主体可能没有人类 user，
    // 必须返回真值，否则路由会静默 return、请求永远无响应。
    return user ?? true;
  };
  const requireAdmin = (req, res) => {
    const user = requireUser(req, res);
    if (!user) return null;
    const isAdmin = typeof user === "object" && (user.isAdmin === true || user.is_admin === true || (Array.isArray(user.groups) && user.groups.includes("owners")));
    if (!isAdmin) {
      res.status(403).json({ ok: false, error: "admin_required", code: "RBAC_ADMIN_REQUIRED" });
      return null;
    }
    return user;
  };
  const identityPosture = () => {
    const cfg = issuerConfigFromEnv();
    return {
      configured: Boolean(cfg.configured),
      require: Boolean(cfg.require),
      expectedAudience: cfg.expectedAudience ?? null,
      entryIssuerConfigured: Boolean(cfg.issuerTokenConfigured),
    };
  };

  app.get("/api/rbac/policies", async (req, res) => {
    if (!requireUser(req, res)) return;
    try {
      const includeRevoked = req.query?.includeRevoked === "1";
      const policies = await store.listPolicies({ includeRevoked });
      res.json({ ok: true, policies, count: policies.length });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.post("/api/rbac/policies", async (req, res) => {
    if (!requireUser(req, res)) return;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const policy = { mode: "enforce", ...body };
    if (!policy.id) policy.id = randomUUID();
    try {
      // 岗位声明规范化 + 保存期对拍（us-rbac-role-inheritance A2）：
      // 岗位声明只能是团队授权的子集，超出条目逐条点名拒收，不静默截断。
      if (policy.principal?.kind === "role") {
        const parsed = parseRolePrincipalId(policy.principal.id);
        const bodyTeamId = typeof body.teamId === "string" && body.teamId.trim() ? body.teamId.trim() : null;
        if (!parsed.roleId) {
          return res.status(400).json({
            ok: false,
            code: "ROLE_PRINCIPAL_INVALID",
            error: "岗位声明 principal.id 必须形如 <teamId>:<roleId> 或 <roleId>（并配请求体 teamId）",
          });
        }
        if (parsed.teamId && bodyTeamId && parsed.teamId !== bodyTeamId) {
          return res.status(400).json({
            ok: false,
            code: "ROLE_TEAM_MISMATCH",
            error: `岗位声明 principal.id 的团队 ${parsed.teamId} 与请求体 teamId ${bodyTeamId} 不一致`,
          });
        }
        const teamId = parsed.teamId || bodyTeamId;
        // 无团队约束的岗位声明会被 principalMatches 跨团队匹配，等于绕开「岗位 ⊆ 团队」；
        // 保存面直接拒收，要求调用方给出所属团队（前缀或 body.teamId）。
        if (!teamId) {
          return res.status(400).json({
            ok: false,
            code: "ROLE_TEAM_REQUIRED",
            error: "岗位声明必须带团队前缀（<teamId>:<roleId>）或在请求体提供 teamId：无法对拍团队授权，拒收",
          });
        }
        if (!parsed.teamId) policy.principal = { ...policy.principal, id: `${teamId}:${parsed.roleId}` };
        const policies = await store.livePolicies();
        const check = validateRoleDeclaration({ policies, teamId, declaration: policy });
        if (!check.ok) {
          return res.status(400).json({
            ok: false,
            code: "ROLE_OUT_OF_TEAM_SCOPE",
            error: `岗位声明超出团队 ${teamId} 的授权范围：${check.violations.map((v) => `${v.action} ${v.resource}`).join("、")}`,
            violations: check.violations,
          });
        }
      }
      const saved = await store.upsertPolicy(policy, { actor: actor(req) });
      res.status(201).json({ ok: true, policy: saved });
    } catch (e) {
      if (e.code === "INVALID_POLICY") {
        return res.status(400).json({ ok: false, error: e.message, errors: e.errors });
      }
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.delete("/api/rbac/policies/:id", async (req, res) => {
    if (!requireUser(req, res)) return;
    try {
      const revoked = await store.revokePolicy(req.params.id, { actor: actor(req) });
      if (!revoked) return res.status(404).json({ ok: false, error: "policy not found or already revoked" });
      res.json({ ok: true, policy: revoked });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.get("/api/rbac/decisions", async (req, res) => {
    if (!requireUser(req, res)) return;
    try {
      const filter = decisionPrincipalFilter(req.query?.principal);
      const since = parseTimeBound(req.query?.since);
      const until = parseTimeBound(req.query?.until);
      const bad = since.error || until.error;
      if (bad) return res.status(400).json({ ok: false, error: bad });
      const decisions = await store.listDecisions({
        principalId: filter.principalId,
        principalKind: filter.principalKind,
        since: since.value,
        until: until.value,
        limit: req.query?.limit,
      });
      res.json({ ok: true, decisions, count: decisions.length });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // 预演：给前端「这条策略会怎么判」用，不落库、不改变任何状态。
  // 裁决/预演面允许「已验证主体」调用（业务 API、代理、Runner 用签名服务/Agent 凭证），
  // 但非人类会话的主体一律取自身凭证，忽略 body.principal，防止借服务身份伪造他人。
  const requireAuthority = (req, res) => {
    const user = typeof resolveUser === "function" ? resolveUser(req) : null;
    const principal = principalFromRequest(req, resolveUser);
    if (req.rbacIdentityError) {
      res.status(401).json({ error: "invalid identity credential", code: "RBAC_IDENTITY_INVALID", reasonCode: req.rbacIdentityError.code, reason: req.rbacIdentityError.error });
      return null;
    }
    if (!user?.email && !principal) {
      rejectAnonymous(res);
      return null;
    }
    // 只看「是否以人类会话身份调用」：本地登录关闭时 resolveUser 仍会返回 owner，
    // 但请求带了 service/agent 凭证时必须按凭证主体，不能把人类兜底身份当成可代填权。
    const isHuman = principal?.kind === "user" && Boolean(user?.email);
    return { user, principal, isHuman };
  };

  // 入口签发：可信入口（独立 bearer）或 owner 人类会话为 agent/service 签短票。
  // 不复用普通 RBAC 凭证自签，避免「agent 拿票再签票」的提权链。
  app.post("/api/rbac/identity/sign", async (req, res) => {
    const cfg = issuerConfigFromEnv();
    const issuerTokenOk = verifyIssuerToken(req.headers || {}, cfg.issuerToken);
    const user = typeof resolveUser === "function" ? resolveUser(req) : null;
    const principal = principalFromRequest(req, resolveUser);
    const identityErr = req.rbacIdentityError;
    // 持合法入口 bearer 的网关不必再带一张 rbac 票（否则会循环依赖）；但若它
    // 同时带了坏票，仍 fail-closed，不能被入口 bearer 掩盖。
    const hardIdentityError = identityErr && !(issuerTokenOk && identityErr.code === "RBAC_IDENTITY_REQUIRED");
    if (hardIdentityError) {
      return res.status(401).json({
        error: "invalid identity credential",
        code: "RBAC_IDENTITY_INVALID",
        reasonCode: identityErr.code,
        reason: identityErr.error,
      });
    }
    const isHuman = Boolean(user?.email) && principal?.kind === "user";
    if (!issuerTokenOk && !isHuman) {
      if (!principal && !user?.email) return rejectAnonymous(res);
      return res.status(403).json({ error: "entry issuer token required", code: "RBAC_ISSUER_REQUIRED" });
    }
    if (!cfg.configured) {
      return res.status(503).json({ ok: false, code: "RBAC_IDENTITY_NOT_CONFIGURED", error: "RBAC_IDENTITY_SECRET 未配置或长度不足 16" });
    }
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    try {
      const issuer = createEntryIssuer({
        secret: cfg.secret,
        issuerToken: cfg.issuerToken,
        expectedAudience: cfg.expectedAudience,
        maxTtlSec: cfg.maxTtlSec,
      });
      const minted = issuer.sign(body);
      const issuedBy = issuerTokenOk ? (isHuman ? "human+issuer-token" : "issuer-token") : "human";
      const record = {
        at: new Date().toISOString(),
        principalKind: minted.principal.kind,
        principalId: minted.principal.id,
        teamId: minted.principal.teamId ?? null,
        action: "call",
        resource: "identity:rbac",
        verdict: "allow",
        decision: true,
        enforced: true,
        policyId: null,
        mode: "enforce",
        reason: `entry-issuer:${issuedBy}:ttl=${minted.ttlSec}`,
        channel: "rbac-entry-issuer",
        requestId: req.get?.("x-request-id") || null,
      };
      if (typeof store.recordDecision === "function") {
        await Promise.resolve(store.recordDecision(record)).catch(() => {});
      }
      res.json({
        ok: true,
        token: minted.token,
        expiresAt: minted.expiresAt,
        ttlSec: minted.ttlSec,
        audience: minted.audience,
        principal: minted.principal,
        issuedBy,
      });
    } catch (e) {
      const status = Number.isInteger(e.status) ? e.status : 500;
      res.status(status).json({ ok: false, code: e.code || "ISSUE_FAILED", error: e.message });
    }
  });

  app.post("/api/rbac/check", async (req, res) => {
    const authority = requireAuthority(req, res);
    if (!authority) return;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    try {
      const policies = await store.livePolicies();
      const principal = authority.isHuman ? (body.principal ?? authority.principal) : authority.principal;
      const result = evaluate({
        principal,
        action: body.action,
        resource: body.resource,
        policies,
        context: decisionContextFromBody(body, { principal, resource: body.resource, channel: "rbac-check" }),
      });
      res.json({ ok: true, result, action: body.action, resource: body.resource, actions: ACTIONS });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // 单一裁决入口（跨系统用）：业务 API（ERP 账簿等）不再自己判权限，调这里拿裁决，
  // 同时把决策落进统一日志 —— 403 也能按 principal 查到（us-rbac-business-api A2）。
  // 这里默认 fail-closed（defaultEffect='deny'）：业务动作必须被明确授权。
  app.post("/api/rbac/authorize", async (req, res) => {
    const authority = requireAuthority(req, res);
    if (!authority) return;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    try {
      // 人类会话可代预览任意 principal；服务/Agent 凭证只能裁决自己的主体。
      const principal = authority.isHuman ? (body.principal ?? authority.principal) : authority.principal;
      const policies = await store.livePolicies();
      const result = evaluate({
        principal,
        action: body.action,
        resource: body.resource,
        policies,
        defaultEffect: body.defaultEffect === "allow" ? "allow" : "deny",
        context: decisionContextFromBody(body, {
          principal,
          resource: body.resource,
          channel: body.channel || "business-api",
        }),
      });
      const record = decisionRecord(result, {
        channel: body.channel || "business-api",
        requestId: req.get?.("x-request-id") || null,
      });
      await store.recordDecision(record).catch(() => {});
      res.json({
        ok: true,
        recorded: true,
        decision: result.decision === true,
        verdict: result.verdict,
        enforced: result.enforced === true,
        policyId: result.policyId ?? null,
        reason: result.reason,
        mode: result.mode ?? null,
        principal,
        action: result.action,
        resource: result.resource,
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // 双视图投影（us-rbac-api-projection）：同一策略，人类视图 vs Agent 视图。
  app.get("/api/rbac/views", async (req, res) => {
    if (!requireUser(req, res)) return;
    try {
      const principal = principalFromQuery(req, resolveUser);
      const policies = await store.livePolicies();
      const views = projectViews({ principal, policies });
      if (req.query?.view === "human") return res.json({ ok: true, principal, view: views.human });
      if (req.query?.view === "agent") return res.json({ ok: true, principal, view: views.agent });
      res.json({ ok: true, ...views });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // MCP 工具清单由 Agent 能力视图派生（入参 schema 来自资源动作定义，不由 server 自定）。
  app.get("/api/rbac/mcp-tools", async (req, res) => {
    if (!requireUser(req, res)) return;
    try {
      const principal = principalFromQuery(req, resolveUser);
      const policies = await store.livePolicies();
      const tools = mcpToolsForPrincipal({
        principal,
        policies,
        serverName: typeof req.query?.server === "string" && req.query.server ? req.query.server : "facet",
      });
      res.json({ ok: true, principal, server: req.query?.server || "facet", tools, count: tools.length });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // 岗位范围报告：声明是否全部落在团队授权内（越界条目点名）。
  app.get("/api/rbac/role-scope", async (req, res) => {
    if (!requireUser(req, res)) return;
    try {
      const policies = await store.livePolicies();
      const report = roleScopeReport({ policies, teamId: req.query?.teamId, roleId: req.query?.roleId });
      res.json({ ok: true, ...report });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // 目录访问裁决（读/写分开、默认拒绝）；acp-chat 的 fs 请求走同一个 evaluateDirAccess。
  // 每次裁决都按 decisionRecord() 同一 schema 落 rbac_decisions（channel=dir-check）——
  // 工具/目录/业务三面共用一份决策记录面（us-rbac-single-decision-point A1）。
  app.post("/api/rbac/dir-check", async (req, res) => {
    if (!requireUser(req, res)) return;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    try {
      const principal = body.principal ?? principalFromRequest(req, resolveUser);
      const policies = await store.livePolicies();
      const out = evaluateDirAccess({ principal, action: body.action, path: body.path, policies });
      if (typeof store.recordDecision === "function") {
        const base = out.decision && typeof out.decision === "object" ? out.decision : {};
        const record = decisionRecord(
          {
            ...base,
            principal: principal ?? base.principal ?? null,
            action: out.action ?? base.action ?? null,
            resource: out.resource ?? base.resource ?? null,
            verdict: out.verdict ?? base.verdict ?? "default-deny",
            decision: out.allowed === true,
            enforced: base.enforced === true,
            policyId: out.policyId ?? base.policyId ?? null,
            reason: out.reason ?? base.reason ?? null,
          },
          { channel: "dir-check", requestId: req.get?.("x-request-id") || null },
        );
        await Promise.resolve(store.recordDecision(record)).catch(() => {});
      }
      res.json({ ok: true, ...out });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // 生效工具面：pack ∩ persona ∩ 策略（团队/岗位）取交集，附带一次可选调用裁决。
  // 带 packId（可配 agentId）时，manifest 侧的两层由「已安装 pack 的 manifest」推导
  // （declaredToolFaceInputs）—— 安装到 workspace 之后直接读这个岗位的生效面，不必
  // 调用方手拼数组；pack 未安装 / 岗位不在包里 → 404，不静默当成「未声明」放宽。
  app.post("/api/rbac/toolface", async (req, res) => {
    if (!requireUser(req, res)) return;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    try {
      const principal = body.principal ?? principalFromRequest(req, resolveUser);
      const policies = await store.livePolicies();
      let packAllowTools = body.packAllowTools;
      let personaTools = body.personaTools;
      let installed = null;
      if (typeof body.packId === "string" && body.packId) {
        if (typeof getInstalledPack !== "function") {
          return res.status(503).json({ ok: false, code: "PACK_STORE_UNAVAILABLE", error: "当前部署未注入已安装 pack 读面" });
        }
        const pack = getInstalledPack(body.packId);
        if (!pack?.manifest) {
          return res.status(404).json({ ok: false, code: "PACK_NOT_INSTALLED", error: `pack 未安装：${body.packId}` });
        }
        let agent = null;
        if (typeof body.agentId === "string" && body.agentId) {
          agent = (Array.isArray(pack.manifest.agents) ? pack.manifest.agents : []).find((a) => a?.id === body.agentId) ?? null;
          if (!agent) {
            return res.status(404).json({ ok: false, code: "AGENT_NOT_FOUND", error: `pack ${body.packId} 里没有岗位 ${body.agentId}` });
          }
        }
        const derived = declaredToolFaceInputs(pack.manifest, agent);
        packAllowTools = derived.packAllowTools;
        personaTools = derived.personaTools;
        installed = { packId: pack.packId ?? body.packId, version: pack.version ?? null, agentId: agent?.id ?? null };
      }
      const face = effectiveToolFace({
        packAllowTools,
        personaTools,
        policies,
        principal,
        extraLayers: body.extraLayers,
      });
      const out = { ok: true, principal, face, ...(installed ? { installed } : {}) };
      if (typeof body.tool === "string" && body.tool) {
        const compiled = evaluateToolCall({
          principal,
          tool: body.tool,
          policies,
          pack: { allowTools: packAllowTools, requiredGroups: body.requiredGroups },
          accountGroups: body.accountGroups,
          persona: { tools: personaTools },
          extraLayers: body.extraLayers,
        });
        const d = compiled.decision && typeof compiled.decision === "object" ? compiled.decision : null;
        const verdict = compiled.verdict ?? d?.verdict ?? (compiled.allowed === true ? "allow" : "default-deny");
        // 一次工具调用裁决同样落统一决策记录面（channel=toolface），与目录/业务
        // 同一 decisionRecord schema（us-rbac-single-decision-point A1）。
        if (typeof store.recordDecision === "function") {
          const record = decisionRecord(
            d ?? {
              principal: principal ?? null,
              action: "call",
              resource: `tool:${body.tool}`,
              verdict,
              decision: compiled.allowed === true,
              enforced: compiled.allowed !== true,
              policyId: null,
              mode: null,
              reason: compiled.reason ?? null,
            },
            { channel: "toolface", requestId: req.get?.("x-request-id") || null },
          );
          await Promise.resolve(store.recordDecision(record)).catch(() => {});
        }
        out.call = {
          allowed: compiled.allowed,
          stage: compiled.stage ?? null,
          verdict,
          policyId: d?.policyId ?? null,
          reason: compiled.reason ?? null,
          inFace: face.tools === null ? true : face.tools.some((p) => patternMatchesTool(p, body.tool)),
        };
      }
      res.json(out);
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // 全局档位（agent-rbac 收编）：默认档可查可改，读面不再写死「放行」。
  // ── 角色模板 / 角色绑定（dashboard/workbench 的授权门使用）──────────────
  app.get("/api/rbac/role-templates", async (req, res) => {
    if (!requireUser(req, res)) return;
    try {
      const templates = await store.listRoleTemplates({ includeRevoked: req.query?.includeRevoked === "1" });
      res.json({ ok: true, templates, count: templates.length });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.post("/api/rbac/role-templates", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const template = await store.upsertRoleTemplate(req.body ?? {}, { actor: actor(req) });
      res.json({ ok: true, template });
    } catch (e) {
      res.status(e.code === "INVALID_ROLE_TEMPLATE" ? 400 : 500).json({ ok: false, error: e.message });
    }
  });

  app.delete("/api/rbac/role-templates/:id", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const revoked = await store.revokeRoleTemplate(req.params.id, { actor: actor(req) });
      if (!revoked) return res.status(404).json({ ok: false, error: "role template not found or already revoked" });
      res.json({ ok: true, template: revoked });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.get("/api/rbac/role-assignments", async (req, res) => {
    if (!requireUser(req, res)) return;
    try {
      const assignments = await store.listRoleAssignments({ includeRevoked: req.query?.includeRevoked === "1" });
      res.json({ ok: true, assignments, count: assignments.length });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.post("/api/rbac/role-assignments", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const assignment = await store.assignRole(req.body ?? {}, { actor: actor(req) });
      res.json({ ok: true, assignment });
    } catch (e) {
      res.status(e.code === "INVALID_ROLE_ASSIGNMENT" ? 400 : 500).json({ ok: false, error: e.message });
    }
  });

  app.delete("/api/rbac/role-assignments/:id", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const revoked = await store.revokeRoleAssignment(req.params.id);
      if (!revoked) return res.status(404).json({ ok: false, error: "role assignment not found or already revoked" });
      res.json({ ok: true, assignment: revoked });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.get("/api/rbac/settings", async (req, res) => {
    if (!requireUser(req, res)) return;
    try {
      const defaultEffect =
        typeof store.getDefaultEffect === "function"
          ? await store.getDefaultEffect()
          : (store.fallbackDefaultEffect ?? "allow");
      const raw = typeof store.getSettings === "function" ? await store.getSettings() : {};
      res.json({
        ok: true,
        defaultEffect,
        effectiveFor: { agent: defaultEffect, service: defaultEffect, user: "allow" },
        policiesDefaultMode: "enforce",
        fallbackDefaultEffect: store.fallbackDefaultEffect ?? "allow",
        identity: identityPosture(),
        updated: raw.default_effect ?? null,
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.post("/api/rbac/settings", async (req, res) => {
    if (!requireUser(req, res)) return;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    try {
      const saved = await store.setDefaultEffect(body.defaultEffect, { actor: actor(req) });
      const defaultEffect = await store.getDefaultEffect();
      res.json({ ok: true, defaultEffect, saved: saved?.value ?? null });
    } catch (e) {
      if (e.code === "INVALID_SETTING") return res.status(400).json({ ok: false, code: e.code, error: e.message });
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // 权限面硬报警读面：聚合所有 ACP 会话的 permissionSurfaceStatus，
  // 「跑过回合却从没收到 session/request_permission」的会话在这里报红。
  app.get("/api/rbac/surface", async (req, res) => {
    if (!requireUser(req, res)) return;
    try {
      const sessions = typeof getSessionSnapshots === "function" ? getSessionSnapshots() : [];
      const summary = aggregateSurface(sessions);
      res.json({
        ok: true,
        ...summary,
        sessions: sessions.map((s) => ({ id: s.id, harness: s.harness, rbac: s.rbac ?? null })),
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.get("/api/rbac/catalog", (req, res) => {
    if (!requireUser(req, res)) return;
    res.json({ ok: true, catalog: RESOURCE_CATALOG, businessRoutes: businessRouteCatalog() });
  });
}
