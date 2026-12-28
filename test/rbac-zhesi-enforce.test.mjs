// zhesi 哲思（立场与综合）API enforce 契约（us-rbac-zhesi-enforce A1）：
// 清单必须保持 enforce + 可信身份 + 20 动作，6 个角色 82 条策略模板可直接落库，
// 本地栈接入 zhesi 上游（8208/代理 3259）并含 verifyZhesiRoles() 6 项同名角色隔离检查，
// 独立验收脚本可复跑 11 项（含无凭证 401 + 撤销/恢复 debater 读策略）。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validatePolicy } from "../lib/rbac-decision.js";
import { SERVICES, upstreamDefs } from "../scripts/rbac-local-stack.mjs";
import {
  ZHESI_ACCEPTANCE_CHECKS,
  ZHESI_CORE_POLICY_BY_ROLE,
  ZHESI_CORE_POLICY_COUNT,
  ZHESI_CORE_ROLES,
  ZHESI_DEBATER_READ_POLICY_ID,
  ZHESI_DEFAULT_PORTS,
  ZHESI_ROLE_SEPARATION_CHECKS,
} from "../scripts/rbac-zhesi-acceptance.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/zhesi.json"), "utf8"));

test("zhesi 清单处于 enforce 且 debater / synthesis_editor / grant_operator 三角色按业务面隔离", () => {
  assert.equal(manifest.schema, "rbac-service/v1");
  assert.equal(manifest.service, "zhesi");
  assert.equal(manifest.kind, "external");
  assert.equal(manifest.mode, "enforce");
  assert.equal(manifest.rollout.stage, "enforce");
  assert.equal(manifest.identity.require, true);
  assert.equal(manifest.identity.audience, "zhesi");
  assert.equal(manifest.upstream.baseUrlEnv, "ZHESI_API_URL");
  assert.equal(manifest.guard.unmatched, "deny");
  assert.equal(manifest.actions.length, 20);
  assert.ok(manifest.actions.some((a) => a.method === "GET" && a.path === "/api/v1/cards/annals"));
  assert.ok(manifest.actions.some((a) => a.method === "POST" && a.path === "/api/v1/grants"));
  assert.ok(manifest.actions.some((a) => a.method === "POST" && a.path === "/api/v1/synthesis/detect-tensions"));

  const roles = new Map(manifest.roles.map((r) => [r.id, r.actions]));
  assert.deepEqual([...roles.keys()], ["viewer", "operator", "admin", "debater", "synthesis_editor", "grant_operator"]);
  assert.equal(roles.get("viewer").length, 7);
  assert.equal(roles.get("operator").length, 20);
  assert.deepEqual(roles.get("admin"), ["*"]);
  assert.equal(roles.get("debater").length, 14);
  assert.equal(roles.get("synthesis_editor").length, 13);
  assert.equal(roles.get("grant_operator").length, 8);

  // 越面隔离：三角色互相不可渗透
  assert.ok(roles.get("debater").includes("get-api-v1-cards-annals"), "debater 可读卡片史");
  assert.ok(!roles.get("debater").includes("post-api-v1-grants"), "debater 不可授 grants");
  assert.ok(!roles.get("debater").includes("post-api-v1-synthesis-detect-tensions"), "debater 不可做综合检测");
  assert.ok(roles.get("grant_operator").includes("post-api-v1-grants"), "grant_operator 可授 grants");
  assert.ok(!roles.get("grant_operator").includes("post-api-v1-synthesis-detect-tensions"), "grant_operator 不可做综合检测");
  assert.ok(!roles.get("grant_operator").includes("post-api-v1-synthesis-project"), "grant_operator 不可建综合项目");
  assert.ok(roles.get("synthesis_editor").includes("post-api-v1-synthesis-detect-tensions"), "synthesis_editor 可做综合检测");
  assert.ok(!roles.get("synthesis_editor").includes("post-api-v1-grants"), "synthesis_editor 不可授 grants");
});

