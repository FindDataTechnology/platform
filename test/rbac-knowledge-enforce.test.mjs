// knowledge 知识库 fd-knowledge enforce 契约（us-rbac-knowledge-enforce A1/A2/A3）：
// 清单必须保持 enforce + 可信身份 + 52 动作（Express 正则参数规范化），
// viewer/operator/admin 核心 122 条策略模板可直接落库，
// 验收脚本锁定 8104/3168/3195 端口、shadow→enforce、conceptCount/pages 证据、无凭证 401 与撤销恢复；
// 全量清单 onboarding check ≥20 服务且 enforce 覆盖 ≥6（含 knowledge）。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validatePolicy } from "../lib/rbac-decision.js";
import {
  KNOWLEDGE_ACCEPTANCE_CHECKS,
  KNOWLEDGE_CORE_POLICY_BY_ROLE,
  KNOWLEDGE_CORE_POLICY_COUNT,
  KNOWLEDGE_CORE_ROLES,
  KNOWLEDGE_DEFAULT_PORTS,
  KNOWLEDGE_ENFORCE_ALLOWED_PAGE_ID,
  KNOWLEDGE_ENFORCE_BLOCKED_PAGE_ID,
  KNOWLEDGE_OPERATOR_WRITE_POLICY_ID,
  KNOWLEDGE_SHADOW_ALLOWED_PAGE_ID,
  KNOWLEDGE_SHADOW_BLOCKED_PAGE_ID,
  KNOWLEDGE_VIEWER_READ_POLICY_ID,
} from "../scripts/rbac-knowledge-acceptance.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/knowledge.json"), "utf8"));

test("knowledge 清单处于 enforce 且 health 读 / pages 写动作按角色隔离", () => {
  assert.equal(manifest.schema, "rbac-service/v1");
  assert.equal(manifest.service, "knowledge");
  assert.equal(manifest.kind, "external");
  assert.equal(manifest.mode, "enforce");
  assert.equal(manifest.rollout.stage, "enforce");
  assert.equal(manifest.identity.require, true);
  assert.equal(manifest.identity.audience, "knowledge");
  assert.equal(manifest.guard.unmatched, "deny");
  assert.equal(manifest.upstream.baseUrlEnv, "KNOWLEDGE_API_URL");
  assert.equal(manifest.scan.framework, "express");
  assert.equal(manifest.scan.repo, "fd-knowledge");
  assert.equal(manifest.actions.length, 52);
  assert.deepEqual(
    manifest.roles.map((r) => r.id),
    ["viewer", "operator", "admin", "knowledge_editor", "reviewer", "feed_operator", "publisher"],
  );
  const roles = new Map(manifest.roles.map((r) => [r.id, r.actions]));
  assert.equal(roles.get("viewer").length, 23);
  assert.equal(roles.get("operator").length, 47);
  assert.equal(roles.get("knowledge_editor").length, 39);
  assert.equal(roles.get("reviewer").length, 26);
  assert.equal(roles.get("feed_operator").length, 31);
  assert.equal(roles.get("publisher").length, 29);
  assert.ok(roles.get("viewer").includes("get-api-knowledge-health"));
  assert.ok(roles.get("viewer").includes("get-api-knowledge-pages"));
  assert.ok(!roles.get("viewer").includes("post-api-knowledge-pages"), "viewer 不应有知识页写权限");
  assert.ok(roles.get("operator").includes("get-api-knowledge-health"));
  assert.ok(roles.get("operator").includes("post-api-knowledge-pages"));
  assert.deepEqual(roles.get("admin"), ["*"]);
  const healthGet = manifest.actions.find((a) => a.name === "get-api-knowledge-health");
  assert.deepEqual({ method: healthGet.method, path: healthGet.path, kind: healthGet.kind }, { method: "GET", path: "/api/knowledge/health", kind: "read" });
  const pagesPost = manifest.actions.find((a) => a.name === "post-api-knowledge-pages");
  assert.deepEqual({ method: pagesPost.method, path: pagesPost.path, kind: pagesPost.kind }, { method: "POST", path: "/api/knowledge/pages", kind: "create" });
  // Express 正则参数 `:id(*)` 必须已规范为 `{id}`，并保留清单动作。
  const pageGet = manifest.actions.find((a) => a.name === "get-api-knowledge-pages-id");
  assert.deepEqual({ method: pageGet.method, path: pageGet.path, kind: pageGet.kind }, { method: "GET", path: "/api/knowledge/pages/{id}", kind: "read" });
});

