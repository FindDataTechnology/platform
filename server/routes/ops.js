// ── /api/ops/*：机器运维能力的 HTTP 面（openspec: establish-tide-ops-capability）
//
// 两条通道刻意分开：
//   · 机器通道（join / enroll / report / rotate）凭 join token 或短期凭据 + 请求证明，
//     不需要人也拿不到人的权限
//   · 人/agent 通道（revoke / 只读 ops）走平台授权（`authorize({action})`），
//     未接线时 fail-closed（503），不假装有权限
//
// 运维读数不在这里渲染：GET /api/ops/* 是给 ability op 与 agent 消费的结构化 JSON，
// 平台上不存在面向运维的公网页面（见 design D1）。

import { reportBodyHash, bodyHashOf } from "../../lib/node-identity.js";

const READ_ACTIONS = {
  nodes: "ops.view",
  nodeEvents: "ops.view",
  identities: "ops.view",
  verdict: "ops.view",
  actions: "ops.view",
  actionRequests: "ops.view",
};

function sendError(res, status, code, reason, extra = {}) {
  return res.status(status).json({ ok: false, code, reason, ...extra });
}

export function registerOpsRoutes(app, { service, authorize = null, now = () => new Date().toISOString() } = {}) {
  const gate = async (req, action) => {
    if (!service) return { ok: false, status: 503, code: "OPS_NOT_WIRED", reason: "运维能力未接线（service 为空）" };
    if (typeof authorize !== "function") return { ok: false, status: 503, code: "AUTH_NOT_WIRED", reason: "授权未接线，拒绝放行" };
    const allowed = await authorize({ req, action });
    if (!allowed) return { ok: false, status: 403, code: "FORBIDDEN", reason: `缺少 ${action}` };
    return { ok: true };
  };

  // 运维岗签发 join token（op: ops.join）
  app.post("/api/ops/join", async (req, res) => {
    const g = await gate(req, "ops.join");
    if (!g.ok) return sendError(res, g.status, g.code, g.reason);
    try {
      const out = await service.issueJoin({
        nodeId: req.body?.nodeId,
        scopes: req.body?.scopes ?? ["report", "diagnose"],
        platform: req.body?.platform ?? null,
        ttlMs: req.body?.ttlMs,
      });
      // 明文 token 只在这里出现一次；库里只有 hash
      return res.status(201).json({ ok: true, nodeId: out.nodeId, token: out.token, scopes: out.scopes, expiresAt: out.expiresAt });
    } catch (error) {
      return sendError(res, 400, "JOIN_ISSUE_FAILED", String(error?.message ?? error));
    }
  });

  // 机器首次注册（一次性 token 换 24h 凭据）
  app.post("/api/ops/enroll", async (req, res) => {
    if (!service) return sendError(res, 503, "OPS_NOT_WIRED", "运维能力未接线");
    try {
      const out = await service.enroll({
        joinToken: req.body?.joinToken,
        holderSpki: req.body?.holderSpki,
        platform: req.body?.platform ?? null,
      });
      if (!out.ok) return sendError(res, out.http ?? 401, out.code, out.reason);
      return res.status(201).json({ ok: true, nodeId: out.nodeId, credential: out.credential, claims: out.claims, expiresAt: out.expiresAt });
    } catch (error) {
      return sendError(res, 400, "ENROLL_FAILED", String(error?.message ?? error));
    }
  });

  // 事件/心跳上报（report scope + 请求证明）
  app.post("/api/ops/report", async (req, res) => {
    if (!service) return sendError(res, 503, "OPS_NOT_WIRED", "运维能力未接线");
    const body = req.body ?? {};
    const computed = reportBodyHash({ nodeId: body.nodeId, events: body.events });
    if (body.bodyHash && body.bodyHash !== computed) {
      return sendError(res, 400, "BODY_HASH_MISMATCH", "bodyHash 与请求体不一致（传输被改写或序列化不稳定）");
    }
    try {
      const out = await service.report({
        nodeId: body.nodeId,
        credential: body.credential,
        proof: body.proof,
        method: "POST",
        path: "/api/ops/report",
        bodyHash: computed,
        events: body.events ?? [],
      });
      if (!out.ok) return sendError(res, out.http ?? 401, out.code, out.reason);
      // pendingActions 必须原样带回去：上报的响应就是机器的取活口，漏了它动作永远停在 running。
      return res.json({
        ok: true,
        accepted: out.accepted,
        lastAt: out.lastAt,
        credentialExpiresAt: out.credentialExpiresAt,
        pendingActions: out.pendingActions ?? [],
      });
    } catch (error) {
      return sendError(res, 400, "REPORT_FAILED", String(error?.message ?? error));
    }
  });

  // 轮换（凭据 + 新公钥，凭当前凭据自证）
  app.post("/api/ops/rotate", async (req, res) => {
    if (!service) return sendError(res, 503, "OPS_NOT_WIRED", "运维能力未接线");
    const body = req.body ?? {};
    const computed = bodyHashOf({ nodeId: body.nodeId, newHolderSpki: body.newHolderSpki ?? null });
    try {
      const out = await service.rotate({
        nodeId: body.nodeId,
        credential: body.credential,
        proof: body.proof,
        method: "POST",
        path: "/api/ops/rotate",
        bodyHash: computed,
        newHolderSpki: body.newHolderSpki ?? null,
      });
      if (!out.ok) return sendError(res, out.http ?? 401, out.code, out.reason);
      return res.json({ ok: true, nodeId: out.nodeId, credential: out.credential, expiresAt: out.expiresAt });
    } catch (error) {
      return sendError(res, 400, "ROTATE_FAILED", String(error?.message ?? error));
    }
  });

  // 撤销（op: ops.act —— 危险动作，必须带授权）
  app.post("/api/ops/revoke", async (req, res) => {
    const g = await gate(req, "ops.act");
    if (!g.ok) return sendError(res, g.status, g.code, g.reason);
    try {
      const out = await service.revoke({ nodeId: req.body?.nodeId, reason: req.body?.reason ?? null });
      if (!out.ok) return sendError(res, out.http ?? 404, out.code, out.reason);
      return res.json(out);
    } catch (error) {
      return sendError(res, 400, "REVOKE_FAILED", String(error?.message ?? error));
    }
  });

  // 下发受控动作（op: ops.act —— 人/运维岗；机器不能自己给自己派活）
  app.post("/api/ops/act", async (req, res) => {
    const g = await gate(req, "ops.act");
    if (!g.ok) return sendError(res, g.status, g.code, g.reason);
    try {
      const out = await service.requestAction({
        nodeId: req.body?.nodeId,
        action: req.body?.action,
        args: req.body?.args ?? {},
        actionId: req.body?.actionId ?? null,
        requestedBy: req.body?.requestedBy ?? null,
      });
      if (!out.ok) return sendError(res, out.http ?? 400, out.code, out.reason);
      return res.status(202).json(out);
    } catch (error) {
      return sendError(res, 400, "ACTION_REQUEST_FAILED", String(error?.message ?? error));
    }
  });

  // 机器回执（凭据自证，不需要人的权限；bodyHash 覆盖 nodeId/actionId/state/result）
  app.post("/api/ops/act-result", async (req, res) => {
    if (!service) return sendError(res, 503, "OPS_NOT_WIRED", "运维能力未接线");
    const body = req.body ?? {};
    const computed = bodyHashOf({
      nodeId: body.nodeId,
      actionId: body.actionId,
      state: body.state,
      result: body.result ?? null,
    });
    if (body.bodyHash && body.bodyHash !== computed) {
      return sendError(res, 400, "BODY_HASH_MISMATCH", "bodyHash 与请求体不一致（传输被改写或序列化不稳定）");
    }
    try {
      const out = await service.recordActionResult({
        nodeId: body.nodeId,
        actionId: body.actionId,
        state: body.state,
        result: body.result ?? null,
        receiptHash: body.receiptHash ?? null,
        credential: body.credential,
        proof: body.proof,
        bodyHash: computed,
      });
      if (!out.ok) return sendError(res, out.http ?? 401, out.code, out.reason);
      return res.json(out);
    } catch (error) {
      return sendError(res, 400, "ACTION_RESULT_FAILED", String(error?.message ?? error));
    }
  });

  // 只读面（ops.view）：给 ability op / agent / 会话用，不给人做网页
  for (const [route, fn] of [
    ["/api/ops/nodes", (s) => s.opsNodes({})],
    ["/api/ops/actions", (s) => s.opsActions({})],
    ["/api/ops/actionRequests", (s, req) => s.actionRows({ nodeId: req.query?.nodeId ?? null, limit: req.query?.limit ?? 20 }).then((data) => ({ ok: true, data }))],
    ["/api/ops/nodeEvents", (s, req) => s.opsNodeEvents({ nodeId: req.query?.nodeId, since: req.query?.since ?? null, until: req.query?.until ?? null, kinds: req.query?.kinds ? String(req.query.kinds).split(",") : null, limit: req.query?.limit ?? 200 }, {})],
    ["/api/ops/identities", (s) => s.opsIdentities({})],
    ["/api/ops/verdict", (s) => s.opsVerdict({})],
  ]) {
    app.get(route, async (req, res) => {
      const g = await gate(req, READ_ACTIONS[route.split("/").pop()]);
      if (!g.ok) return sendError(res, g.status, g.code, g.reason);
      try {
        const sampledAt = now();
        const out = await fn(service, req);
        const status = out.ok === false ? 502 : 200;
        return res.status(status).json({ ...out, sampledAt: out.sampledAt ?? sampledAt });
      } catch (error) {
        return sendError(res, 502, "READ_FAILED", String(error?.message ?? error));
      }
    });
  }
}

export { READ_ACTIONS };
