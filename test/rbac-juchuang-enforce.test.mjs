// juchuang 剧创 screenplay projects enforce 契约（us-rbac-juchuang-enforce A1/A2/A3）：
// 清单必须保持 enforce + 可信身份 + 77 动作，viewer/operator/admin 核心 189 条
// 策略模板可直接落库，验收脚本锁定 8105/3182/3196 端口、shadow→enforce、
// projects 落库证据（shadow-blocked-jc/shadow-allowed-jc/enforce-blocked-jc/enforce-allowed-jc）、
// 业务 Bearer 与 RBAC 身份正交、无凭证 401 与撤销恢复；onboarding check 全绿且
// enforce 覆盖 >= 7 个（含 juchuang）。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validatePolicy } from "../lib/rbac-decision.js";
import {
  JUCHUANG_ACCEPTANCE_CHECKS,
  JUCHUANG_CORE_POLICY_BY_ROLE,
  JUCHUANG_CORE_POLICY_COUNT,
  JUCHUANG_CORE_ROLES,
  JUCHUANG_DEFAULT_PORTS,
  JUCHUANG_OPERATOR_WRITE_POLICY_ID,
  JUCHUANG_VIEWER_POLICY_ID,
} from "../scripts/rbac-juchuang-acceptance.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/juchuang.json"), "utf8"));

test("juchuang 清单处于 enforce 且 screenplay projects 读写按角色隔离", () => {
  assert.equal(manifest.schema, "rbac-service/v1");
  assert.equal(manifest.service, "juchuang");
  assert.equal(manifest.kind, "external");
  assert.equal(manifest.mode, "enforce");
  assert.equal(manifest.rollout.stage, "enforce");
  assert.equal(manifest.identity.require, true);
  assert.equal(manifest.identity.audience, "juchuang");
  assert.equal(manifest.guard.unmatched, "deny");
  assert.equal(manifest.upstream.baseUrlEnv, "JUCHUANG_API_URL");
  assert.equal(manifest.upstream.repo, "fd-juchuang");
  assert.equal(manifest.actions.length, 77);
  const roles = new Map(manifest.roles.map((r) => [r.id, r.actions]));
  assert.equal(roles.get("viewer").length, 39);
  assert.equal(roles.get("operator").length, 73);
  assert.ok(roles.get("viewer").includes("get-api-v1-screenplay-projects"));
  assert.ok(!roles.get("viewer").includes("post-api-v1-screenplay-projects"), "viewer 不应有剧本项目写权限");
  assert.ok(roles.get("operator").includes("get-api-v1-screenplay-projects"));
  assert.ok(roles.get("operator").includes("post-api-v1-screenplay-projects"));
  assert.deepEqual(roles.get("admin"), ["*"]);
  const projectsGet = manifest.actions.find((a) => a.name === "get-api-v1-screenplay-projects");
  assert.deepEqual({ method: projectsGet.method, path: projectsGet.path, kind: projectsGet.kind }, { method: "GET", path: "/api/v1/screenplay/projects", kind: "read" });
  const projectsPost = manifest.actions.find((a) => a.name === "post-api-v1-screenplay-projects");
  assert.deepEqual({ method: projectsPost.method, path: projectsPost.path, kind: projectsPost.kind }, { method: "POST", path: "/api/v1/screenplay/projects", kind: "create" });
});

test("juchuang 策略模板：viewer/operator/admin 核心 189 条可直接落库，真实业务角色模板保留", () => {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "juchuang", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const plan = JSON.parse(out.stdout);
  assert.equal(plan.currentMode, "enforce");
  assert.equal(plan.actions.length, 77);
  const core = plan.policyTemplates.filter((t) => JUCHUANG_CORE_ROLES.includes(t.role));
  assert.equal(core.length, JUCHUANG_CORE_POLICY_COUNT);
  const byRole = {};
  for (const t of core) byRole[t.role] = (byRole[t.role] || 0) + 1;
  assert.deepEqual(byRole, JUCHUANG_CORE_POLICY_BY_ROLE);
  const coreIds = new Set(core.map((t) => t.id));
  assert.ok(coreIds.has(JUCHUANG_VIEWER_POLICY_ID));
  assert.ok(coreIds.has(JUCHUANG_OPERATOR_WRITE_POLICY_ID));
  assert.ok(!coreIds.has("juchuang-viewer-post-api-v1-screenplay-projects"), "viewer 不应生成剧本项目写策略模板");
  for (const t of core) {
    assert.equal(t.effect, "allow");
    assert.equal(validatePolicy(t).ok, true, `${t.id} 必须可直接 POST /api/rbac/policies`);
  }
  // 真实业务角色模板同样保留（screenwriter 49 / storyboard_artist 46 / quality_reviewer 44 / director 75）。
  const businessCounts = {};
  for (const role of ["screenwriter", "storyboard_artist", "quality_reviewer", "director"]) {
    businessCounts[role] = plan.policyTemplates.filter((t) => t.role === role).length;
  }
  assert.deepEqual(businessCounts, { screenwriter: 49, storyboard_artist: 46, quality_reviewer: 44, director: 75 });
});

