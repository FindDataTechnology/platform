// ── Agent RBAC 读写面 + 运行时闸（agent-rbac 地基）────────────────────────────
//
// 三件事，一件比一件靠上：
//   1. 策略存储：`rbac_policies`（一条策略 = 主体 × 资源 × 动作集合 → allow/deny，
//      带 mode=shadow|enforce 与 revoked_at 软撤销）。
//   2. 决策记录：`rbac_decisions`（每次裁决一行，schema 由 lib/rbac-decision.js
//      decisionRecord() 统一给，读面/前端/落库不再各写一套字段名）。
//   3. 运行时闸：`rbacMiddleware()` 把 /api 写方法接到裁决点上。
//
// 默认档故意是 allow：现存链路一句话没配也照旧跑，每条裁决都记 default-allow，
// 于是「谁在裸奔」是可读的；要收紧就把策略写成 mode=enforce 逐条收编。
// 这就是蓝图 evolution「平移后逐项收编」的运行时形态——不做一次性 fail-closed
// 切换，那会把没配策略的服务全打死。
//
// 撤销即时生效：策略每次请求现查（不做进程内缓存），us-rbac-live-revocation-audit
// A1 的「下一请求即被拒」由此成立。查询失败时按「空策略集」处理并记一条原因，
// 不让 DB 抖动变成放行或不放行的静默决定。

import { randomUUID } from "node:crypto";
import {
  ACTIONS,
  decisionRecord,
  evaluate,
  validatePolicy,
} from "../lib/rbac-decision.js";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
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
     mode text NOT NULL DEFAULT 'shadow',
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
    mode: row.mode ?? "shadow",
    note: row.note ?? null,
    createdBy: row.created_by ?? null,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    revokedAt: row.revoked_at
      ? (row.revoked_at instanceof Date ? row.revoked_at.toISOString() : row.revoked_at)
      : null,
    revokedBy: row.revoked_by ?? null,
  };
}

/**
 * 策略/决策的存取层。`query` 注入以便单测用内存假实现（与仓库其他 lib 同一条
 * 纪律：不 import 全局池，测试不该碰真库）。
 */
export function createRbacStore({ query } = {}) {
  if (typeof query !== "function") throw new TypeError("createRbacStore requires query(sql, params)");
  let schemaReady = null;

  async function ensureSchema() {
    if (!schemaReady) {
      schemaReady = (async () => {
        for (const sql of SCHEMA_SQL) await query(sql);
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
         (id, principal_kind, principal_id, resource, actions, effect, mode, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (id) DO UPDATE SET
         principal_kind = EXCLUDED.principal_kind,
         principal_id   = EXCLUDED.principal_id,
         resource       = EXCLUDED.resource,
         actions        = EXCLUDED.actions,
         effect         = EXCLUDED.effect,
         mode           = EXCLUDED.mode,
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
        policy.mode ?? "shadow",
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
    await query(
      `INSERT INTO rbac_decisions
         (principal_kind, principal_id, team_id, action, resource, verdict,
          decision, enforced, policy_id, mode, reason, channel, request_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        record.principalKind, record.principalId, record.teamId,
        record.action, record.resource, record.verdict,
        record.decision, record.enforced, record.policyId, record.mode,
        record.reason, record.channel, record.requestId,
      ],
    );
  }

  async function listDecisions({ principalId = null, limit = 100 } = {}) {
    await ensureSchema();
    const capped = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const r = principalId
      ? await query(
          `SELECT * FROM rbac_decisions WHERE principal_id = $1 ORDER BY at DESC LIMIT $2`,
          [principalId, capped],
        )
      : await query("SELECT * FROM rbac_decisions ORDER BY at DESC LIMIT $1", [capped]);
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
    }));
  }

  return { ensureSchema, listPolicies, livePolicies, upsertPolicy, revokePolicy, recordDecision, listDecisions };
}

/**
 * 主体推导。人 → user(email)；agent 走 A2A/内部调用头（x-facet-agent-id /
 * x-facet-team-id），这是 us-rbac-role-inheritance 里 team 继承的入口。
 */
export function principalFromRequest(req, resolveUser) {
  const agentId = req.get?.("x-facet-agent-id");
  if (agentId) {
    return {
      kind: "agent",
      id: agentId,
      teamId: req.get("x-facet-team-id") || null,
      ownerId: req.get("x-facet-agent-owner") || null,
    };
  }
  const user = typeof resolveUser === "function" ? resolveUser(req) : null;
  if (user?.email) return { kind: "user", id: user.email };
  return null;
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
  shouldCheck = (req) => WRITE_METHODS.has(req.method) && !req.path.startsWith("/api/rbac"),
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
      const action = METHOD_ACTION[req.method] ?? "call";
      const resource = req.path;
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
      let result = evaluate({ principal, action, resource, policies });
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
        });
      }
      res.set?.("x-rbac-verdict", result.verdict);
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

/** HTTP 面：策略与决策的读写。Anonymous 401（与 overview/role-prefs 同规）。 */
export function registerRbacRoutes(app, { resolveUser, store, actorOf = null } = {}) {
  if (!store) throw new TypeError("registerRbacRoutes requires a store");
  const actor = (req) => {
    if (typeof actorOf === "function") return actorOf(req);
    const p = principalFromRequest(req, resolveUser);
    return p ? `${p.kind}:${p.id}` : null;
  };
  const requireUser = (req, res) => {
    const user = typeof resolveUser === "function" ? resolveUser(req) : null;
    const agent = req.get?.("x-facet-agent-id");
    if (!user?.email && !agent) {
      rejectAnonymous(res);
      return null;
    }
    return user;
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
    const policy = { mode: "shadow", ...body };
    if (!policy.id) policy.id = randomUUID();
    try {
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
      const decisions = await store.listDecisions({
        principalId: req.query?.principal || null,
        limit: req.query?.limit,
      });
      res.json({ ok: true, decisions, count: decisions.length });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // 预演：给前端「这条策略会怎么判」用，不落库、不改变任何状态。
  app.post("/api/rbac/check", async (req, res) => {
    if (!requireUser(req, res)) return;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    try {
      const policies = await store.livePolicies();
      const result = evaluate({
        principal: body.principal ?? principalFromRequest(req, resolveUser),
        action: body.action,
        resource: body.resource,
        policies,
      });
      res.json({ ok: true, result, action: body.action, resource: body.resource, actions: ACTIONS });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });
}
