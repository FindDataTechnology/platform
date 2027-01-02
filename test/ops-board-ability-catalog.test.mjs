// ── 运维能力要能被看板引用：能力目录登记（us-ops-fleet-board A2）────────────
//
// 本机看板（builtin:fleet）的 widget 只认 ability op，而 <Workbench> 在渲染前会拿
// /api/ability-catalog 的 abilities 集合校验 widget.ability。能力没登记进目录时，
// 页面不是"没数据"，是直接报 ABILITY_NOT_IN_CATALOG、整块看板画不出来——这正是
// 第一版 builtin:fleet 上线时踩到的：服务端 spec 没问题（specErrors 空）、四个 op
// 也能直接 curl 通，但页面上写着 "ability tide-ops-capability is not in the catalog"。
//
// 这组断言盯住四件事：
//   1. tide-ops-capability 真在能力目录里（两份 domains.json 一致，别只改一份）；
//   2. 目录里的界面声明过 validateAbilityInterface（发布 fail-closed 的同一套）；
//   3. 看板 spec 的 widget op 全在能力声明里，且每个 op 都有 provider 真正实现；
//   4. 声明里的 ops 和 provider 清单对得上（不能声明了却没实现）。
//
// 为什么要求"两份一致"：facet/web/public/domains.json 是运行时读的那份，web/public
// 那份是同一快照的另一副本；只改一份会让本机跑起来、别处读不到（或反过来）。

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { validateAbilityInterface } from "../packages/facet-kernel/src/ability.js";
import { createOpsService, OPS_ABILITY } from "../lib/ops-service.js";
import { BOARD_WIDGETS } from "../lib/platform-board-spec.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CATALOG_FILES = ["facet/web/public/domains.json", "web/public/domains.json"].map((rel) => path.join(ROOT, rel));
const MANIFEST = path.join(ROOT, "docs/ability-portfolio/ability-manifests/tide-ops-capability.ability.json");

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

function catalogEntry(file) {
  const payload = readJson(file);
  const list = Array.isArray(payload.abilityCatalog) ? payload.abilityCatalog : [];
  return list.find((ability) => ability?.id === OPS_ABILITY) ?? null;
}

test("能力目录里有 tide-ops-capability，且两份 domains.json 的条目一字不差", () => {
  const entries = CATALOG_FILES.map(catalogEntry);
  for (let i = 0; i < CATALOG_FILES.length; i += 1) {
    assert.ok(entries[i], `${CATALOG_FILES[i]} 里没有 ${OPS_ABILITY}`);
  }
  assert.deepEqual(entries[0], entries[1], "两份 domains.json 的运维能力条目必须一致");
});

test("目录声明自带界面契约（surfaces/widgets/ops），且过 validateAbilityInterface", () => {
  const entry = catalogEntry(CATALOG_FILES[0]);
  assert.ok(Array.isArray(entry.surfaces) && entry.surfaces.includes("dashboard"), "运维能力要声明 dashboard 面");
  assert.ok(Array.isArray(entry.ops) && entry.ops.length > 0, "运维能力要声明 ops");
  assert.ok(Array.isArray(entry.widgets) && entry.widgets.length === 4, "运维能力要声明四块看板 widget");
  const res = validateAbilityInterface(entry);
  assert.equal(res.ok, true, `目录声明没通过校验：${res.errors.map((e) => e.code).join(",")}`);
});

test("看板 spec 的四个 widget op 都在能力声明里（声明与看板不能各说各话）", () => {
  const entry = catalogEntry(CATALOG_FILES[0]);
  const declared = new Set(entry.ops);
  const widgets = BOARD_WIDGETS["builtin:fleet"];
  const ops = widgets.map((widget) => widget.op).filter(Boolean);
  assert.deepEqual(ops.sort(), ["ops.board.machines", "ops.board.retired", "ops.board.signals", "ops.board.summary"]);
  for (const op of ops) {
    assert.ok(declared.has(op), `看板用了 ${op}，能力目录没声明`);
  }
});

test("能力声明里的每个 op 都有 provider 实现（不许只声明不实现）", () => {
  const entry = catalogEntry(CATALOG_FILES[0]);
  const service = createOpsService({ query: async () => ({ rows: [] }), now: () => 0 });
  const providers = service.providers();
  for (const op of entry.ops) {
    assert.equal(typeof providers[`${OPS_ABILITY}/${op}`], "function", `${op} 在目录里声明了，但没有 provider`);
  }
});

test("能力清单（manifest）与目录声明同源：id/ops/widgets 一致", () => {
  const manifest = readJson(MANIFEST);
  const entry = catalogEntry(CATALOG_FILES[0]);
  assert.equal(manifest.id, entry.id);
  assert.deepEqual(manifest.ops, entry.ops);
  assert.deepEqual(
    manifest.widgets.map((w) => w.op),
    entry.widgets.map((w) => w.op),
  );
  assert.deepEqual(manifest.surfaces, entry.surfaces);
});
