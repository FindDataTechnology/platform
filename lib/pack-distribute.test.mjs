import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyFdPagesPublication,
  buildDistributionPlan,
  buildPackDistributionBundle,
  normalizePackManifest,
  parseDistributionTargets,
  sanitizeBundlePath,
} from "./pack-distribute.js";

function fixtureManifest(over = {}) {
  return {
    name: "测试 Pack",
    version: "1.2.3",
    description: "一个用于验证 pack.distribute 的测试 pack。",
    category: "facet",
    tags: ["测试", "分发"],
    outcomes: [{ title: "可独立打开", detail: "分发页不依赖 FACET 服务" }],
    skills: [
      { name: "demo-skill", description: "演示技能", content: "# 演示技能\n\n按步骤执行。" },
    ],
    dashboards: [
      {
        id: "demo-board",
        title: "演示看板",
        entry: "web/index.html",
        files: {
          "web/index.html": "<!doctype html><title>board</title>",
          "web/app.js": "console.log('board')",
        },
      },
    ],
    ...over,
  };
}

test("parseDistributionTargets defaults and validates", () => {
  const defaults = parseDistributionTargets();
  assert.deepEqual(defaults, ["workbuddy", "codex", "claude-code", "doubao", "wechat", "feishu"]);
  assert.deepEqual(parseDistributionTargets("workbuddy,fd-pages,workbuddy"), ["workbuddy", "fd-pages"]);
  assert.throws(() => parseDistributionTargets("unknown-target"), /unknown distribution target/);
});

test("normalizePackManifest keeps explicit pack id and builds market/share urls", () => {
  const pack = normalizePackManifest(fixtureManifest(), {
    packId: "pack-demo-123",
    baseUrl: "https://facet.example.test/",
    publicUrl: "https://share.example.test/pack-demo/",
  });
  assert.equal(pack.id, "pack-demo-123");
  assert.equal(pack.packUrl, "https://facet.example.test/#/packs/pack-demo-123");
  assert.equal(pack.shareUrl, "https://share.example.test/pack-demo/");
  assert.equal(pack.counts.skills, 1);
  assert.equal(pack.counts.dashboards, 1);
});

test("buildDistributionPlan marks targets ready and does not claim published", () => {
  const plan = buildDistributionPlan(fixtureManifest(), {
    packId: "pack-demo-123",
    targets: ["workbuddy", "doubao", "fd-pages"],
    publicUrl: "https://share.example.test/pack-demo.html",
    now: "2027-01-01T00:00:00.000Z",
  });
  assert.equal(plan.schema, "pack-distribution-plan/1");
  assert.equal(plan.ability.id, "pack.distribute");
  assert.equal(plan.share.publicUrl, "https://share.example.test/pack-demo.html");
  assert.equal(plan.targets.length, 3);
  const workbuddy = plan.targets.find((t) => t.id === "workbuddy");
  assert.equal(workbuddy.mode, "semi-auto");
  assert.equal(workbuddy.status, "ready");
  assert.match(workbuddy.installCommand, /facet install pack-demo-123 --target workbuddy --write-mcp/);
  const doubao = plan.targets.find((t) => t.id === "doubao");
  assert.equal(doubao.installCommand, null);
  assert.equal(doubao.mode, "manual");
  const fdPages = plan.targets.find((t) => t.id === "fd-pages");
  assert.equal(fdPages.mode, "auto");
  assert.equal(fdPages.status, "ready");
  assert.match(fdPages.steps.join("\n"), /--publish fd-pages/);
});

test("applyFdPagesPublication only marks fd-pages published with a real returned URL", () => {
  const plan = buildDistributionPlan(fixtureManifest(), {
    packId: "pack-demo-123",
    targets: ["workbuddy", "fd-pages"],
    now: "2027-01-01T00:00:00.000Z",
  });
  assert.throws(() => applyFdPagesPublication(plan, {}), /requires publicUrl/);
  const published = applyFdPagesPublication(plan, {
    siteId: "sit_demo",
    shareId: "sh_demo",
    slug: "demo",
    publicUrl: "https://pages.example.test/p/demo/",
    version: 2,
    publishedAt: "2027-01-01T01:00:00.000Z",
  });
  assert.equal(published.share.publicUrl, "https://pages.example.test/p/demo/");
  assert.equal(published.share.shareUrl, "https://pages.example.test/p/demo/");
  assert.equal(published.publish.siteId, "sit_demo");
  assert.equal(published.publish.qrUrl, "https://pages.example.test/p/demo/qr.svg");
  const fd = published.targets.find((t) => t.id === "fd-pages");
  assert.equal(fd.status, "published");
  assert.equal(fd.version, 2);
  assert.equal(published.targets.find((t) => t.id === "workbuddy").status, "ready");
});

