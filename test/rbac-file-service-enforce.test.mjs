// 文件服务 fd-file-service 上传签名接口 enforce 契约（us-rbac-file-service-enforce A1/A2/A3）：
// 清单必须保持 enforce + 可信身份 + 10 动作，viewer/operator/admin 核心 24 条策略模板可直接落库，
// 验收脚本锁定 8128/3172/3208 端口、shadow→enforce、SQLite file_assets 真实落库证据与撤销恢复；
// onboarding check 保持 errors=0 且 enforce 覆盖 >=10 含 file-service。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validatePolicy } from "../lib/rbac-decision.js";
import {
  FILE_SERVICE_ACCEPTANCE_CHECKS,
  FILE_SERVICE_CORE_POLICY_BY_ROLE,
  FILE_SERVICE_CORE_POLICY_COUNT,
  FILE_SERVICE_CORE_ROLES,
  FILE_SERVICE_DEFAULT_PORTS,
  FILE_SERVICE_OPERATOR_WRITE_POLICY_ID,
  FILE_SERVICE_VIEWER_POLICY_ID,
} from "../scripts/rbac-file-service-acceptance.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/file-service.json"), "utf8"));

test("file-service 清单处于 enforce 且 GET files / POST upload-url 动作按角色隔离", () => {
  assert.equal(manifest.schema, "rbac-service/v1");
  assert.equal(manifest.service, "file-service");
  assert.equal(manifest.kind, "external");
  assert.equal(manifest.mode, "enforce");
  assert.equal(manifest.rollout.stage, "enforce");
  assert.equal(manifest.identity.require, true);
  assert.equal(manifest.identity.audience, "file-service");
  assert.equal(manifest.guard.unmatched, "deny");
  assert.equal(manifest.upstream.baseUrlEnv, "FILE_SERVICE_API_URL");
  assert.equal(manifest.actions.length, 10);
  assert.deepEqual(
    manifest.roles.map((r) => r.id),
    ["viewer", "operator", "admin", "uploader", "file_manager", "maintenance_operator"],
  );
  const roles = new Map(manifest.roles.map((r) => [r.id, r.actions]));
  assert.deepEqual(roles.get("viewer"), [
    "get-files",
    "get-files-trash",
    "get-files-file-id-download-url",
    "get-quota",
    "get-config",
  ]);
  assert.equal(roles.get("operator").length, 9);
  assert.ok(roles.get("operator").includes("post-files-upload-url"));
  assert.ok(!roles.get("operator").includes("delete-files-file-id"), "operator 不应有删除权限");
  assert.ok(!roles.get("viewer").includes("post-files-upload-url"), "viewer 不应有上传签名写权限");
  assert.deepEqual(roles.get("admin"), ["*"]);
  const uploadPost = manifest.actions.find((a) => a.name === "post-files-upload-url");
  assert.deepEqual({ method: uploadPost.method, path: uploadPost.path, kind: uploadPost.kind }, { method: "POST", path: "/files/upload-url", kind: "create" });
  const filesGet = manifest.actions.find((a) => a.name === "get-files");
  assert.deepEqual({ method: filesGet.method, path: filesGet.path, kind: filesGet.kind }, { method: "GET", path: "/files", kind: "read" });
});

test("file-service 策略模板：viewer/operator/admin 核心 24 条可直接落库，真实业务角色模板保留", () => {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "file-service", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const plan = JSON.parse(out.stdout);
  assert.equal(plan.currentMode, "enforce");
  assert.equal(plan.actions.length, 10);
  const core = plan.policyTemplates.filter((t) => FILE_SERVICE_CORE_ROLES.includes(t.role));
  assert.equal(core.length, FILE_SERVICE_CORE_POLICY_COUNT);
  const byRole = {};
  for (const t of core) byRole[t.role] = (byRole[t.role] || 0) + 1;
  assert.deepEqual(byRole, FILE_SERVICE_CORE_POLICY_BY_ROLE);
  const coreIds = new Set(core.map((t) => t.id));
  assert.ok(coreIds.has(FILE_SERVICE_VIEWER_POLICY_ID));
  assert.ok(coreIds.has(FILE_SERVICE_OPERATOR_WRITE_POLICY_ID));
  assert.ok(!coreIds.has("file-service-viewer-post-files-upload-url"), "viewer 不应生成上传签名写策略模板");
  for (const t of core) {
    assert.equal(t.effect, "allow");
    assert.equal(validatePolicy(t).ok, true, `${t.id} 必须可直接 POST /api/rbac/policies`);
  }
  // 真实业务角色模板同样保留（uploader 8 / file_manager 9 / maintenance_operator 6）。
  const businessCounts = {};
  for (const role of ["uploader", "file_manager", "maintenance_operator"]) {
    businessCounts[role] = plan.policyTemplates.filter((t) => t.role === role).length;
  }
  assert.deepEqual(businessCounts, { uploader: 8, file_manager: 9, maintenance_operator: 6 });
});