test("zhesi 策略模板：6 个角色 82 条可直接落库且越面动作不生成策略", () => {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "zhesi", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const plan = JSON.parse(out.stdout);
  assert.equal(plan.currentMode, "enforce");
  assert.equal(plan.actions.length, 20);
  const core = plan.policyTemplates.filter((t) => ZHESI_CORE_ROLES.includes(t.role));
  assert.equal(core.length, ZHESI_CORE_POLICY_COUNT);
  const byRole = {};
  for (const t of core) byRole[t.role] = (byRole[t.role] || 0) + 1;
  assert.deepEqual(byRole, ZHESI_CORE_POLICY_BY_ROLE);
  const coreIds = new Set(core.map((t) => t.id));
  assert.ok(coreIds.has(ZHESI_DEBATER_READ_POLICY_ID));
  assert.ok(coreIds.has("zhesi-grant_operator-post-api-v1-grants"));
  assert.ok(coreIds.has("zhesi-synthesis_editor-post-api-v1-synthesis-detect-tensions"));
  // 越面动作不得出现在对应角色的策略模板里
  assert.ok(!coreIds.has("zhesi-debater-post-api-v1-grants"), "debater 不应生成授 grants 策略");
  assert.ok(!coreIds.has("zhesi-synthesis_editor-post-api-v1-grants"), "synthesis_editor 不应生成授 grants 策略");
  assert.ok(!coreIds.has("zhesi-grant_operator-post-api-v1-synthesis-detect-tensions"), "grant_operator 不应生成综合检测策略");
  assert.ok(!coreIds.has("zhesi-grant_operator-post-api-v1-synthesis-project"), "grant_operator 不应生成综合项目策略");
  assert.ok(!coreIds.has("zhesi-debater-post-api-v1-synthesis-detect-tensions"), "debater 不应生成综合检测策略");
  for (const t of core) {
    assert.equal(t.effect, "allow");
    assert.equal(validatePolicy(t).ok, true, `${t.id} 必须可直接 POST /api/rbac/policies`);
  }
});

test("zhesi 接入本地整套栈（上游 8208 / 代理 3259）并带 verifyZhesiRoles 6 项角色隔离实证", () => {
  const svc = SERVICES.find((s) => s.service === "zhesi");
  assert.ok(svc, "本地栈缺少 zhesi 代理入口");
  assert.equal(svc.port, 3259);
  assert.equal(svc.upstream, "http://127.0.0.1:8208");
  assert.equal(svc.read, "/api/v1/cards/annals");
  assert.deepEqual(svc.headers, { authorization: "Bearer token1" });
  const up = upstreamDefs().find((u) => u.name === "zhesi");
  assert.ok(up, "本地栈缺少 zhesi 上游定义");
  assert.ok(up.cmd.some((x) => String(x) === "fd_zhesi_api.main:app"), "zhesi 上游必须是 fd_zhesi_api.main:app");
  assert.ok(up.cmd.includes("8208"));
  assert.equal(up.env.FD_ZHESI_DB, "/tmp/rbac-local-stack/zhesi/zhesi.db", "上游 DB 必须是隔离 SQLite 副本 zhesi/zhesi.db");
  assert.equal(up.env.FD_ZHESI_AUTH_DEV_TOKENS, "token1=user_a");
  assert.equal(up.probe, "http://127.0.0.1:8208/api/v1/cards/annals");

  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-local-stack.mjs"), "utf8");
  assert.match(script, /async function verifyZhesiRoles\(\)/);
  assert.match(script, /ZHESI_ROLE_SEPARATION/);
  for (const name of ZHESI_ROLE_SEPARATION_CHECKS) {
    assert.ok(script.includes(`await check("${name}"`), `verifyZhesiRoles 缺少检查：${name}`);
  }
});

test("zhesi 独立验收脚本锁定 A1 端口、检查项与 6 项角色隔离", () => {
  assert.deepEqual(ZHESI_DEFAULT_PORTS, { upstream: 8148, facet: 3182, proxy: 3217 });
  assert.equal(ZHESI_CORE_POLICY_COUNT, 82);
  assert.equal(ZHESI_ROLE_SEPARATION_CHECKS.length, 6);
  assert.equal(ZHESI_ACCEPTANCE_CHECKS.length, 11);
  assert.equal(ZHESI_DEBATER_READ_POLICY_ID, "zhesi-debater-get-api-v1-cards-annals");
  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-zhesi-acceptance.mjs"), "utf8");
  for (const name of ZHESI_ACCEPTANCE_CHECKS) assert.ok(script.includes(name), `验收脚本缺少检查项：${name}`);
  assert.match(script, /fd_zhesi_api\.main:app/);
  assert.match(script, /--manifest", "rbac\/services\/zhesi\.json"/);
  assert.match(script, /RBAC_IDENTITY_\(REQUIRED\|INVALID\)/);
  assert.match(script, /ZHESI_ROLE_SEPARATION/);
  assert.match(script, /ZHESI_ENFORCE_ACCEPTANCE/);
});
