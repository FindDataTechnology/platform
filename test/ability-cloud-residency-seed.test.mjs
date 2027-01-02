// 首批「云端真承担」声明（config/ability-cloud-residency/*.json）的回归门。
//
// 为什么要单测这批 JSON：它们是**对外承诺**——客户登录后在 /cloud-access/catalog 里
// 看到的每一条，都是"我方替你跑"的承诺。声明写错（服务面不自洽 / 工具名对不上云端
// 执行体的真实工具表 / 驻留档缺失）时，目录要么漏列、要么列出一条跑不起来的东西。
//
// 三道闸：
//   ① 两份声明都过 ability/1 与 ability-service/1 校验；
//   ② 真 publish 进临时注册库后，目录 count=2 / heavyCount=2，工具面与声明一致；
//   ③ 声明的工具名必须全部落在云端执行体（scripts/ability-worker.mjs）真的实现的工具表里
//      ——声明面与实现面各写一份清单，必须对得上，否则"承诺了但跑不起来"。
//
// Run: node --test test/ability-cloud-residency-seed.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { openFacetDatabase } from "../lib/facet-pg-store.js";
import { createAbilityStore } from "../lib/ability-store.js";
import { buildCloudCatalog, hostedVersionsFrom } from "../lib/ability-cloud-catalog.js";
import { validateAbilityManifest } from "../packages/facet-kernel/src/ability.js";
import { validateAbilityService } from "../packages/facet-kernel/src/ability-service.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_DIR = path.resolve(HERE, "../config/ability-cloud-residency");

/** 云端执行体（scripts/ability-worker.mjs）真实现的工具名。实现变了这里必须跟着改。 */
const WORKER_TOOLS = new Set(["echo", "describe", "count", "dataset.list", "dataset.query", "fail", "sleep"]);

function loadManifests() {
  return fs.readdirSync(CONFIG_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((file) => ({ file, manifest: JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, file), "utf8")) }));
}

function withStore(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ability-residency-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { db } = openFacetDatabase({ file: path.join(root, "packs.db"), label: "packs" });
  t.after(() => db.close?.());
  return createAbilityStore({ db });
}

test("首批声明自洽：ability/1 + ability-service/1 都过，且工具名落在云端执行体的真实工具表里", () => {
  const manifests = loadManifests();
  assert.equal(manifests.length, 2, "首批声明应为 2 条（云端执行通道 + 注册库查询）");
  for (const { file, manifest } of manifests) {
    const verdict = validateAbilityManifest(manifest);
    assert.equal(verdict.ok, true, `${file}: ${JSON.stringify(verdict.errors)}`);
    const service = validateAbilityService(manifest.service);
    assert.equal(service.ok, true, `${file}: ${JSON.stringify(service.errors)}`);
    assert.ok(manifest.hostProfile?.residency, `${file}: 缺驻留档就上不了目录`);
    for (const tool of manifest.service.tools) {
      assert.ok(WORKER_TOOLS.has(tool.name), `${file}: 工具 ${tool.name} 不在云端执行体的工具表里（承诺了但跑不起来）`);
    }
    // 数据面不许承诺导出原始行。
    if (manifest.service.resourceProfile === "data") {
      assert.equal(manifest.service.dataBoundary.exportMode, "results-only", `${file}: 数据面只能出结果`);
    }
  }
});

test("真 publish 后目录列得出来：count=2、heavyCount=2、工具面与声明一致", (t) => {
  const store = withStore(t);
  const manifests = loadManifests().map(({ manifest }) => manifest);
  for (const manifest of manifests) store.publish({ manifest, publishedBy: "test:residency-seed" });

  const catalog = buildCloudCatalog({ abilities: hostedVersionsFrom(store)(), hostProfileId: "test-host", now: Date.UTC(2027, 0, 2) });
  assert.equal(catalog.count, manifests.length);
  assert.equal(catalog.heavyCount, manifests.length, "两条都声明了服务面，都该是重件");
  assert.deepEqual(catalog.skipped, [], "首批声明不该出现在 skipped 里");

  const runner = catalog.abilities.find((e) => e.ability.id === "facet-cloud-runner");
  assert.equal(runner.serviceFace, "batch");
  assert.equal(runner.residency, "on-demand", "驻留取服务面声明的 on-demand");
  assert.deepEqual(runner.tools, ["count", "describe", "echo", "fail", "sleep"]);
  assert.equal(runner.eval.loginRequired, true, "重件面必须登录 + 设备身份，不能匿名");

  const dataset = catalog.abilities.find((e) => e.ability.id === "facet-registry-dataset");
  assert.equal(dataset.serviceFace, "data");
  assert.equal(dataset.dataBoundary, "results-only");
  assert.deepEqual(dataset.tools, ["dataset.list", "dataset.query"]);
});

test("重复发布同一份声明是幂等的（digest 一致即 unchanged），版本行不会被改写", (t) => {
  const store = withStore(t);
  const manifest = loadManifests().find(({ file }) => file === "facet-cloud-runner.json").manifest;
  const first = store.publish({ manifest, publishedBy: "test:residency-seed" });
  const second = store.publish({ manifest, publishedBy: "test:residency-seed" });
  assert.equal(first.unchanged, false);
  assert.equal(second.unchanged, true);
  assert.equal(second.digest, first.digest);
});
