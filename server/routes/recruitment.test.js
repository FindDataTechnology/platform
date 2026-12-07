// server/routes/recruitment — §6.6 PATCH verify 路由红绿（store 未接线 / 接线写 verification_note / outcome 不变）
// Run: node --test server/routes/recruitment.test.js

import assert from "node:assert/strict";
import { test } from "node:test";

const { registerRecruitmentRoutes } = await import("./recruitment.js");

function harness(ctx) {
  const routes = [];
  const app = {
    patch: (p, h) => {
      const regex = new RegExp("^" + p.replace(/:[^/]+/g, "([^/]+)") + "$");
      const paramNames = (p.match(/:[^/]+/g) ?? []).map((s) => s.slice(1));
      routes.push({ regex, handler: h, paramNames });
    },
  };
  registerRecruitmentRoutes({ app, ...ctx });
  const call = (path, body = {}) => {
    let statusCode = 200;
    let body2;
    const res = { status(c) { statusCode = c; return this; }, json(b) { body2 = b; return this; } };
    const m = routes.find((r) => r.regex.test(path));
    if (!m) return { statusCode: 404, body: { error: "route not found" } };
    const params = {};
    const matches = path.match(m.regex);
    m.paramNames.forEach((name, i) => { params[name] = matches?.[i + 1] ?? ""; });
    m.handler({ params, body }, res);
    return { statusCode, body: body2 };
  };
  return { routes, call };
}

test("store 未接线 → 501（§2.1 migration 前 fail-closed）", () => {
  const { call } = harness({ recruitmentStore: null });
  const r = call("/api/recruitment/application-intents/abc/verify", { verification_note: "已核对：已投递" });
  assert.equal(r.statusCode, 501);
  assert.match(r.body.error, /not wired/);
});

test("缺 verification_note → 400", () => {
  const { call } = harness({ recruitmentStore: { recordVerification: () => ({ ok: true }) } });
  const r = call("/api/recruitment/application-intents/abc/verify", {});
  assert.equal(r.statusCode, 400);
});

test("store 接线 → 200 写 verification_note，outcome 不变", () => {
  const calls = [];
  const { call } = harness({
    recruitmentStore: {
      recordVerification: (id, note) => {
        calls.push({ id, note });
        return { ok: true, status: 200, outcome: "unknown" };
      },
    },
  });
  const r = call("/api/recruitment/application-intents/i-1/verify", { verification_note: "已核对：已投递" });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.intentId, "i-1");
  assert.equal(r.body.verificationNote, "已核对：已投递");
  assert.equal(r.body.outcome, "unknown");
  assert.deepEqual(calls, [{ id: "i-1", note: "已核对：已投递" }]);
});

test("store 失败 → 透传 status/error", () => {
  const { call } = harness({
    recruitmentStore: { recordVerification: () => ({ ok: false, status: 404, error: "intent_not_found" }) },
  });
  const r = call("/api/recruitment/application-intents/i-9/verify", { verification_note: "已核对：未投递" });
  assert.equal(r.statusCode, 404);
  assert.equal(r.body.error, "intent_not_found");
});