// ERP 首个真实领域 enforce 契约（us-rbac-erp-enforce-pilot A1/A2/A3）：
// 清单必须保持 enforce + 可信身份 + 154 动作，viewer/operator/admin 核心 400 条
// 策略模板可直接落库，验收脚本锁定 8141/3178/3213 端口与 shadow→enforce 检查项；
// 另以真 HTTP 伪 Facet/伪上游回归 A3「入口裁决头不被上游同名头覆盖」。
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validatePolicy } from "../lib/rbac-decision.js";
import { signIdentity } from "../lib/rbac-identity.js";
import { startProxy } from "../scripts/rbac-proxy.mjs";
import {
  ERP_ACCEPTANCE_CHECKS,
  ERP_CORE_POLICY_BY_ROLE,
  ERP_CORE_POLICY_COUNT,
  ERP_CORE_ROLES,
  ERP_DEFAULT_PORTS,
  ERP_OPERATOR_WRITE_POLICY_ID,
  ERP_READ_RESOURCE,
  ERP_VIEWER_READ_POLICY_ID,
} from "../scripts/rbac-erp-acceptance.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/erp.json"), "utf8"));

test("erp 清单处于 enforce 且 se/leads 读与写按角色隔离", () => {
  assert.equal(manifest.schema, "rbac-service/v1");
  assert.equal(manifest.service, "erp");
  assert.equal(manifest.kind, "external");
  assert.equal(manifest.mode, "enforce");
  assert.equal(manifest.rollout.stage, "enforce");
  assert.equal(manifest.identity.require, true);
  assert.equal(manifest.identity.audience, "erp");
  assert.equal(manifest.guard.unmatched, "deny");
  assert.equal(manifest.upstream.baseUrlEnv, "ERP_VERTICAL_API_URL");
  assert.equal(manifest.actions.length, 154);
  assert.equal(manifest.roles.length, 7);
  const roles = new Map(manifest.roles.map((r) => [r.id, r.actions]));
  assert.equal(roles.get("viewer").length, 92);
  assert.deepEqual(roles.get("operator"), ["*"]);
  assert.deepEqual(roles.get("admin"), ["*"]);
  assert.ok(roles.get("viewer").includes("get-erp-supply-chain-v1-se-leads"));
  assert.ok(!roles.get("viewer").includes("post-erp-supply-chain-v1-se-leads"), "viewer 不应有线索写权限");
  const read = manifest.actions.find((a) => a.name === "get-erp-supply-chain-v1-se-leads");
  assert.deepEqual({ method: read.method, path: read.path, kind: read.kind }, { method: "GET", path: "/erp/supply-chain/v1/se/leads", kind: "read" });
  const write = manifest.actions.find((a) => a.name === "post-erp-supply-chain-v1-se-leads");
  assert.deepEqual({ method: write.method, path: write.path, kind: write.kind }, { method: "POST", path: "/erp/supply-chain/v1/se/leads", kind: "create" });
});

test("erp 策略模板：viewer/operator/admin 核心 400 条可直接落库，业务角色模板保留", () => {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "erp", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const plan = JSON.parse(out.stdout);
  assert.equal(plan.currentMode, "enforce");
  assert.equal(plan.actions.length, 154);
  const core = plan.policyTemplates.filter((t) => ERP_CORE_ROLES.includes(t.role));
  assert.equal(core.length, ERP_CORE_POLICY_COUNT);
  const byRole = {};
  for (const t of core) byRole[t.role] = (byRole[t.role] || 0) + 1;
  assert.deepEqual(byRole, ERP_CORE_POLICY_BY_ROLE);
  const coreIds = new Set(core.map((t) => t.id));
  assert.ok(coreIds.has(ERP_VIEWER_READ_POLICY_ID));
  assert.ok(coreIds.has(ERP_OPERATOR_WRITE_POLICY_ID));
  assert.ok(!coreIds.has("erp-viewer-post-erp-supply-chain-v1-se-leads"), "viewer 不应生成线索写策略模板");
  for (const t of core) {
    assert.equal(t.effect, "allow");
    assert.equal(validatePolicy(t).ok, true, `${t.id} 必须可直接 POST /api/rbac/policies`);
  }
  // 真实业务角色模板同样保留（sales 27 / procurement 18 / warehouse 12 / finance 69）。
  const businessCounts = {};
  for (const role of ["sales", "procurement", "warehouse", "finance"]) {
    businessCounts[role] = plan.policyTemplates.filter((t) => t.role === role).length;
  }
  assert.deepEqual(businessCounts, { sales: 27, procurement: 18, warehouse: 12, finance: 69 });
});

