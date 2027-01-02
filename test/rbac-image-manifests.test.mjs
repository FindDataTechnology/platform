// ── RBAC 清单随运行时镜像发布：Dockerfile 白名单与资产契约 ────────────────────
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOCKERFILE = fs.readFileSync(path.join(ROOT, "Dockerfile"), "utf8");
const DOCKERFILE_FACET = fs.readFileSync(path.join(ROOT, "Dockerfile.facet"), "utf8");
const ONBOARDING_LIB_DEPS = ["rbac-service-manifest.js", "rbac-route-scan.js", "rbac-decision.js", "rbac-conditions.js", "ability-actions.js"];

function runtimeStageOf(source, label) {
  const at = source.indexOf(" AS runtime");
  assert.ok(at > 0, `${label} 应有 runtime 阶段`);
  return source.slice(at);
}

function assertRuntimeCopiesRbac(source, label) {
  const runtimeStage = runtimeStageOf(source, label);
  assert.match(
    runtimeStage,
    /^COPY\s+[^\n]*\/app\/rbac\s+(?:\.\/)?rbac\s*$/m,
    `${label} runtime 阶段必须显式 COPY --from=builder /app/rbac ./rbac；否则镜像内没有 rbac/services/*.json 与 domains.json`,
  );
  assert.doesNotMatch(
    runtimeStage,
    /^COPY\s+[^\n]*\/app\/rbac\/\s+(?:\.\/)?rbac\s*$/m,
    `${label} 应拷贝整个 /app/rbac，而不是只拷贝单个子目录`,
  );
}

// 按 Dockerfile / Dockerfile.facet runtime 阶段实际携带的文件，把仓库资产铺进临时
// 目录模拟 Pod 内 /app 布局（不含 web/public）：
//   platform：web/dist/domains.json（构建期 Vite 产出）+ site-plaza/capability-domains.json + facet/acp-chat.js
//   facet：facet/web/dist/domains.json（builder 强制 copy）+ site-plaza/capability-domains.json + facet/acp-chat.js
//   mounted：不铺任何内置 domains.json，只能靠 Pod 注入的 DOMAINS_CATALOG_FILE
function buildRuntimeTree(kind) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `rbac-runtime-${kind}-`));
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(dir, "lib"), { recursive: true });
  fs.mkdirSync(path.join(dir, "site-plaza"), { recursive: true });
  fs.mkdirSync(path.join(dir, "facet"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, "package.json"), path.join(dir, "package.json"));
  fs.copyFileSync(path.join(ROOT, "scripts/rbac-onboarding.mjs"), path.join(dir, "scripts/rbac-onboarding.mjs"));
  for (const file of ONBOARDING_LIB_DEPS) {
    fs.copyFileSync(path.join(ROOT, "lib", file), path.join(dir, "lib", file));
  }
  fs.cpSync(path.join(ROOT, "rbac"), path.join(dir, "rbac"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, "site-plaza/capability-domains.json"), path.join(dir, "site-plaza/capability-domains.json"));
  fs.copyFileSync(path.join(ROOT, "facet/acp-chat.js"), path.join(dir, "facet/acp-chat.js"));
  if (kind === "platform") {
    fs.mkdirSync(path.join(dir, "web/dist"), { recursive: true });
    fs.copyFileSync(path.join(ROOT, "web/public/domains.json"), path.join(dir, "web/dist/domains.json"));
  } else if (kind === "facet") {
    fs.mkdirSync(path.join(dir, "facet/web/dist"), { recursive: true });
    fs.copyFileSync(path.join(ROOT, "facet/web/public/domains.json"), path.join(dir, "facet/web/dist/domains.json"));
  }
  return dir;
}