test("file-service 验收脚本锁定 A1/A2 端口、检查项与 SQLite/S3 桩证据", () => {
  assert.deepEqual(FILE_SERVICE_DEFAULT_PORTS, { upstream: 8128, facet: 3172, proxy: 3208, s3: 9010 });
  assert.equal(FILE_SERVICE_CORE_POLICY_COUNT, 24);
  assert.deepEqual(FILE_SERVICE_CORE_POLICY_BY_ROLE, { viewer: 5, operator: 9, admin: 10 });
  assert.equal(FILE_SERVICE_ACCEPTANCE_CHECKS.length, 13);
  assert.equal(FILE_SERVICE_VIEWER_POLICY_ID, "file-service-viewer-get-files");
  assert.equal(FILE_SERVICE_OPERATOR_WRITE_POLICY_ID, "file-service-operator-post-files-upload-url");
  const script = fs.readFileSync(path.join(ROOT, "scripts/rbac-file-service-acceptance.mjs"), "utf8");
  for (const name of FILE_SERVICE_ACCEPTANCE_CHECKS) assert.ok(script.includes(name), `验收脚本缺少检查项：${name}`);
  assert.match(script, /fd-file-service/);
  assert.match(script, /fd_file_service\.app:app/);
  assert.match(script, /FILE_DATABASE_URL/);
  assert.match(script, /FILE_S3_ENDPOINT/);
  assert.match(script, /startS3Stub/);
  assert.match(script, /DatabaseSync/);
  assert.match(script, /--mode", "shadow"/);
  assert.match(script, /shadow-blocked\.txt/);
  assert.match(script, /shadow-allowed\.txt/);
  assert.match(script, /enforce-blocked\.txt/);
  assert.match(script, /enforce-allowed\.txt/);
  assert.match(script, /file_assets/);
  assert.match(script, /RBAC_IDENTITY_REQUIRED/);
  assert.match(script, /file-service-viewer-get-files/);
  assert.match(script, /FILE_SERVICE_ENFORCE_ACCEPTANCE/);
});

test("file-service A3：onboarding check errors=0，enforce 覆盖 >=10 含 file-service 且本服务扫描全覆盖", () => {
  const reposRoot = process.env.RBAC_REPOS_ROOT || (fs.existsSync("/Users/chengsishi/finddata") ? "/Users/chengsishi/finddata" : path.resolve(ROOT, "..")); // absolute-ok: local developer fallback to sibling repos; CI uses RBAC_REPOS_ROOT or ROOT/..
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "check", "--json", "--repos-root", reposRoot], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const summary = JSON.parse(out.stdout);
  assert.equal(summary.ok, true);
  assert.equal(summary.errors.length, 0, summary.errors.join("\n"));
  // A3 蓝图口径写于 2026-12-25（20 份 / 1016 动作）；后续服务清单扩充只增不减，这里锁下界与结构性判据。
  assert.ok(summary.services >= 20, `services=${summary.services}`);
  assert.ok(summary.totalActions >= 1016, `actions=${summary.totalActions}`);
  const enforced = summary.rows.filter((r) => r.mode === "enforce");
  assert.ok(enforced.length >= 10, `enforce=${enforced.length}`);
  assert.ok(enforced.some((r) => r.service === "file-service"));
  const fileRow = summary.rows.find((r) => r.service === "file-service");
  assert.ok(fileRow && fileRow.ok === true);
  assert.equal(fileRow.errors.length, 0);
  const fileRepoPresent = fs.existsSync(path.join(reposRoot, "fd-file-service"));
  const nonMissingWarnings = fileRow.warnings.filter((w) => !/扫描仓库不存在|内部系统未配 scan/.test(String(w)));
  assert.deepEqual(nonMissingWarnings, [], fileRow.warnings.join("\n"));
  if (fileRepoPresent) {
    assert.equal(fileRow.scan.covered, 10);
    assert.equal(fileRow.scan.routes, 10);
    assert.deepEqual(fileRow.scan.uncoveredWrites, []);
    assert.deepEqual(fileRow.scan.staleActions, []);
  }
  const single = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "check", "--service", "file-service", "--repos-root", reposRoot], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(single.status, 0, single.stderr || single.stdout);
  assert.match(single.stdout, fileRepoPresent ? /RBAC_ONBOARDING_CHECK OK services=1 actions=10 errors=0 warnings=0/ : /RBAC_ONBOARDING_CHECK OK services=1 actions=10 errors=0/);
});