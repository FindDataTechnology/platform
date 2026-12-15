// ── dispatch-policy 读写面（tide-card-harness-routing 1.3）───────────────────
//
// 规则表写面 + 读面：GET /api/tide/dispatch-policy 看当前规则，PUT 整表写入。
// 校验与路由引擎同一判据（validatePolicy）：未知 harness、跨家族 model、when 键拼错
// 具名拒收，文件字节不变。匿名 401（与 overview 同规）。
//
// POSTURE: 纯 IO 面（读文件/写文件），写面只在 local 模式开放（与 role-prefs 同规）。

import { readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validatePolicy, POLICY_SCHEMA } from "../lib/dispatch-policy.js";

export const DISPATCH_POLICY_ROUTE = "/api/tide/dispatch-policy";

export function dispatchPolicyFilePath({ env = process.env } = {}) {
  if (env.TIDE_DISPATCH_POLICY) return env.TIDE_DISPATCH_POLICY;
  const root = env.FACET_HOME || homedir();
  return path.join(root, ".facet", "dispatch-policy.json");
}

function readPolicyDoc(file) {
  try {
    const doc = JSON.parse(readFileSync(file, "utf8"));
    return doc && typeof doc === "object" && !Array.isArray(doc) ? doc : null;
  } catch {
    return null;
  }
}

function writePolicyDoc(file, doc) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
  try { chmodSync(file, 0o600); } catch { /* best-effort */ }
}

export function registerDispatchPolicyRoutes(app, { resolveUser, policyFile = null, posture = null } = {}) {
  if (typeof resolveUser !== "function") throw new TypeError("registerDispatchPolicyRoutes requires resolveUser(req)");
  const file = policyFile ?? dispatchPolicyFilePath();

  const corsRead = (res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, PUT, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "content-type, authorization, x-facet-token, x-facet-user");
    res.setHeader("Access-Control-Allow-Credentials", "false");
  };

  app.options(DISPATCH_POLICY_ROUTE, (_req, res) => { corsRead(res); res.sendStatus(204); });

  app.get(DISPATCH_POLICY_ROUTE, (req, res) => {
    corsRead(res);
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    const doc = readPolicyDoc(file);
    try {
      const { rules } = validatePolicy(doc);
      res.setHeader("Cache-Control", "no-store");
      res.json({ ok: true, file, rules });
    } catch (e) {
      res.status(422).json({ ok: false, code: e.code, error: e.message });
    }
  });

  app.put(DISPATCH_POLICY_ROUTE, (req, res) => {
    if (!req.body || typeof req.body !== "object") {
      res.status(400).json({ ok: false, code: "body_required", error: "PUT 需要 JSON body：{rules: [...]}" });
      return;
    }
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    // localMode check 同 role-prefs 写面——托管看板只读
    const localMode = posture?.localMode ?? false;
    if (!localMode) {
      res.status(403).json({ ok: false, code: "write_face_hosted", error: "规则表写面只在 local 模式开放（本机回环、无登录配置）——托管看板只读" });
      return;
    }
    const rules = req.body?.rules;
    if (!Array.isArray(rules)) {
      res.status(400).json({ ok: false, code: "rules_required", error: "PUT 需要 body.rules（数组）" });
      return;
    }
    try {
      const valid = validatePolicy({ schema: POLICY_SCHEMA, rules });
      writePolicyDoc(file, { schema: valid.schema, rules: valid.rules });
      res.status(200).json({ ok: true, file, rules: valid.rules });
    } catch (e) {
      // 非法规则具名拒收，文件字节不变
      res.status(400).json({ ok: false, code: e.code, error: e.message });
    }
  });

  return { mounted: true, routes: [DISPATCH_POLICY_ROUTE] };
}