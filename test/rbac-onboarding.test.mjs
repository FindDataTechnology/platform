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
    assert.ok(out.errors.some((e) => e.includes("POST /api/foo/nuke") && e.includes("app/main.py")), out.errors.join("\n"));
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

test("check 负向 Express：新增未声明 PUT/DELETE 路由 → exit 1 并点名 METHOD path 与源文件，补声明转绿", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rbac-onboarding-express-"));
  try {
    const repo = path.join(tmp, "fake-web");
    const svcDir = path.join(tmp, "services");
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.mkdirSync(svcDir, { recursive: true });
    fs.writeFileSync(
      path.join(repo, "src/routes.js"),
      `router.get("/api/bar/items", h);\nrouter.post("/api/bar/items", h);\nrouter.put("/api/bar/items/:id", h);\nrouter.delete("/api/bar/items/:id", h);\n`,
    );
    const manifest = {
      schema: "rbac-service/v1",
      service: "bar",
      title: "Bar API",
      domain: "bar",
      kind: "internal",
      owner: "bar-team",
      mode: "shadow",
      rollout: { stage: "shadow", since: "2026-12-25", target: "enforce" },
      identity: { require: true },
      scan: { repo: "fake-web", files: ["src/routes.js"], framework: "express", prefix: "/api/bar" },
      actions: [
        { name: "items-list", title: "列表", kind: "read", method: "GET", path: "/api/bar/items" },
        { name: "items-create", title: "创建", kind: "create", method: "POST", path: "/api/bar/items" },
        { name: "items-update", title: "更新", kind: "update", method: "PUT", path: "/api/bar/items/:id" },
      ],
      roles: [{ id: "viewer", actions: ["items-list"] }],
    };
    fs.writeFileSync(path.join(svcDir, "bar.json"), JSON.stringify(manifest, null, 2));
    const r = run(["check", "--json", "--services-dir", svcDir, "--repos-root", tmp]);
    assert.equal(r.status, 1);
    const out = JSON.parse(r.stdout);
    assert.equal(out.ok, false);
    assert.ok(out.errors.some((e) => e.includes("DELETE /api/bar/items/:id") && e.includes("src/routes.js")), out.errors.join("\n"));
    assert.deepEqual(out.rows[0].scan.uncoveredWrites, ["DELETE /api/bar/items/:id"]);

    manifest.actions.push({ name: "items-delete", title: "删除", kind: "delete", method: "DELETE", path: "/api/bar/items/:id" });
    fs.writeFileSync(path.join(svcDir, "bar.json"), JSON.stringify(manifest, null, 2));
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

test("zhengxin 清单已纳入 solution-ops 运维只读面（sweep 源清单与动作同步，不漏路由）", () => {
  const sources = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/onboarding-sources.json"), "utf8"));
  const spec = sources.services.find((s) => s.service === "zhengxin");
  assert.ok(spec.files.includes("server/fd_zhengxin_api/solution_ops.py"), "onboarding-sources 应扫描 solution_ops.py");
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/zhengxin.json"), "utf8"));
  assert.deepEqual(manifest.scan.files, spec.files);
  const action = manifest.actions.find((a) => a.name === "get-api-solution-gov-politics-ops");
  assert.deepEqual({ method: action.method, path: action.path, kind: action.kind }, { method: "GET", path: "/api/solution/gov-politics/ops", kind: "read" });
  for (const roleId of ["viewer", "operator", "researcher", "card_editor", "card_reviewer"]) {
    const role = manifest.roles.find((r) => r.id === roleId);
    assert.ok(role.actions.includes("get-api-solution-gov-politics-ops"), `${roleId} 应含 solution-ops 只读动作`);
  }
});

test("check：合法清单的校验告警也计入汇总 warnings（内部系统 enforce 未配 scan 不静默丢失）", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rbac-onboarding-warn-"));
  try {
    const manifest = {
      schema: "rbac-service/v1",
      service: "inner-demo",
      title: "内部演示 API",
      domain: "demo",
      kind: "internal",
      owner: "demo-team",
      mode: "enforce",
      rollout: { stage: "enforce", since: "2026-12-25", target: "enforce" },
      identity: { require: true },
      actions: [{ name: "item-read", title: "读", kind: "read", method: "GET", path: "/api/demo/items" }],
      roles: [{ id: "viewer", actions: ["item-read"] }],
    };
    fs.writeFileSync(path.join(tmp, "inner-demo.json"), JSON.stringify(manifest, null, 2));
    const r = run(["check", "--json", "--services-dir", tmp]);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.warnings.length, 1);
    assert.match(out.warnings[0], /内部系统未配 scan/);
    assert.equal(out.rows[0].warnings.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("rbac-domain-sweep：复跑保留 enforce 模式与既有动作语义，只补新路由（APIRouter 前缀 / Express :id(*) 规范化）", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rbac-sweep-"));
  try {
    fs.mkdirSync(path.join(tmp, "repos/fake-py/api"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "repos/fake-express/src"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "services"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "repos/fake-py/api/app.py"),
      `router = APIRouter(
    prefix="/api/fake",
    tags=["fake"],
    dependencies=[Depends(require_user)],
)

@router.get("/items/{id}")
def get_item(id): pass

@router.post("/items")
def create_item(): pass

@router.delete("/items/{id}")
def delete_item(id): pass
`,
    );
    fs.writeFileSync(
      path.join(tmp, "repos/fake-express/src/index.js"),
      `app.get("/pages/:id(*)", h);
app.get("/things/:id", h);
app.post("/pages/:id(*)/publish", h);
`,
    );
    const existing = {
      schema: "rbac-service/v1",
      service: "fake-py",
      title: "Fake Py API",
      description: "desc",
      domain: "fake",
      kind: "external",
      owner: "team-fake",
      mode: "enforce",
      rollout: { stage: "enforce", since: "2026-12-26", target: "enforce" },
      identity: { require: true, audience: "fake-py" },
      upstream: { baseUrlEnv: "FAKE_API_URL", repo: "fake-py" },
      guard: { unmatched: "deny" },
      scan: { repo: "fake-py", files: ["api/app.py"], framework: "fastapi" },
      actions: [
        { name: "custom-read-item", title: "人工语义：读条目", kind: "read", method: "GET", path: "/api/fake/items/{id}" },
        { name: "custom-create-item", title: "人工语义：建条目", kind: "create", method: "POST", path: "/api/fake/items" },
      ],
      roles: [
        { id: "viewer", title: "只读", actions: ["custom-read-item"] },
        { id: "operator", title: "操作员", actions: ["custom-read-item", "custom-create-item"] },
      ],
    };
    fs.writeFileSync(path.join(tmp, "services/fake-py.json"), JSON.stringify(existing, null, 2));
    const sources = {
      services: [
        { service: "fake-py", title: "Fake Py API", description: "desc", domain: "fake", owner: "team-fake", baseUrlEnv: "FAKE_API_URL", repo: "fake-py", framework: "fastapi", files: ["api/app.py"] },
        { service: "fake-express", title: "Fake Express API", description: "desc2", domain: "fake", owner: "team-fake", baseUrlEnv: "FAKE_EXPRESS_URL", repo: "fake-express", framework: "express", files: ["src/index.js"] },
      ],
    };
    fs.writeFileSync(path.join(tmp, "sources.json"), JSON.stringify(sources, null, 2));
    const sweep = () =>
      spawnSync(
        process.execPath,
        [
          path.join(ROOT, "scripts/rbac-domain-sweep.mjs"),
          "--repos-root",
          path.join(tmp, "repos"),
          "--services-dir",
          path.join(tmp, "services"),
          "--sources-file",
          path.join(tmp, "sources.json"),
        ],
        { cwd: ROOT, encoding: "utf8" },
      );
    const r = sweep();
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const merged = JSON.parse(fs.readFileSync(path.join(tmp, "services/fake-py.json"), "utf8"));
    assert.equal(merged.mode, "enforce", "复跑不能把 enforce 降级回 shadow");
    assert.equal(merged.rollout.stage, "enforce");
    assert.equal(merged.identity.require, true);
    assert.equal(merged.upstream.baseUrlEnv, "FAKE_API_URL");
    const read = merged.actions.find((a) => a.method === "GET" && a.path === "/api/fake/items/{id}");
    assert.equal(read.name, "custom-read-item");
    assert.equal(read.title, "人工语义：读条目");
    const del = merged.actions.find((a) => a.method === "DELETE");
    assert.ok(del, "APIRouter 前缀应补全并新增 DELETE 动作");
    assert.equal(del.path, "/api/fake/items/{id}");
    const viewer = merged.roles.find((x) => x.id === "viewer");
    const operator = merged.roles.find((x) => x.id === "operator");
    assert.ok(viewer.actions.includes("custom-read-item"));
    assert.ok(!viewer.actions.includes(del.name));
    assert.ok(!operator.actions.includes(del.name));
    const firstText = fs.readFileSync(path.join(tmp, "services/fake-py.json"), "utf8");
    const r2 = sweep();
    assert.equal(r2.status, 0, r2.stderr || r2.stdout);
    assert.equal(fs.readFileSync(path.join(tmp, "services/fake-py.json"), "utf8"), firstText, "复跑应幂等");

    const exp = JSON.parse(fs.readFileSync(path.join(tmp, "services/fake-express.json"), "utf8"));
    assert.equal(exp.mode, "shadow");
    assert.ok(exp.actions.some((a) => a.method === "GET" && a.path === "/pages/{id}"));
    assert.ok(exp.actions.some((a) => a.method === "POST" && a.path === "/pages/{id}/publish"));
    assert.ok(exp.actions.some((a) => a.method === "GET" && a.path === "/things/:id"), "原有 :id 路径保持兼容");

    const check = run(["check", "--services-dir", path.join(tmp, "services"), "--repos-root", path.join(tmp, "repos")]);
    assert.equal(check.status, 0, check.stdout + check.stderr);
    assert.match(check.stdout, /RBAC_ONBOARDING_CHECK OK services=2 actions=\d+ errors=0 warnings=0/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("rbac-domain-sweep：--allow-missing-repos 仅告警跳过未检出的仓并保留现有清单，不阻断其余仓合并", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rbac-sweep-missing-"));
  try {
    fs.mkdirSync(path.join(tmp, "repos/fake/api"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "services"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "repos/fake/api/app.py"), '@app.get("/api/fake/items")\ndef list(): pass\n');
    const ghost = JSON.stringify({ service: "ghost", mode: "shadow" }, null, 2);
    fs.writeFileSync(path.join(tmp, "services/ghost.json"), ghost);
    fs.writeFileSync(
      path.join(tmp, "sources.json"),
      JSON.stringify({
        services: [
          { service: "fake", title: "Fake", description: "d", domain: "fake", owner: "t", baseUrlEnv: "FAKE_URL", repo: "fake", framework: "fastapi", files: ["api/app.py"] },
          { service: "ghost", title: "Ghost", description: "d", domain: "fake", owner: "t", baseUrlEnv: "GHOST_URL", repo: "ghost", framework: "fastapi", files: ["api/app.py"] },
        ],
      }),
    );
    const sweep = (extra) =>
      spawnSync(
        process.execPath,
        [
          path.join(ROOT, "scripts/rbac-domain-sweep.mjs"),
          "--repos-root",
          path.join(tmp, "repos"),
          "--services-dir",
          path.join(tmp, "services"),
          "--sources-file",
          path.join(tmp, "sources.json"),
          ...extra,
        ],
        { cwd: ROOT, encoding: "utf8" },
      );
    const strict = sweep([]);
    assert.equal(strict.status, 1, "缺省遇到未检出的仓必须失败，不能静默漏掉领域");
    assert.match(strict.stderr, /ghost.*仓不存在/);
    const relaxed = sweep(["--allow-missing-repos"]);
    assert.equal(relaxed.status, 0, relaxed.stderr || relaxed.stdout);
    assert.match(relaxed.stderr, /ghost.*保留现有清单/);
    assert.equal(fs.readFileSync(path.join(tmp, "services/ghost.json"), "utf8"), ghost, "缺仓时现有清单原样保留");
    assert.ok(fs.existsSync(path.join(tmp, "services/fake.json")), "其余仓照常合并");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