function runOnboarding(cwd, args, envExtra = {}) {
  const env = { ...process.env, ...envExtra };
  if (!("DOMAINS_CATALOG_FILE" in envExtra)) delete env.DOMAINS_CATALOG_FILE;
  const r = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", ...args], { cwd, encoding: "utf8", env });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

test("runtime 阶段 COPY rbac/：Pod 内可复跑 rbac-onboarding 治理检查", () => {
  assertRuntimeCopiesRbac(DOCKERFILE, "Dockerfile");
});

test("facet 独立镜像 runtime 阶段同样 COPY rbac/", () => {
  assertRuntimeCopiesRbac(DOCKERFILE_FACET, "Dockerfile.facet");
});

test("rbac 资产自包含：服务清单、领域登记与接入源均可 JSON 解析", () => {
  const domains = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/domains.json"), "utf8"));
  assert.equal(domains.schema, "rbac-domains/v1");
  assert.ok(Array.isArray(domains.domains) && domains.domains.length >= 20);

  const sources = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/onboarding-sources.json"), "utf8"));
  assert.equal(sources.schema, "rbac-onboarding-sources/v1");

  const servicesDir = path.join(ROOT, "rbac/services");
  const manifests = fs.readdirSync(servicesDir).filter((f) => f.endsWith(".json"));
  assert.ok(manifests.length >= 20, `services=${manifests.length}`);
  for (const file of ["erp.json", "facet-host.json", "research.json", "zhesi.json", "acp-chat.json"]) {
    const manifest = JSON.parse(fs.readFileSync(path.join(servicesDir, file), "utf8"));
    assert.equal(manifest.schema, "rbac-service/v1");
    assert.ok(Array.isArray(manifest.actions) && manifest.actions.length > 0, `${file} actions 为空`);
  }
  const host = JSON.parse(fs.readFileSync(path.join(servicesDir, "facet-host.json"), "utf8"));
  assert.ok(host.actions.length >= 600, `facet-host actions=${host.actions.length}`);
});

test("runtime 阶段携带 Pod 内复跑 check/domains 的最小依赖闭包", () => {
  const platform = runtimeStageOf(DOCKERFILE, "Dockerfile");
  assert.match(platform, /^COPY\s+[^\n]*\/app\/scripts\s+(?:\.\/)?scripts\s*$/m);
  assert.match(platform, /^COPY\s+[^\n]*\/app\/lib\s+(?:\.\/)?lib\s*$/m);
  assert.match(platform, /^COPY\s+[^\n]*\/app\/package\.json[^\n]*\s\.\/$/m);
  assert.match(platform, /^COPY\s+[^\n]*\/app\/web\/dist\s+(?:\.\/)?web\/dist\s*$/m);
  assert.match(platform, /^COPY\s+[^\n]*capability-domains\.json[^\n]*\.\/site-plaza\/\s*$/m);

  const facet = runtimeStageOf(DOCKERFILE_FACET, "Dockerfile.facet");
  assert.match(facet, /^COPY\s+[^\n]*\/app\/scripts\s+(?:\.\/)?scripts\s*$/m);
  assert.match(facet, /^COPY\s+[^\n]*\/app\/lib\s+(?:\.\/)?lib\s*$/m);
  assert.match(facet, /^COPY\s+[^\n]*\/app\/package\.json[^\n]*\s\.\/$/m);
  assert.match(facet, /^COPY\s+[^\n]*\/app\/facet\s+(?:\.\/)?facet\s*$/m);
  assert.match(facet, /^COPY\s+[^\n]*capability-domains\.json[^\n]*\.\/site-plaza\/\s*$/m);
  assert.match(DOCKERFILE_FACET.slice(0, DOCKERFILE_FACET.indexOf(" AS runtime")), /cp facet\/web\/public\/domains\.json facet\/web\/dist\/domains\.json/);
});

test("runtime 镜像树（platform 布局）：无 web/public 时 Pod 内 domains 与全量 check 可复跑", () => {
  const dir = buildRuntimeTree("platform");
  try {
    const domains = runOnboarding(dir, ["domains", "--json"]);
    assert.equal(domains.status, 0, domains.stderr || domains.stdout);
    const domainsOut = JSON.parse(domains.stdout);
    assert.equal(domainsOut.ok, true);
    assert.equal(domainsOut.domains, 30);
    assert.equal(domainsOut.coveredSources, domainsOut.sourceDomains);
    assert.equal(domainsOut.errors.length, 0, domainsOut.errors.join("\n"));

    const check = runOnboarding(dir, ["check", "--json"]);
    assert.equal(check.status, 0, check.stderr || check.stdout);
    const checkOut = JSON.parse(check.stdout);
    assert.equal(checkOut.ok, true);
    assert.equal(checkOut.errors.length, 0, checkOut.errors.join("\n"));
    assert.ok(checkOut.services >= 22, `services=${checkOut.services}`);
    const hostManifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/facet-host.json"), "utf8"));
    const host = checkOut.rows.find((row) => row.service === "facet-host");
    assert.ok(host);
    assert.equal(host.actions, hostManifest.actions.length);
    const acp = checkOut.rows.find((row) => row.service === "acp-chat");
    assert.ok(acp?.scan, "镜像内 facet/acp-chat.js 在，acp-chat 的 repo=self 扫描应可执行");
    assert.equal(acp.scan.covered, acp.scan.routes);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runtime 镜像树（facet 布局）：无 web/public 且无 web/ 时 Pod 内 domains 与 check 可复跑", () => {
  const dir = buildRuntimeTree("facet");
  try {
    assert.equal(fs.existsSync(path.join(dir, "web/public/domains.json")), false);
    const domains = runOnboarding(dir, ["domains", "--json"]);
    assert.equal(domains.status, 0, domains.stderr || domains.stdout);
    const domainsOut = JSON.parse(domains.stdout);
    assert.equal(domainsOut.ok, true);
    assert.equal(domainsOut.domains, 30);
    assert.equal(domainsOut.errors.length, 0, domainsOut.errors.join("\n"));

    const check = runOnboarding(dir, ["check", "--service", "facet-host", "--json"]);
    assert.equal(check.status, 0, check.stderr || check.stdout);
    const checkOut = JSON.parse(check.stdout);
    assert.equal(checkOut.ok, true);
    assert.equal(checkOut.errors.length, 0, checkOut.errors.join("\n"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runtime 镜像树（DOMAINS_CATALOG_FILE 挂载）：无内置 domains 文件时 Pod 仍可复检领域登记", () => {
  const dir = buildRuntimeTree("mounted");
  const catalogDir = fs.mkdtempSync(path.join(os.tmpdir(), "rbac-domains-mount-"));
  try {
    const catalogFile = path.join(catalogDir, "domains.json");
    fs.copyFileSync(path.join(ROOT, "web/public/domains.json"), catalogFile);

    const without = runOnboarding(dir, ["domains", "--json"]);
    assert.equal(without.status, 1);
    assert.match(without.stdout, /领域来源文件不存在或不可解析/);

    const mounted = runOnboarding(dir, ["domains", "--json"], { DOMAINS_CATALOG_FILE: catalogFile });
    assert.equal(mounted.status, 0, mounted.stderr || mounted.stdout);
    const out = JSON.parse(mounted.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.domains, 30);
    assert.equal(out.coveredSources, out.sourceDomains);
    assert.equal(out.errors.length, 0, out.errors.join("\n"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(catalogDir, { recursive: true, force: true });
  }
});