test("knowledge 策略模板：viewer/operator/admin 核心 122 条可直接落库，真实业务角色模板保留", () => {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "knowledge", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const plan = JSON.parse(out.stdout);
  assert.equal(plan.currentMode, "enforce");
  assert.equal(plan.actions.length, 52);
  const core = plan.policyTemplates.filter((t) => KNOWLEDGE_CORE_ROLES.includes(t.role));
  assert.equal(core.length, KNOWLEDGE_CORE_POLICY_COUNT);
  const byRole = {};
  for (const t of core) byRole[t.role] = (byRole[t.role] || 0) + 1;
  assert.deepEqual(byRole, KNOWLEDGE_CORE_POLICY_BY_ROLE);
  const coreIds = new Set(core.map((t) => t.id));
  assert.ok(coreIds.has(KNOWLEDGE_VIEWER_READ_POLICY_ID));
  assert.ok(coreIds.has(KNOWLEDGE_OPERATOR_WRITE_POLICY_ID));
  assert.ok(!coreIds.has("knowledge-viewer-post-api-knowledge-pages"), "viewer 不应生成知识页写策略模板");
  for (const t of core) {
    assert.equal(t.effect, "allow");
    assert.equal(validatePolicy(t).ok, true, `${t.id} 必须可直接 POST /api/rbac/policies`);
  }
  // 真实业务角色模板同样保留（knowledge_editor 39 / reviewer 26 / feed_operator 31 / publisher 29）。
  const businessCounts = {};
  for (const role of ["knowledge_editor", "reviewer", "feed_operator", "publisher"]) {
    businessCounts[role] = plan.policyTemplates.filter((t) => t.role === role).length;
  }
  assert.deepEqual(businessCounts, { knowledge_editor: 39, reviewer: 26, feed_operator: 31, publisher: 29 });
});

