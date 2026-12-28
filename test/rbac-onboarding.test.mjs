// ── rbac-onboarding CLI：清单检查 / 写路由未声明即红 / 接入计划 / 脚手架 ────────
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validatePolicy } from "../lib/rbac-decision.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts/rbac-onboarding.mjs");

function run(args, opts = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: "utf8", ...opts });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

// 公开快照只含单仓：sibling fd-erp-vertical-api 不在时 check 的 scan 为 null
// （不是清单红了，是仓库读不到）。本地全工作树/有 sibling 的机器照常实测 154/154。
function findErpRepoRoot() {
  const candidates = [
    process.env.RBAC_REPOS_ROOT,
    "/Users/chengsishi/finddata", // absolute-ok: local developer fallback to sibling repos; CI uses RBAC_REPOS_ROOT or ROOT/..
    path.resolve(ROOT, ".."),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(path.join(p, "fd-erp-vertical-api"))) ?? path.resolve(ROOT, "..");
}
const SIBLING_ROOT = findErpRepoRoot();
const ERP_REPO_PRESENT = fs.existsSync(path.join(SIBLING_ROOT, "fd-erp-vertical-api"));

test("check：库内清单全绿，ERP 供应链 154/154 路由全覆盖", { skip: ERP_REPO_PRESENT ? false : "sibling fd-erp-vertical-api not in checkout (public snapshot)" }, () => {
  const r = run(["check", "--json", "--repos-root", SIBLING_ROOT]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, true);
  assert.ok(out.services >= 20, `services=${out.services}`);
  const erp = out.rows.find((x) => x.service === "erp");
  assert.ok(erp);
  assert.equal(erp.scan.covered, 154);
  assert.equal(erp.scan.routes, 154);
  assert.deepEqual(erp.scan.uncoveredWrites, []);
  assert.deepEqual(erp.scan.staleActions, []);
});

test("check 负向：仓内新增未声明写路由 → exit 1 并点名该路由", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rbac-onboarding-"));
  try {
    const repo = path.join(tmp, "fake-api");
    const svcDir = path.join(tmp, "services");
    fs.mkdirSync(path.join(repo, "app"), { recursive: true });
    fs.mkdirSync(svcDir, { recursive: true });
    fs.writeFileSync(
      path.join(repo, "app/main.py"),
      `@app.get("/api/foo/items")\ndef list(): pass\n@app.post("/api/foo/items")\ndef create(): pass\n@app.post("/api/foo/nuke")\ndef nuke(): pass\n`,
    );
    const manifest = {
      schema: "rbac-service/v1",
      service: "foo",
      title: "Foo API",
      domain: "foo",
      kind: "internal",
      owner: "foo-team",
      mode: "shadow",
      rollout: { stage: "shadow", since: "2026-12-25", target: "enforce" },
      identity: { require: true },
      scan: { repo: "fake-api", files: ["app/main.py"], framework: "fastapi", prefix: "/api/foo" },
      actions: [
        { name: "items-list", title: "列表", kind: "read", method: "GET", path: "/api/foo/items" },
        { name: "items-create", title: "创建", kind: "create", method: "POST", path: "/api/foo/items" },
      ],
      roles: [{ id: "viewer", actions: ["items-list"] }],
    };
    fs.writeFileSync(path.join(svcDir, "foo.json"), JSON.stringify(manifest, null, 2));
    const r = run(["check", "--json", "--services-dir", svcDir, "--repos-root", tmp]);
    assert.equal(r.status, 1);
    const out = JSON.parse(r.stdout);
    assert.equal(out.ok, false);
    assert.ok(out.errors.some((e) => e.includes("POST /api/foo/nuke")), out.errors.join("\n"));
    assert.deepEqual(out.rows[0].scan.uncoveredWrites, ["POST /api/foo/nuke"]);

    // 补声明后转绿（负向对照）
    manifest.actions.push({ name: "foo-nuke", title: "危险操作", kind: "delete", method: "POST", path: "/api/foo/nuke" });
    fs.writeFileSync(path.join(svcDir, "foo.json"), JSON.stringify(manifest, null, 2));
    const r2 = run(["check", "--json", "--services-dir", svcDir, "--repos-root", tmp]);
    assert.equal(r2.status, 0, r2.stdout);
    assert.equal(JSON.parse(r2.stdout).ok, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("plan：输出角色策略骨架与 shadow→enforce 切换步骤（不落库）", () => {
  const r = run(["plan", "--service", "erp", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const plan = JSON.parse(r.stdout);
  const erp = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/erp.json"), "utf8"));
  assert.equal(plan.service, "erp");
  // 2026-12-25 ERP 试点已切 enforce；plan 必须如实反映清单当前档位。
  assert.equal(plan.currentMode, erp.mode);
  assert.equal(erp.mode, "enforce");
  assert.equal(plan.actions.length, erp.actions.length);
  assert.ok(plan.policyTemplates.length > erp.actions.length);
  assert.equal(new Set(plan.policyTemplates.map((t) => t.id)).size, plan.policyTemplates.length);
  const admin = plan.policyTemplates.filter((t) => t.role === "admin");
  assert.equal(admin.length, erp.actions.length);
  assert.ok(admin.every((t) => typeof t.resource === "string" && Array.isArray(t.actions) && t.actions.length > 0));
  for (const t of plan.policyTemplates) assert.equal(validatePolicy(t).ok, true, `${t.id} 必须可直接 POST /api/rbac/policies`);
  assert.ok(plan.rollout.some((s) => s.includes("mode=shadow")));
  assert.ok(plan.rollout.some((s) => s.includes("enforce")));
});

test("domains：30 个领域全部登记，服务清单与领域状态一致", () => {
  const r = run(["domains", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.domains, 30);
  assert.equal(out.coveredSources, out.sourceDomains);
  assert.ok(out.byStatus["http-api"] >= 10);
  assert.ok(out.errors.length === 0, out.errors.join("\n"));
});

test("scaffold：创建 shadow 清单骨架，已存在不覆盖", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rbac-scaffold-"));
  try {
    const r = run(["scaffold", "--service", "billing", "--domain", "finance", "--kind", "external", "--owner", "finance", "--services-dir", tmp]);
    assert.equal(r.status, 0, r.stderr);
    const created = JSON.parse(fs.readFileSync(path.join(tmp, "billing.json"), "utf8"));
    assert.equal(created.schema, "rbac-service/v1");
    assert.equal(created.service, "billing");
    assert.equal(created.mode, "shadow");
    assert.equal(created.identity.require, true);
    assert.ok(created.actions.length >= 2);

    const again = run(["scaffold", "--service", "billing", "--services-dir", tmp]);
    assert.equal(again.status, 1);
    assert.match(again.stderr, /不覆盖/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("ERP 与三个垂直领域清单已处于 enforce 且强制可信身份", () => {
  for (const service of ["erp", "agriculture", "restaurant", "hotel", "shop-directory", "knowledge", "juchuang", "zhengxin", "shilun", "file-service", "ecommerce", "open-data-control", "edu-lti", "wanxing", "paper-trading", "lex", "wire"]) {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, `rbac/services/${service}.json`), "utf8"));
    assert.equal(manifest.mode, "enforce", `${service} 应为 enforce`);
    assert.equal(manifest.rollout.stage, "enforce", `${service} rollout.stage 应同步`);
    assert.equal(manifest.identity.require, true, `${service} 应要求可信身份`);
  }
});