test("juchuang 验收脚本锁定 A1/A2 端口、检查项与业务鉴权正交", () => {
  assert.deepEqual(JUCHUANG_DEFAULT_PORTS, { upstream: 8105, facet: 3182, proxy: 3196 });
  assert.equal(JUCHUANG_CORE_POLICY_COUNT, 189);
  assert.deepEqual(JUCHUANG_CORE_POLICY_BY_ROLE, { viewer: 39, operator: 73, admin: 77 });
  assert.equal(JUCHUANG_ACCEPTANCE_CHECKS.length, 13);
  assert.equal(JUCHUANG_VIEWER_POLICY_ID, "juchuang-viewer-get-api-v1-screenplay-projects");
  assert.equal(JUCHUANG_OPERATOR_WRITE_POLICY_ID, "juchuang-operator-post-api-v1-screenplay-projects");
  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-juchuang-acceptance.mjs"), "utf8");
  for (const name of JUCHUANG_ACCEPTANCE_CHECKS) assert.ok(script.includes(name), `验收脚本缺少检查项：${name}`);
  assert.match(script, /fd_juchuang_api\.main:app/);
  assert.match(script, /fd-juchuang/);
  assert.match(script, /FD_JUCHUANG_AUTH_DEV_TOKENS/);
  assert.match(script, /\/api\/v1\/screenplay\/projects/);
  assert.match(script, /--mode", "shadow"/);
  assert.match(script, /teamId/);
  assert.match(script, /CREATE SCHEMA/);
  assert.match(script, /shadow-blocked-jc/);
  assert.match(script, /shadow-allowed-jc/);
  assert.match(script, /enforce-blocked-jc/);
  assert.match(script, /enforce-allowed-jc/);
  assert.match(script, /juchuang-viewer-get-api-v1-screenplay-projects/);
  assert.match(script, /RBAC_IDENTITY_REQUIRED/);
  assert.match(script, /businessToken/);
  assert.match(script, /JUCHUANG_ENFORCE_ACCEPTANCE/);
});

test("A3：onboarding check 全绿且 enforce 覆盖 >= 7（含 juchuang）", () => {
  const fdRoot = process.env.FD_REPOS_ROOT || (fs.existsSync("/Users/chengsishi/finddata") ? "/Users/chengsishi/finddata" : path.resolve(ROOT, ".."));
  const hasJuchuangRepo = fs.existsSync(path.join(fdRoot, "fd-juchuang"));
  const r = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "check", "--json", "--repos-root", fdRoot], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, true);
  assert.deepEqual(out.errors, []);
  assert.ok(out.services >= 20, `services=${out.services}`);
  const jc = out.rows.find((x) => x.service === "juchuang");
  assert.ok(jc, "check 结果应包含 juchuang");
  assert.equal(jc.ok, true);
  assert.equal(jc.mode, "enforce");
  assert.equal(jc.actions, 77);
  if (hasJuchuangRepo) {
    assert.equal(jc.scan.covered, 77);
    assert.equal(jc.scan.routes, 77);
    assert.deepEqual(jc.scan.uncoveredWrites, []);
    assert.deepEqual(jc.scan.staleActions, []);
    assert.deepEqual(jc.warnings, []);
  }

  // 全量清单（当前 22 份，>= 蓝图基线 20 份）中 enforce 覆盖至少 7 个且包含 juchuang。
  const dir = path.join(ROOT, "rbac/services");
  const manifests = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
  const enforced = manifests.filter((m) => m.mode === "enforce" && m.rollout?.stage === "enforce" && m.identity?.require === true).map((m) => m.service);
  assert.ok(manifests.length >= 20, `manifests=${manifests.length}`);
  assert.ok(enforced.length >= 7, `enforce=${enforced.length}`);
  assert.ok(enforced.includes("juchuang"), `enforce 覆盖缺少 juchuang：${enforced.join(",")}`);
});