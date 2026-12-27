// edu-lti LTI 入口路由 enforce 契约（us-rbac-edu-lti-enforce A1）：
// 清单必须保持 enforce + 可信身份 + 3 条 LTI 路由，7 条核心角色策略模板可直接落库，
// 验收脚本锁定 shadow→enforce / operator 422 / 撤销恢复 / 真实 IdP BLOCKED 标注。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validatePolicy } from "../lib/rbac-decision.js";
import {
  EDU_LTI_ACCEPTANCE_CHECKS,
  EDU_LTI_CORE_ROLES,
  EDU_LTI_DEFAULT_PORTS,
  EDU_LTI_VIEWER_POLICY_ID,
} from "../scripts/rbac-edu-lti-acceptance.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/edu-lti.json"), "utf8"));

test("edu-lti 清单处于 enforce 且覆盖 LTI 登录/launch/深链三条入口路由", () => {
  assert.equal(manifest.schema, "rbac-service/v1");
  assert.equal(manifest.service, "edu-lti");
  assert.equal(manifest.kind, "external");
  assert.equal(manifest.mode, "enforce");
  assert.equal(manifest.rollout.stage, "enforce");
  assert.equal(manifest.identity.require, true);
  assert.equal(manifest.identity.audience, "edu-lti");
  assert.equal(manifest.guard.unmatched, "deny");
  assert.deepEqual(
    manifest.actions.map((a) => `${a.method} ${a.path}`),
    ["GET /lti/login", "POST /lti/launch", "POST /lti/deep-link"],
  );
  const roles = new Map(manifest.roles.map((r) => [r.id, r.actions]));
  assert.deepEqual(roles.get("viewer"), ["get-lti-login"]);
  assert.deepEqual(roles.get("operator"), ["get-lti-login", "post-lti-launch", "post-lti-deep-link"]);
  assert.deepEqual(roles.get("instructor"), ["get-lti-login", "post-lti-launch", "post-lti-deep-link"]);
  assert.deepEqual(roles.get("learner"), ["get-lti-login", "post-lti-launch"]);
  assert.deepEqual(roles.get("content_author"), ["get-lti-login", "post-lti-deep-link"]);
});

test("edu-lti 策略模板：viewer/operator/admin 核心 7 条可直接落库", () => {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "edu-lti", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const plan = JSON.parse(out.stdout);
  assert.equal(plan.currentMode, "enforce");
  assert.equal(plan.actions.length, 3);
  const core = plan.policyTemplates.filter((t) => EDU_LTI_CORE_ROLES.includes(t.role));
  assert.equal(core.length, 7);
  const byRole = {};
  for (const t of core) byRole[t.role] = (byRole[t.role] || 0) + 1;
  assert.deepEqual(byRole, { viewer: 1, operator: 3, admin: 3 });
  assert.deepEqual(
    core.map((t) => t.id).sort(),
    [
      "edu-lti-admin-get-lti-login",
      "edu-lti-admin-post-lti-deep-link",
      "edu-lti-admin-post-lti-launch",
      "edu-lti-operator-get-lti-login",
      "edu-lti-operator-post-lti-deep-link",
      "edu-lti-operator-post-lti-launch",
      "edu-lti-viewer-get-lti-login",
    ],
  );
  for (const t of core) {
    assert.equal(t.effect, "allow");
    assert.equal(validatePolicy(t).ok, true, `${t.id} 必须可直接 POST /api/rbac/policies`);
  }
  // 真实业务角色模板同样保留（instructor 3 / learner 2 / content_author 2）。
  for (const role of ["instructor", "learner", "content_author"]) {
    assert.ok(plan.policyTemplates.some((t) => t.role === role), `缺少业务角色策略模板 ${role}`);
  }
});

test("edu-lti 验收脚本锁定 A1 端口、检查项与真实 IdP BLOCKED 边界", () => {
  assert.deepEqual(EDU_LTI_DEFAULT_PORTS, { upstream: 8142, facet: 3176, proxy: 3211 });
  assert.equal(EDU_LTI_ACCEPTANCE_CHECKS.length, 11);
  assert.equal(EDU_LTI_VIEWER_POLICY_ID, "edu-lti-viewer-get-lti-login");
  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-edu-lti-acceptance.mjs"), "utf8");
  for (const name of EDU_LTI_ACCEPTANCE_CHECKS) assert.ok(script.includes(name), `验收脚本缺少检查项：${name}`);
  assert.match(script, /edu_assembly\.lti\.app:app/);
  assert.match(script, /--mode", "shadow"/);
  assert.match(script, /upstreamLaunch422Count\(\)/);
  assert.match(script, /BLOCKED\(needs-environment\)/);
  assert.match(script, /edu-lti-viewer-get-lti-login/);
});