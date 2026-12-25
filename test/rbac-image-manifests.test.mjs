// ── RBAC 清单随运行时镜像发布：Dockerfile 白名单与资产契约 ────────────────────
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOCKERFILE = fs.readFileSync(path.join(ROOT, "Dockerfile"), "utf8");
const DOCKERFILE_FACET = fs.readFileSync(path.join(ROOT, "Dockerfile.facet"), "utf8");

function assertRuntimeCopiesRbac(source, label) {
  const at = source.indexOf(" AS runtime");
  assert.ok(at > 0, `${label} 应有 runtime 阶段`);
  const runtimeStage = source.slice(at);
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