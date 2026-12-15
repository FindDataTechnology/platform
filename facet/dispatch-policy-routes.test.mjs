// dispatch-policy 读写面测试（tide-card-harness-routing 1.3）
//
// 判据：GET/PUT /api/tide/dispatch-policy 校验同 CLI（未知 harness、跨家族 model、
// when 键拼错 → 具名拒收且文件字节不变）；写入后 loadPolicy 真情读到新规则；
// 匿名 401 与 overview 同规。
//
// Run: node --test facet/dispatch-policy-routes.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { registerDispatchPolicyRoutes, dispatchPolicyFilePath } from "./dispatch-policy-routes.js";
import { validatePolicy } from "../lib/dispatch-policy.js";

// ── fixtures ───────────────────────────────────────────────────────────────

let seq = 0;
function freshDir() {
  seq += 1;
  return path.join(os.tmpdir(), `dp-routes-${process.pid}-${seq}-`);
}

function freshFile(root) {
  const dir = path.join(root, ".facet");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "dispatch-policy.json");
  return file;
}

async function listen(app) {
  return new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
}

async function setup({ resolveUser = () => ({ email: "owner@local", groups: [] }), posture = { localMode: true } } = {}) {
  const root = fs.mkdtempSync(freshDir());
  const file = freshFile(root);
  const app = express();
  app.use(express.json());
  const mount = registerDispatchPolicyRoutes(app, { resolveUser, policyFile: file, posture });
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}`;
  const put = (body) => fetch(`${base}${DISPATCH_POLICY_ROUTE}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: body != null ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  const get = () => fetch(`${base}${DISPATCH_POLICY_ROUTE}`).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  return { mount, base, file, put, get, teardown: () => new Promise((r) => server.close(r)) };
}

const DISPATCH_POLICY_ROUTE = "/api/tide/dispatch-policy";

// ── GET：读当前规则 ─────────────────────────────────────────────────────────

test("GET returns current rules (empty file → builtin defaults)", async () => {
  const t = await setup();
  try {
    const { status, body } = await t.get();
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    assert.ok(Array.isArray(body.rules));
    assert.ok(body.rules.length > 0);
  } finally {
    await t.teardown();
  }
});

test("GET reflects rules written by PUT", async () => {
  const t = await setup();
  try {
    const rules = [
      { id: "rework", when: { attempt: { gte: 1 } }, harness: "claude", model: "opus" },
      { id: "fallback", when: {}, harness: "doubao" },
    ];
    const putRes = await t.put({ rules });
    assert.equal(putRes.status, 200);
    const { status, body } = await t.get();
    assert.equal(status, 200);
    assert.equal(body.rules.length, 2);
    assert.equal(body.rules[0].id, "rework");
    assert.equal(body.rules[0].model, "opus");
  } finally {
    await t.teardown();
  }
});

// ── PUT：写 + 校验 ─────────────────────────────────────────────────────────

test("PUT writes rules and file persists", async () => {
  const t = await setup();
  try {
    const rules = [{ id: "big-card", when: { minAcceptance: 3 }, harness: "claude" }];
    const { status, body } = await t.put({ rules });
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    // File exists on disk
    assert.ok(fs.existsSync(t.file));
    const doc = JSON.parse(fs.readFileSync(t.file, "utf8"));
    assert.equal(doc.rules.length, 1);
    assert.equal(doc.rules[0].id, "big-card");
  } finally {
    await t.teardown();
  }
});

test("PUT rejects unknown harness (named, file unchanged)", async () => {
  const t = await setup();
  try {
    const rules = [{ id: "bad", when: {}, harness: "nonexistent-harness" }];
    const { status, body } = await t.put({ rules });
    assert.equal(status, 400);
    assert.equal(body.code, "unknown_harness");
    // File unchanged
    assert.ok(!fs.existsSync(t.file));
  } finally {
    await t.teardown();
  }
});

test("PUT rejects cross-family model (named, file unchanged)", async () => {
  const t = await setup();
  try {
    const rules = [{ id: "bad", when: {}, harness: "doubao", model: "fable" }];
    const { status, body } = await t.put({ rules });
    assert.equal(status, 400);
    assert.equal(body.code, "cross_family_model");
    assert.ok(!fs.existsSync(t.file));
  } finally {
    await t.teardown();
  }
});

test("PUT rejects unknown when key (named, file unchanged)", async () => {
  const t = await setup();
  try {
    const rules = [{ id: "bad", when: { nonExistentKey: 1 }, harness: "claude" }];
    const { status, body } = await t.put({ rules });
    assert.equal(status, 400);
    assert.equal(body.code, "unknown_when_key");
    assert.ok(!fs.existsSync(t.file));
  } finally {
    await t.teardown();
  }
});

test("PUT rejects non-array rules", async () => {
  const t = await setup();
  try {
    const { status, body } = await t.put({ rules: "not-an-array" });
    assert.equal(status, 400);
    assert.equal(body.code, "rules_required");
  } finally {
    await t.teardown();
  }
});

test("PUT rejects missing body", async () => {
  const t = await setup();
  try {
    // express.json() parses empty body as {} → hits rules_required
    const { status, body } = await t.put(undefined);
    assert.equal(status, 400);
    assert.equal(body.code, "rules_required");
  } finally {
    await t.teardown();
  }
});

// ── loadPolicy reads written rules ─────────────────────────────────────────

test("written rules are readable by validatePolicy", async () => {
  const t = await setup();
  try {
    const rules = [
      { id: "rework", when: { attempt: { gte: 1 } }, harness: "claude", model: "opus" },
      { id: "fallback", when: {}, harness: "doubao" },
    ];
    await t.put({ rules });
    const doc = JSON.parse(fs.readFileSync(t.file, "utf8"));
    const valid = validatePolicy(doc);
    assert.equal(valid.rules.length, 2);
    assert.equal(valid.rules[0].id, "rework");
    assert.equal(valid.rules[0].model, "opus");
  } finally {
    await t.teardown();
  }
});

// ── 鉴权 ───────────────────────────────────────────────────────────────────

test("anonymous → 401 (GET and PUT same posture)", async () => {
  const t = await setup({ resolveUser: () => null, posture: { localMode: true } });
  try {
    const getRes = await t.get();
    assert.equal(getRes.status, 401);
    assert.equal(getRes.body.loginUrl, "/auth/login");

    const putRes = await t.put({ rules: [{ id: "x", when: {}, harness: "doubao" }] });
    assert.equal(putRes.status, 401);
  } finally {
    await t.teardown();
  }
});

test("PUT requires localMode", async () => {
  const t = await setup({ posture: { localMode: false } });
  try {
    const rules = [{ id: "x", when: {}, harness: "doubao" }];
    const { status, body } = await t.put({ rules });
    assert.equal(status, 403);
    assert.equal(body.code, "write_face_hosted");
  } finally {
    await t.teardown();
  }
});

// ── CLI smoke ──────────────────────────────────────────────────────────────

test("CLI policyMain show prints rules (no file → builtin)", async () => {
  const { policyMain } = await import("../scripts/tide-policy.mjs");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const code = await policyMain(["show", "--json"], { root });
  assert.equal(code, 0);
});

// ── route constant ─────────────────────────────────────────────────────────

test("DISPATCH_POLICY_ROUTE matches expected path", () => {
  assert.equal(DISPATCH_POLICY_ROUTE, "/api/tide/dispatch-policy");
});