test("buildPackDistributionBundle emits landing page, dashboard, target docs, QR and release plan", async () => {
  const bundle = await buildPackDistributionBundle({
    manifest: fixtureManifest(),
    packId: "pack-demo-123",
    targets: ["workbuddy", "codex", "doubao", "wechat"],
    publicUrl: "https://share.example.test/pack-demo.html",
    now: "2027-01-01T00:00:00.000Z",
  });
  const { files, plan, releaseJson } = bundle;
  for (const rel of [
    "index.html",
    "README.md",
    "share-copy.md",
    "qr.svg",
    "targets/workbuddy.md",
    "targets/codex.md",
    "targets/doubao.md",
    "targets/doubao-workbench.md",
    "targets/doubao/skills/demo-skill/SKILL.md",
    "targets/wechat.md",
    "dashboard/demo-board/web/index.html",
    "dashboard/demo-board/web/app.js",
  ]) {
    assert.ok(files[rel], `missing ${rel}`);
  }
  assert.match(files["index.html"], /测试 Pack/);
  assert.match(files["index.html"], /data-target="workbuddy"/);
  assert.match(files["index.html"], /npx @finddatatechnology\/facet install pack-demo-123 --target workbuddy --write-mcp/);
  assert.match(files["index.html"], /data:image\/svg\+xml;base64,/);
  assert.match(files["targets/workbuddy.md"], /未调用平台私有接口/);
  assert.match(files["share-copy.md"], /https:\/\/share\.example\.test\/pack-demo\.html/);
  assert.match(files["qr.svg"], /<svg/);
  assert.equal(plan.share.qrPath, "qr.svg");
  assert.equal(plan.pack.dashboards[0].bundleEntry, "dashboard/demo-board/web/index.html");
  assert.ok(plan.artifacts.some((a) => a.path === "index.html" && a.sha256.length === 64));
  assert.ok(!plan.artifacts.some((a) => a.path === "release.json"));
  assert.doesNotThrow(() => JSON.parse(releaseJson));
  const parsed = JSON.parse(releaseJson);
  assert.equal(parsed.share.shareUrl, "https://share.example.test/pack-demo.html");
});

test("bundle without public url omits QR when there is no pack url, and uses pack url as fallback otherwise", async () => {
  let bundle = await buildPackDistributionBundle({
    manifest: fixtureManifest(),
    targets: ["workbuddy"],
  });
  assert.equal(bundle.files["qr.svg"], undefined);
  assert.equal(bundle.plan.share.qrPath, null);
  assert.match(bundle.files["index.html"], /--public-url/);

  bundle = await buildPackDistributionBundle({
    manifest: fixtureManifest(),
    packId: "pack-demo-123",
    targets: ["workbuddy"],
  });
  assert.equal(bundle.plan.share.publicUrl, null);
  assert.equal(bundle.plan.share.shareUrl, "https://facet.finddatatech.cloud/#/packs/pack-demo-123");
  assert.match(bundle.files["qr.svg"], /<svg/);
});

test("bundle refuses dashboard file paths that escape the output directory", async () => {
  const malicious = fixtureManifest({
    dashboards: [{ id: "bad", entry: "index.html", files: { "../../etc/passwd": "nope" } }],
  });
  await assert.rejects(() => buildPackDistributionBundle({ manifest: malicious, packId: "p1", targets: ["workbuddy"] }), /unsafe bundle path/);
  assert.throws(() => sanitizeBundlePath("/absolute"), /unsafe bundle path/);
  assert.throws(() => sanitizeBundlePath("a/../../b"), /unsafe bundle path/);
});

test("bundle is deterministic and renders a self-contained mobile viewport page", async () => {
  const input = {
    manifest: fixtureManifest(),
    packId: "pack-demo-123",
    targets: ["workbuddy", "doubao"],
    publicUrl: "https://share.example.test/pack-demo.html",
    now: "2027-01-01T00:00:00.000Z",
  };
  const a = await buildPackDistributionBundle(input);
  const b = await buildPackDistributionBundle(input);
  assert.deepEqual(a.files, b.files);
  assert.equal(a.releaseJson, b.releaseJson);
  const html = a.files["index.html"];
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.match(html, /@media \(max-width:640px\)/);
  assert.doesNotMatch(html, /<script[^>]+src=/);
  assert.doesNotMatch(html, /<link[^>]+rel="stylesheet"/);
});

test("blueprint, change, ability and verification docs are present and linked", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
  const blueprint = read("product-blueprints/pack-distribution.yaml");
  const proposalPath = path.join(root, "openspec/changes/pack-distribution-ability/proposal.md");
  const ability = JSON.parse(read("abilities/pack-distribute/pack.distribute.json"));
  const binding = read("verification/bindings/pack-distribution.yaml");
  const design = read("docs/pack-distribution.md");

  assert.match(blueprint, /us-pack-distribute-plan/);
  assert.match(blueprint, /us-pack-distribute-bundle/);
  assert.match(blueprint, /us-pack-distribute-iterate/);
  // 公开快照整体排除 openspec/changes/（EXCLUDE_PREFIXES）：有归档时对账，
  // 快照里跳过这一条（蓝图/能力/绑定/设计文档仍在，断言不放水）。
  if (fs.existsSync(proposalPath)) {
    assert.match(fs.readFileSync(proposalPath, "utf8"), /pack-distribution-ability/);
  }
  assert.equal(ability.id, "pack.distribute");
  assert.deepEqual(ability.contract.verifiers, ["lib/pack-distribute.test.mjs", "lib/pack-distribution-release-store.test.mjs", "facet/cli/distribute-commands.test.mjs", "facet/pack-distribution-routes.test.mjs", "facet/pack-distribution-ui.test.mjs"]);
  assert.match(binding, /story: us-pack-distribute-plan/);
  assert.match(binding, /story: us-pack-distribute-bundle/);
  assert.match(design, /后续路线/);
});