test("knowledge 验收脚本锁定 A1/A2 端口、检查项与页面证据", () => {
  assert.deepEqual(KNOWLEDGE_DEFAULT_PORTS, { upstream: 8104, facet: 3168, proxy: 3195 });
  assert.equal(KNOWLEDGE_CORE_POLICY_COUNT, 122);
  assert.deepEqual(KNOWLEDGE_CORE_POLICY_BY_ROLE, { viewer: 23, operator: 47, admin: 52 });
  assert.equal(KNOWLEDGE_ACCEPTANCE_CHECKS.length, 13);
  assert.equal(KNOWLEDGE_VIEWER_READ_POLICY_ID, "knowledge-viewer-get-api-knowledge-health");
  assert.equal(KNOWLEDGE_OPERATOR_WRITE_POLICY_ID, "knowledge-operator-post-api-knowledge-pages");
  assert.equal(KNOWLEDGE_SHADOW_BLOCKED_PAGE_ID, "shadow-blocked-know");
  assert.equal(KNOWLEDGE_SHADOW_ALLOWED_PAGE_ID, "shadow-allowed-know");
  assert.equal(KNOWLEDGE_ENFORCE_BLOCKED_PAGE_ID, "enforce-blocked-know");
  assert.equal(KNOWLEDGE_ENFORCE_ALLOWED_PAGE_ID, "enforce-allowed-know");
  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-knowledge-acceptance.mjs"), "utf8");
  for (const name of KNOWLEDGE_ACCEPTANCE_CHECKS) assert.ok(script.includes(name), `验收脚本缺少检查项：${name}`);
  assert.match(script, /src\/cli\.js/);
  assert.match(script, /--data-dir/);
  assert.match(script, /--manifest", "rbac\/services\/knowledge\.json"/);
  assert.match(script, /--mode", "shadow"/);
  assert.match(script, /teamId/);
  assert.match(script, /CREATE SCHEMA/);
  assert.match(script, /conceptCount/);
  assert.match(script, /pages/);
  assert.match(script, /RBAC_IDENTITY_\(REQUIRED\|INVALID\)/);
  assert.match(script, /KNOWLEDGE_ENFORCE_ACCEPTANCE/);
  // 代理转发前瞬时 503 RBAC_UNAVAILABLE 必须有限重试（无 x-rbac-verdict 才重试，真实 403 不重试）。
  assert.match(script, /503 && !res\.headers\.get\("x-rbac-verdict"\) && \/RBAC_UNAVAILABLE\/\.test\(text\) && attempt < 20/);
  assert.match(script, /await sleep\(250\);\s*continue;/);
});

test("全量清单 onboarding check：≥20 服务、enforce 覆盖 ≥6（含 knowledge）且 knowledge 52/52 路由覆盖", () => {
  const servicesDir = path.join(ROOT, "rbac/services");
  const manifests = fs
    .readdirSync(servicesDir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(servicesDir, f), "utf8")));
  assert.ok(manifests.length >= 20, `services=${manifests.length}`);
  const enforced = manifests
    .filter((m) => m.mode === "enforce" && m.rollout?.stage === "enforce" && m.identity?.require === true)
    .map((m) => m.service);
  assert.ok(enforced.length >= 6, `enforce=${enforced.length}: ${enforced.join(",")}`);
  assert.ok(enforced.includes("knowledge"), "enforce 覆盖必须包含 knowledge");

  // 有真实 fd-knowledge 源码仓时（本地/全工作树）要求 52/52 扫描 0 warning；公开快照无源码仓时仍要求清单 0 error。
  const reposRoot = [process.env.RBAC_REPOS_ROOT, process.env.FD_REPOS_ROOT, path.resolve(ROOT, "..")]
    .filter(Boolean)
    .find((d) => fs.existsSync(path.join(d, "fd-knowledge/src/cli.js")));
  const args = ["scripts/rbac-onboarding.mjs", "check", "--service", "knowledge", "--json"];
  if (reposRoot) args.push("--repos-root", reposRoot);
  const out = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const check = JSON.parse(out.stdout);
  assert.equal(check.ok, true);
  assert.equal(check.services, 1);
  assert.equal(check.totalActions, 52);
  assert.deepEqual(check.errors, []);
  assert.equal(check.rows[0].mode, "enforce");
  assert.equal(check.rows[0].roles, 7);
  if (reposRoot) {
    assert.equal(check.rows[0].scan.covered, 52);
    assert.equal(check.rows[0].scan.routes, 52);
    assert.deepEqual(check.rows[0].scan.uncoveredWrites, []);
    assert.deepEqual(check.warnings, []);
  }

  const allArgs = ["scripts/rbac-onboarding.mjs", "check", "--json"];
  if (reposRoot) allArgs.push("--repos-root", reposRoot);
  const all = spawnSync(process.execPath, allArgs, { cwd: ROOT, encoding: "utf8" });
  assert.equal(all.status, 0, all.stderr || all.stdout);
  const summary = JSON.parse(all.stdout);
  assert.equal(summary.ok, true);
  assert.ok(summary.services >= 20, `services=${summary.services}`);
  assert.deepEqual(summary.errors, []);
  const knowledgeRow = summary.rows.find((r) => r.service === "knowledge");
  assert.ok(knowledgeRow && knowledgeRow.mode === "enforce" && knowledgeRow.ok);
  const enforcedRows = summary.rows.filter((r) => r.mode === "enforce");
  assert.ok(enforcedRows.length >= 6, `enforce=${enforcedRows.length}`);
});