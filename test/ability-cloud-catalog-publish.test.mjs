// 客户上架 → 云端目录：一条最容易误解的链路（"上架成功 ≠ 云端承担"）。
//
// 这里用**真的** ability registry（better-sqlite3 临时库）跑真 publish，再用
// `hostedVersionsFrom` + `buildCloudCatalog` 组装目录——就是线上 facet 用的那两步。
// 三件事必须成立：
//   ① 声明了驻留档的能力上目录（重件还要被标成 heavy）；
//   ② 没声明驻留档的**不上**目录，且跳过原因是可读的（不是静默消失）；
//   ③ 服务面声明不自洽的不上目录（fail-closed），目录里不出现"承诺了但跑不起来"的东西。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { openFacetDatabase } from "../lib/facet-pg-store.js";
import { createAbilityStore } from "../lib/ability-store.js";
import { buildCloudCatalog, hostedVersionsFrom } from "../lib/ability-cloud-catalog.js";

function manifest(id, version, over = {}) {
  return {
    schema: "ability/1",
    id,
    name: id,
    description: `${id} 的说明`,
    version,
    skills: [{ name: "guide", content: `v${version}` }],
    ...over,
  };
}

function withStore(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ability-catalog-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { db } = openFacetDatabase({ file: path.join(root, "packs.db"), label: "packs" });
  t.after(() => db.close?.());
  return createAbilityStore({ db });
}

test("客户上架一份声明驻留档的 manifest → 云端目录看得见；没声明的只进 skipped", (t) => {
  const store = withStore(t);
  store.publish({
    manifest: manifest("device-farm", "1.0.0", {
      hostProfile: { residency: "cloud" },
      contract: { tools: [{ name: "screenshot" }, { name: "tap" }] },
    }),
    publishedBy: "u@x",
  });
  store.publish({ manifest: manifest("local-only", "1.0.0"), publishedBy: "u@x" });

  const listed = hostedVersionsFrom(store)();
  assert.equal(listed.length, 2, "注册表里两条都上架成功");

  const catalog = buildCloudCatalog({ abilities: listed, hostProfileId: "cloud-1", now: Date.UTC(2027, 0, 2) });
  assert.equal(catalog.count, 1, "只列云端真能承担的");
  assert.equal(catalog.abilities[0].ability.id, "device-farm");
  assert.equal(catalog.abilities[0].residency, "cloud");
  assert.deepEqual(catalog.abilities[0].tools, ["screenshot", "tap"]);
  assert.equal(catalog.abilities[0].heavy, false, "没声明服务面就不算重件");

  const skipped = catalog.skipped.find((s) => s.id === "local-only");
  assert.ok(skipped, "上架了但不在目录的能力必须留一条可读原因");
  assert.equal(skipped.code, "ability_residency_undeclared");
});

test("重件（声明服务面）被标成 heavy，客户能看出「本机装不下、但云端能调」", (t) => {
  const store = withStore(t);
  store.publish({
    manifest: manifest("phone-farm", "1.0.0", {
      hostProfile: { residency: "cloud" },
      service: {
        schema: "ability-service/1",
        resourceProfile: "device",
        endpoint: { name: "phone-farm", transport: "http" },
        auth: "device-identity",
        tools: [{ name: "run-scenario" }],
        residency: { mode: "on-demand", warm: "cold" },
        dataBoundary: { exportMode: "results-only" },
        metering: ["call", "duration"],
        degrade: { mode: "fail-closed" },
      },
    }),
    publishedBy: "u@x",
  });
  const catalog = buildCloudCatalog({ abilities: hostedVersionsFrom(store)(), hostProfileId: "cloud-1" });
  assert.equal(catalog.count, 1);
  const entry = catalog.abilities[0];
  assert.equal(entry.heavy, true);
  assert.equal(entry.serviceFace, "device");
  assert.deepEqual(entry.tools, ["run-scenario"], "服务面声明了工具就以服务面为准");
  assert.equal(entry.eval.loginRequired, true);
  assert.equal(catalog.heavyCount, 1);
});

test("服务面声明不自洽 → 不上目录，且原因里带具体错误码", (t) => {
  const store = withStore(t);
  // resourceProfile 缺失：服务面不可自洽声明。
  store.publish({
    manifest: manifest("broken-service", "1.0.0", {
      hostProfile: { residency: "cloud" },
      service: { auth: "login", tools: [{ name: "x" }] },
    }),
    publishedBy: "u@x",
  });
  const catalog = buildCloudCatalog({ abilities: hostedVersionsFrom(store)(), hostProfileId: "cloud-1" });
  assert.equal(catalog.count, 0, "承诺了但声明不自洽的东西不能进目录");
  const skipped = catalog.skipped[0];
  assert.equal(skipped.code, "ability_service_invalid");
  assert.ok(skipped.reason.length > 0);
});

test("稳定版优先：新版本走 pre 通道时，目录仍指稳定版", (t) => {
  const store = withStore(t);
  store.publish({ manifest: manifest("stable-first", "1.0.0", { hostProfile: { residency: "cloud" } }), publishedBy: "u@x" });
  store.publish({
    manifest: manifest("stable-first", "1.1.0", { hostProfile: { residency: "cloud" } }),
    publishedBy: "u@x",
    channel: "pre",
  });
  const listed = hostedVersionsFrom(store)();
  const catalog = buildCloudCatalog({ abilities: listed, hostProfileId: "cloud-1" });
  assert.equal(catalog.abilities[0].ability.version, "1.0.0", "云端承担的是承诺版，不是最新实验版");
});
