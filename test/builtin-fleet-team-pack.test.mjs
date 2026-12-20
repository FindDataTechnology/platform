// 自带团队包（主理人团队）必须「装得上、点得亮」。
//
// 这一组用例守的是那条被漏掉的路：manifest 校验通过 ≠ 团队能建。团队包的岗位是
// 人设，`POST /api/fleets/from-template` 按 presetId 去 live catalog 里解析，
// 所以必须走 installPack 同一条安装链；只 upsert 安装行会得到一个全员空缺（
// degraded）的团队页。红绿对照：把 ensureBuiltinFleetPacks 换回
// refreshBuiltinPacks 的纯 upsert，第 2 例立刻红（installPack 未被调用）。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BUILTIN_FLEET_PACK_IDS,
  ensureBuiltinFleetPacks,
} from "../server/builtin-fleet-pack-bootstrap.js";
import { validatePackManifest } from "../lib/pack-manifest.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PACK_ID = "facet-steward-team";

function fakeDb({ installed = {}, prefs = {} } = {}) {
  const rows = new Map(Object.entries(installed));
  const prefsMap = new Map(Object.entries(prefs));
  return {
    rows,
    getPreference: (k) => prefsMap.get(k),
    getInstalledPack: (id) => rows.get(id) ?? null,
  };
}

function appDirWith(manifest) {
  const dir = mkdtempSync(path.join(tmpdir(), "builtin-team-pack-"));
  mkdirSync(path.join(dir, "packs", PACK_ID), { recursive: true });
  writeFileSync(path.join(dir, "packs", PACK_ID, "manifest.json"), JSON.stringify(manifest, null, 2));
  return dir;
}

const shippedManifest = JSON.parse(
  readFileSync(path.join(ROOT, "packs", PACK_ID, "manifest.json"), "utf8"),
);
const seed = JSON.parse(
  readFileSync(path.join(ROOT, "docs", "fleet-templates", `${PACK_ID}.seed.json`), "utf8"),
);

test("镜像里的团队包清单合法，且五个岗位都有对应人设", () => {
  assert.deepEqual(validatePackManifest(shippedManifest), []);
  assert.equal(shippedManifest.id, PACK_ID);
  assert.ok(shippedManifest.fleet, "团队包必须带 fleet 段，否则 from-template 直接 400");
  const presets = [...new Set(shippedManifest.fleet.members.map((m) => m.target.presetId))];
  assert.deepEqual(presets.sort(), ["planner", "scout", "scribe", "steward", "strategist"]);
  const agentIds = new Set((shippedManifest.agents ?? []).map((a) => a.id));
  for (const preset of presets) {
    assert.ok(agentIds.has(preset), `fleet 引用的岗位 '${preset}' 没有落在 manifest.agents 里`);
  }
  for (const m of shippedManifest.fleet.members) {
    assert.equal(m.target.packId, "{{PACK_ID}}", "岗位必须绑定到本包，占位由 provisioner 代入");
  }
});

test("团队包由镜像自带：不允许只在市场/展示层存在", () => {
  assert.ok(BUILTIN_FLEET_PACK_IDS.includes(PACK_ID));
});

test("种子文件与包清单不许各写一份（fleet/agents 必须一致）", () => {
  assert.deepEqual(shippedManifest.fleet, seed.fleet);
  assert.deepEqual(shippedManifest.agents, seed.agents);
});

test("未安装时走 installPack 真安装链，并记成 builtin 来源", async () => {
  const db = fakeDb();
  const calls = [];
  const out = await ensureBuiltinFleetPacks({
    db,
    appDir: appDirWith(shippedManifest),
    installPack: async (args) => {
      calls.push(args);
      return { installed: { packId: args.packId } };
    },
    log: () => {},
  });
  assert.deepEqual(out.installed, [PACK_ID]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].packId, PACK_ID);
  assert.equal(calls[0].source, "builtin");
  assert.equal(calls[0].version, 1);
  assert.ok(calls[0].manifest.fleet, "安装链必须拿到带 fleet 的清单");
});

test("卸载墓碑优先：装过又卸掉的包不会被下次启动装回来", async () => {
  const db = fakeDb({ prefs: { [`bootstrap.removed.${PACK_ID}`]: true } });
  let called = 0;
  const out = await ensureBuiltinFleetPacks({
    db,
    appDir: appDirWith(shippedManifest),
    installPack: async () => {
      called += 1;
    },
    log: () => {},
  });
  assert.equal(called, 0);
  assert.deepEqual(out.skipped, [[PACK_ID, "tombstone"]]);
});

test("清单未变则不重装（重启不打搅已建好的团队）", async () => {
  const db = fakeDb({
    installed: { [PACK_ID]: { packId: PACK_ID, version: 1, manifest: shippedManifest, source: "builtin" } },
  });
  let called = 0;
  const out = await ensureBuiltinFleetPacks({
    db,
    appDir: appDirWith(shippedManifest),
    installPack: async () => {
      called += 1;
    },
    log: () => {},
  });
  assert.equal(called, 0);
  assert.deepEqual(out.skipped, [[PACK_ID, "unchanged"]]);
});

test("别的路径装的同名包不改写", async () => {
  const db = fakeDb({
    installed: { [PACK_ID]: { packId: PACK_ID, version: 1, manifest: { name: "x" }, source: "market" } },
  });
  let called = 0;
  const out = await ensureBuiltinFleetPacks({
    db,
    appDir: appDirWith(shippedManifest),
    installPack: async () => {
      called += 1;
    },
    log: () => {},
  });
  assert.equal(called, 0);
  assert.deepEqual(out.skipped, [[PACK_ID, "foreign-source:market"]]);
});

test("安装失败只记日志，不拦启动", async () => {
  const db = fakeDb();
  const out = await ensureBuiltinFleetPacks({
    db,
    appDir: appDirWith(shippedManifest),
    installPack: async () => {
      throw new Error("boom");
    },
    log: () => {},
  });
  assert.deepEqual(out.skipped, [[PACK_ID, "error"]]);
});

test("前端门（packGuides 的 STARTER_TEAMS）指向同一个 packId", () => {
  const guides = readFileSync(path.join(ROOT, "web", "src", "lib", "packGuides.ts"), "utf8");
  assert.ok(guides.includes(`packId: "${PACK_ID}"`), "STARTER_TEAMS 应把主理人团队指向镜像自带的同一条包");
  assert.ok(guides.includes(`${PACK_ID}.seed.json`));
});
