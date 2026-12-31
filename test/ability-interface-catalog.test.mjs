// ability 界面声明进公开目录（bind-ability-to-dashboard · us-ability-interface-decl）
//
// domains.json 的 abilityCatalog 里 ≥12 条带 ops/surfaces/widgets/actions，
// /api/ability-catalog 的 abilities[] 把它们原样透出（没声明的 ability 一个
// 字段都不多），summary 里报 abilities_with_interface。

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildAbilityCatalog, hydrateDomainsPayload } from "../facet/domain-abilities.js";
import {
  ABILITY_GATES,
  ABILITY_SURFACES,
  ABILITY_WIDGET_TYPES,
  validateAbilityInterface,
} from "../packages/facet-kernel/src/ability.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOMAINS_FILE = path.join(ROOT, "facet/web/public/domains.json");

function loadRaw(file = DOMAINS_FILE) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function buildCatalog(raw = loadRaw(), { canonical = true } = {}) {
  const domains = hydrateDomainsPayload(raw);
  if (!canonical) return buildAbilityCatalog(domains, new Map(), new Date());
  return buildAbilityCatalog(domains, new Map(), new Date(), {
    abilityCatalog: raw.abilityCatalog,
    domainBindings: raw.domainBindings,
  });
}

test("ability catalog: ≥12 条 ability 带界面声明，summary 报 abilities_with_interface", () => {
  const raw = loadRaw();
  const declared = (raw.abilityCatalog ?? []).filter((a) => a?.surfaces || a?.widgets || a?.actions || a?.ops);
  assert.ok(declared.length >= 12, `至少 12 条 ability 声明界面，现在 ${declared.length}`);

  for (const { canonical } of [{ canonical: true }, { canonical: false }]) {
    const catalog = buildCatalog(raw, { canonical });
    assert.ok(catalog.summary.abilities_with_interface >= 12);
    assert.equal(catalog.summary.abilities_with_interface, declared.length);
    const projected = catalog.abilities.filter((a) => Array.isArray(a.surfaces));
    assert.equal(projected.length, declared.length);
    // 每种声明都经 validateAbilityInterface 校验通过（发布 fail-closed 的同一套）
    for (const a of catalog.abilities) {
      if (!a.surfaces && !a.widgets && !a.actions && !a.ops) continue;
      const res = validateAbilityInterface(a);
      assert.equal(res.ok, true, `${a.id}: ${res.errors.map((e) => e.code).join(",")}`);
    }
  }
});

test("ability catalog: 合法声明原样透出（surfaces/ops/widgets/actions），未声明的 ability 不多字段", () => {
  const catalog = buildCatalog();
  const byId = new Map(catalog.abilities.map((a) => [a.id, a]));

  const board = byId.get("info-source-dashboard");
  assert.ok(board, "info-source-dashboard 必须在目录里");
  assert.deepEqual(board.surfaces, ["dashboard", "entry"]);
  assert.deepEqual(board.ops, ["info-source.summary", "info-source.recent", "info-source.coverage"]);
  assert.equal(board.widgets.length, 3);
  assert.deepEqual(board.widgets[0], {
    op: "info-source.summary",
    type: "metric",
    gate: "dashboard.read",
    title: "信息源总数",
    // 5e9dc6b29d 给 59 个界面出口 widget 补了 title_i18n（五语标题）；投影原样透出，
    // 这条断言写在 title_i18n 之前，补上当前形状（标题多语言不是新字段的语义变更）。
    title_i18n: {
      en: "Total sources",
      es: "Fuentes totales",
      fr: "Sources totales",
      ja: "情報源の総数",
    },
  });
  assert.deepEqual(board.actions, ["info-source.summary"]);

  // 每条 widget 的 op 都落在该 ability 的 ops[] 里，gate 都在枚举里，type 都在 8 类里
  for (const a of catalog.abilities) {
    if (!Array.isArray(a.widgets)) continue;
    for (const w of a.widgets) {
      assert.ok(a.ops?.includes(w.op), `${a.id} 的 widget op ${w.op} 未在其 ops[] 声明`);
      assert.ok(ABILITY_WIDGET_TYPES.includes(w.type), `${a.id} widget type ${w.type} 不在枚举里`);
      if (w.gate !== undefined) assert.ok(ABILITY_GATES.includes(w.gate), `${a.id} gate ${w.gate} 不在枚举里`);
    }
    for (const s of a.surfaces ?? []) {
      assert.ok(ABILITY_SURFACES.includes(s), `${a.id} surface ${s} 不在枚举里`);
    }
    for (const act of a.actions ?? []) {
      assert.ok(a.ops?.includes(act), `${a.id} 的 action ${act} 未在其 ops[] 声明`);
    }
  }

  // 未声明界面的 ability 不凭空长出这些字段
  const plain = byId.get("contract-review");
  assert.ok(plain);
  for (const key of ["surfaces", "widgets", "actions", "ops"]) {
    assert.equal(key in plain, false, `contract-review 不该有 ${key}`);
  }
});

test("ability catalog: 两份 domains.json 同步（facet/web/public 与 web/public 一致）", () => {
  const a = fs.readFileSync(path.join(ROOT, "facet/web/public/domains.json"), "utf8");
  const b = fs.readFileSync(path.join(ROOT, "web/public/domains.json"), "utf8");
  assert.equal(b, a, "两份 domains.json 必须字节一致");

  // 声明里的 op 命名规则：`<名字>.<动作>`，不允许空串
  const raw = loadRaw();
  for (const ability of raw.abilityCatalog ?? []) {
    for (const op of ability.ops ?? []) {
      assert.match(op, /^[a-z0-9-]+\.[a-z0-9.-]+$/i, `${ability.id} op 命名不合规：${op}`);
    }
  }
});