test("erp 验收脚本锁定 A1/A2/A3 端口、检查项与 onboarding 判据", () => {
  assert.deepEqual(ERP_DEFAULT_PORTS, { upstream: 8141, facet: 3178, proxy: 3213 });
  assert.equal(ERP_CORE_POLICY_COUNT, 400);
  assert.deepEqual(ERP_CORE_POLICY_BY_ROLE, { viewer: 92, operator: 154, admin: 154 });
  assert.equal(ERP_ACCEPTANCE_CHECKS.length, 15);
  assert.equal(ERP_VIEWER_READ_POLICY_ID, "erp-viewer-get-erp-supply-chain-v1-se-leads");
  assert.equal(ERP_OPERATOR_WRITE_POLICY_ID, "erp-operator-post-erp-supply-chain-v1-se-leads");
  assert.equal(ERP_READ_RESOURCE, "api:erp/get-erp-supply-chain-v1-se-leads");
  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-erp-acceptance.mjs"), "utf8");
  for (const name of ERP_ACCEPTANCE_CHECKS) assert.ok(script.includes(name), `验收脚本缺少检查项：${name}`);
  assert.match(script, /fd-erp-vertical-api/);
  assert.match(script, /erp_rbac_pilot/);
  assert.match(script, /--mode", "shadow"/);
  assert.match(script, /RBAC_ROUTE_UNMAPPED/);
  assert.match(script, /business-api:erp/);
  assert.match(script, /RBAC_ONBOARDING_CHECK OK services=1 actions=154 errors=0 warnings=0/);
  assert.match(script, /scan=154\\\/154/);
  assert.match(script, /BLOCKED\(needs-environment\)/);
  assert.match(script, /ERP_ENFORCE_ACCEPTANCE/);
});

test("A3：真实代理转发保留本次 x-rbac-* 裁决头，不被上游同名头覆盖", async () => {
  const SECRET = "erp-spoof-check-identity-secret-0123456789";
  const prevSecret = process.env.RBAC_IDENTITY_SECRET;
  process.env.RBAC_IDENTITY_SECRET = SECRET;
  const decisions = [];
  const facet = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw);
      decisions.push(body);
      const allow = body.action === "read";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, decision: allow, verdict: allow ? "allow" : "default-deny", reason: "stub" }));
    });
  });
  // 上游故意伪造同名裁决头，入口只应看到代理本次裁决结果。
  const upstream = http.createServer((_req, res) => {
    res.writeHead(200, {
      "content-type": "application/json",
      "x-rbac-verdict": "allow",
      "x-rbac-mode": "enforce",
      "x-rbac-principal": "user:spoofed-boss",
      "x-rbac-resource": "api:erp/spoofed",
    });
    res.end(JSON.stringify({ ok: true, upstream: true }));
  });
  await new Promise((r) => facet.listen(0, "127.0.0.1", r));
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const proxy = await startProxy(
    {
      manifests: [path.join(ROOT, "rbac/services/erp.json")],
      upstreams: { erp: `http://127.0.0.1:${upstream.address().port}` },
      facet: `http://127.0.0.1:${facet.address().port}`,
      port: 0,
      host: "127.0.0.1",
      mode: "shadow",
      maxBody: 1024 * 100,
    },
    { cwd: ROOT },
  );
  try {
    const base = `http://127.0.0.1:${proxy.address.port}`;
    const headers = {
      "x-rbac-identity": signIdentity({ kind: "agent", id: "erp-spoof-check", roleId: "viewer" }, { secret: SECRET, audience: "erp", ttlSec: 600 }),
      "x-erp-tenant": "pilot_tenant",
      "x-erp-staff": "staff-1",
    };
    const readRes = await fetch(`${base}/erp/supply-chain/v1/se/leads`, { headers });
    assert.equal(readRes.status, 200);
    assert.equal(readRes.headers.get("x-rbac-verdict"), "allow");
    assert.equal(readRes.headers.get("x-rbac-mode"), "shadow");
    assert.equal(readRes.headers.get("x-rbac-principal"), "agent:erp-spoof-check");
    assert.equal(readRes.headers.get("x-rbac-resource"), ERP_READ_RESOURCE);

    const writeRes = await fetch(`${base}/erp/supply-chain/v1/se/leads`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ name: "shadow spoof check" }),
    });
    assert.equal(writeRes.status, 200, "shadow 档拒绝仍转发上游");
    assert.equal(writeRes.headers.get("x-rbac-verdict"), "deny", "代理按本次裁决归一化为 deny，上游伪造的 verdict=allow 不得覆盖");
    assert.equal(writeRes.headers.get("x-rbac-mode"), "shadow", "上游伪造的 mode=enforce 不得覆盖本次 shadow 档");
    assert.equal(writeRes.headers.get("x-rbac-principal"), "agent:erp-spoof-check");
    assert.equal(writeRes.headers.get("x-rbac-resource"), "api:erp/post-erp-supply-chain-v1-se-leads");
    assert.equal(decisions.length, 2);
    assert.equal(decisions[1].channel, "business-api:erp");
  } finally {
    await new Promise((r) => proxy.server.close(r));
    await new Promise((r) => facet.close(r));
    await new Promise((r) => upstream.close(r));
    if (prevSecret === undefined) delete process.env.RBAC_IDENTITY_SECRET;
    else process.env.RBAC_IDENTITY_SECRET = prevSecret;
  }
});