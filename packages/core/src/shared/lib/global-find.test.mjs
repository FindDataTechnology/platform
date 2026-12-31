// 全局检索索引与检索打分的纯逻辑单测。
// 锁住四件事：
//   1. 索引把五类对象归一，href 按 host 面（facet hash / 壹座 router）出；
//   2. 检索是「每词必中」的 AND 语义，短词不会把整库拉出来；
//   3. 分组顺序固定（能力 → 包 → 领域 → 看板 → 入口），且每组限额；
//   4. 空查询给入口清单，不是「没结果」——命令面板空态也要可用。
//
// Run: node --test packages/core/src/shared/lib/global-find.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

const { buildFindIndex, searchFindIndex, flattenFindGroups, FIND_KIND_ORDER } = await import(
  "./global-find.ts"
);

const abilities = [
  {
    id: "legal-research",
    label: "法条检索",
    label_en: "Statute research",
    description: "检索现行法律法规与司法解释",
    domainId: "legal",
    domainLabel: "法律",
    packId: "pack-legal",
    pack: "法律工作台",
    skills: ["legal-research-skill"],
  },
  {
    id: "model-train",
    label: "模型训练",
    domainId: "ai",
    domainLabel: "人工智能",
    packId: "pack-ai",
    pack: "模型训练工作台",
  },
];

const packs = [
  { id: "pack-legal", name: "法律工作台", description: "合同、诉讼、合规", tags: ["legal"] },
  { id: "pack-ai", name: "模型训练工作台", description: "训练数据与评测", tags: ["ai"] },
];

const domains = [{ id: "legal", label: "法律", label_en: "Legal" }];
const boards = [{ key: "pack:pack-legal", title: "法务看板", packId: "pack-legal" }];
const nav = [{ id: "abilities", label: "能力", href: "#/abilities" }];

function index(surface = "facet") {
  return buildFindIndex({ surface, locale: "zh-CN", abilities, packs, domains, boards, nav });
}

test("index: 五类对象都进索引，且 kind 顺序与 FIND_KIND_ORDER 一致", () => {
  const docs = index();
  assert.equal(docs.length, 7);
  const kinds = [...new Set(docs.map((d) => d.kind))];
  for (const k of kinds) assert.ok(FIND_KIND_ORDER.includes(k));
  assert.equal(docs.find((d) => d.kind === "ability").keywords.includes("legal-research"), true);
});

test("index: href 按面板所在的 host 面出（facet 走 hash，壹座走 router）", () => {
  const facet = index("facet");
  assert.equal(facet.find((d) => d.id === "legal-research").href, "#/abilities/legal-research");
  assert.equal(facet.find((d) => d.kind === "domain").href, "#/domains/legal");
  assert.equal(facet.find((d) => d.kind === "board").href, "#/dashboards/pack%3Apack-legal");
  const app = index("app");
  assert.equal(app.find((d) => d.id === "legal-research").href, "/abilities/legal-research");
  assert.equal(app.find((d) => d.kind === "pack").href, "/agents/pack-legal");
});

test("index: 标签按当前语言解析，英文面拿到 label_en 而不是中文底盘", () => {
  const en = buildFindIndex({
    surface: "facet",
    locale: "en",
    abilities: [abilities[0]],
    domains,
    packs: [],
    boards: [],
    nav: [],
  });
  assert.equal(en.find((d) => d.kind === "ability").label, "Statute research");
  assert.equal(en.find((d) => d.kind === "domain").label, "Legal");
});

test("search: 多词是 AND，命中不了就整条不出现", () => {
  const docs = index();
  const hit = searchFindIndex(docs, "legal 检索");
  assert.equal(hit.groups.length, 1);
  assert.equal(hit.groups[0].kind, "ability");
  assert.deepEqual(hit.groups[0].hits.map((h) => h.doc.id), ["legal-research"]);
  // 「legal 不存在的词」不该因为 legal 命中了就返回。
  assert.equal(searchFindIndex(docs, "legal zzz").total, 0);
});

test("search: 分组顺序固定为 能力 → 包 → 领域 → 看板 → 入口", () => {
  const docs = index();
  const { groups } = searchFindIndex(docs, "工作台");
  assert.deepEqual(groups.map((g) => g.kind), ["ability", "pack"]);
  assert.deepEqual(flattenFindGroups(groups).map((h) => h.doc.kind), ["ability", "ability", "pack", "pack"]);
});

test("search: 精确 id 优先于同词的模糊命中", () => {
  const docs = index();
  const hits = searchFindIndex(docs, "legal-research").groups[0].hits;
  assert.equal(hits[0].doc.id, "legal-research");
});

test("search: 每组限额生效，且 total 是返回条数而不是库大小", () => {
  const many = buildFindIndex({
    surface: "facet",
    locale: "zh-CN",
    abilities: Array.from({ length: 20 }, (_, i) => ({
      id: `a-${i}`,
      label: `能力 ${i}`,
      domainId: "d",
      domainLabel: "域",
    })),
    domains: [],
    packs: [],
    boards: [],
    nav: [],
  });
  const { groups, total } = searchFindIndex(many, "能力", { limitPerKind: 6 });
  assert.equal(groups[0].hits.length, 6);
  assert.equal(total, 6);
});

test("search: 空查询给入口清单，不给「没结果」", () => {
  const docs = index();
  const { groups, total } = searchFindIndex(docs, "   ");
  assert.equal(total, 1);
  assert.equal(groups[0].kind, "nav");
  assert.equal(groups[0].hits[0].doc.href, "#/abilities");
});

test("index: 任一类数据缺失都不影响其它类（各自降级）", () => {
  const onlyNav = buildFindIndex({ surface: "facet", locale: "zh-CN", nav });
  assert.equal(onlyNav.length, 1);
  const onlyAbilities = buildFindIndex({ surface: "facet", locale: "zh-CN", abilities, packs: null, boards: null });
  assert.equal(onlyAbilities.length, 2);
});
