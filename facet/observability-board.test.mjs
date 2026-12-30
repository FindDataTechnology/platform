// Facet 观测看板统一收口（add-dashboard-spec-migration 2.6）：
// 旧手写页 observability.html 的 12 个 <h2> 区块全部由 workbench-spec/1 的 widget 承载，
// widget 取数走 facet-runtime-observability/obs.* op（回读同源 /api/* 读面）。
// 这条测试取代原先「读 observability.html 断言里有某面板」的静态检查：
// 页面已物理删除，契约改由 spec 标题 + ability 声明 + op 行为三处共同守住。

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { BUILTIN_DASHBOARDS } from "./dashboard-catalog.js";
import { buildCapabilityRegistry } from "./capability-registry.js";
import { BOARD_ABILITY, BOARD_WIDGETS, platformBoardSpec } from "../lib/platform-board-spec.js";
import { boardSkillOps } from "../lib/board-ops.js";
import { observabilityOps } from "../lib/observability-ops.js";
import { validateWorkbenchSpec } from "../packages/facet-components/src/workbench/spec.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const ABILITY = "facet-runtime-observability";
const KEY = "builtin:observability";

// 旧页 observability.html 的 <h2> 静态标题（去掉 <span class="pill"> 实时计数与链接后的文本）。
const RETIRED_PAGE_SECTIONS = [
  "数字工位墙（固定席位）",
  "蓝图进度与预计完成时间",
  "BDD 验收覆盖",
  "规范驱动 Harness 层",
  "L1 · Facet 平台运行时",
  "Tide 收尾与质量（L3）",
  "Tide 评测 v2 · 节拍 / 质量 / 成本",
  "统一观测 · bench_obs",
  "能力装配自迭代闭环（L4）",
  "目标驱动自迭代（Goal Loop）",
  "持续工作叙事（Work Narrative）",
  "长期协作指标",
];

test("observability.html is physically gone and the board keeps no dangling page href", () => {
  assert.equal(fs.existsSync(path.join(HERE, "web", "public", "observability.html")), false);
  assert.equal(fs.existsSync(path.join(HERE, "web", "dist", "observability.html")), false);
  const registry = buildCapabilityRegistry({ builtins: BUILTIN_DASHBOARDS });
  const board = registry.capabilities.dashboards.find((d) => d.key === KEY);
  assert.ok(board, "builtin:observability entry exists");
  assert.equal(board.renderMode, "workbench");
  assert.equal(board.href, "");
  assert.equal(board.spec.sources.page, undefined, "no page source declared after retirement");
});

test("every retired page section is carried by a widget of the same title", () => {
  const titles = new Set(BOARD_WIDGETS[KEY].map((w) => w.title));
  for (const title of RETIRED_PAGE_SECTIONS) assert.ok(titles.has(title), `section not migrated: ${title}`);
});

test("observability spec validates and every data widget binds a real obs/runtime op", () => {
  const spec = platformBoardSpec({ ...BUILTIN_DASHBOARDS.find((b) => b.id === "observability"), id: "observability", key: KEY });
  const result = validateWorkbenchSpec(spec);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const providers = boardSkillOps({});
  const widgets = spec.groups.flatMap((g) => g.widgets).filter((w) => w.ability && w.op);
  assert.ok(widgets.length >= RETIRED_PAGE_SECTIONS.length);
  for (const widget of widgets) {
    assert.equal(widget.ability, ABILITY);
    assert.ok(providers[`${ABILITY}/${widget.op}`], `provider missing: ${widget.op}`);
  }
});

test("domains.json (both copies) declares every observability op + widget and stays identical", () => {
  const facetCopy = fs.readFileSync(path.join(HERE, "web", "public", "domains.json"), "utf8");
  const webCopy = fs.readFileSync(path.join(ROOT, "web", "public", "domains.json"), "utf8");
  assert.equal(facetCopy, webCopy, "facet/web/public/domains.json and web/public/domains.json must match");
  const catalog = JSON.parse(facetCopy);
  const ability = catalog.abilityCatalog.find((a) => a.id === ABILITY);
  assert.ok(ability, "ability declared in catalog");
  const widgets = BOARD_WIDGETS[KEY];
  for (const widget of widgets) {
    assert.ok(ability.ops.includes(widget.op), `op not declared in domains.json: ${widget.op}`);
    const declared = ability.widgets.find((w) => w.op === widget.op && w.title === widget.title);
    assert.ok(declared, `widget not declared in domains.json: ${widget.op} / ${widget.title}`);
    assert.equal(declared.type, widget.type);
  }
});

function fixtureFetch(fixtures) {
  const calls = [];
  const fetchJson = async (pathname) => {
    calls.push(pathname);
    const key = Object.keys(fixtures).find((k) => pathname === k || pathname.startsWith(k));
    if (!key) throw new Error(`unexpected fetch ${pathname}`);
    const value = fixtures[key];
    return typeof value === "function" ? value(pathname) : value;
  };
  return { fetchJson, calls };
}

function callOp(providers, op, ctx = {}) {
  return providers[`${ABILITY}/${op}`]({ req: {}, sampledAt: "2026-12-31T00:00:00.000Z", ...ctx });
}

test("obs.workstations / obs.blueprints map /api/tide/runtime into seat + blueprint rows", async () => {
  const runtime = {
    ok: true,
    slots: {
      target: 2,
      working: 1,
      idle: 1,
      slots: [
        { seat: 2, status: "idle", mode: null, change: null },
        { seat: 1, status: "working", mode: "work", change: "c-1", alive: true, ageMs: 120000, lastEvent: { text: "领到 c-1" } },
      ],
      blueprints: [
        { name: "tide", stories: 3, changes: 5, changesDone: 2, total: 10, done: 4, activeSlots: 1, running: 1, actionable: 2, blocked: 1, etaText: "约 2h" },
      ],
      blueprintActive: { totalActiveSlots: 1, assignedActiveSlots: 1, unassignedActiveSlots: 0 },
    },
  };
  const { fetchJson } = fixtureFetch({ "api/tide/runtime": runtime });
  const providers = observabilityOps({ fetchJson });
  const seats = await callOp(providers, "obs.workstations");
  assert.equal(seats.ok, undefined);
  assert.equal(seats.data.length, 2);
  assert.equal(seats.data[0].seat, "#1", "sorted by seat");
  assert.equal(seats.data[0].state, "工作中");
  assert.equal(seats.data[1].state, "空闲");
  const bps = await callOp(providers, "obs.blueprints");
  assert.equal(bps.data[0].changes, "2/5");
  assert.equal(bps.data[0].cards, "4/10");
  assert.equal(bps.data[0].eta, "约 2h");
});

test("obs.bdd reports acceptance coverage honestly and shares one stories read with obs.bdd.missing", async () => {
  const stories = {
    ok: true,
    acceptance: { available: true, stories: 10, scenarios: 20, declared: 15, missing: 5, storiesFullyDeclared: 6, coverageRatio: 0.75 },
    products: [
      { productId: "p1", index: [
        { storyId: "s1", scenarioCoverage: { declared: 2, total: 4, missing: ["a", "b"] }, verdict: "open" },
        { storyId: "s2", scenarioCoverage: { declared: 1, total: 1, missing: [] }, verdict: "done" },
      ] },
    ],
  };
  const { fetchJson, calls } = fixtureFetch({ "api/tide/stories": stories });
  const providers = observabilityOps({ fetchJson });
  const bdd = await callOp(providers, "obs.bdd");
  assert.equal(bdd.data.value, "75.0%");
  assert.match(bdd.data.hint, /6\/10/);
  assert.match(bdd.data.hint, /15\/20/);
  const missing = await callOp(providers, "obs.bdd.missing");
  assert.equal(missing.data.length, 1);
  assert.equal(missing.data[0].row, "p1 / s1");
  assert.equal(calls.filter((c) => c === "api/tide/stories").length, 1, "5s memo shares the heavy stories read");
});

test("obs.capability surfaces an upstream failure as ok:false with the reason (never fake zeros)", async () => {
  const providers = observabilityOps({
    fetchJson: async () => ({ ok: false, error: "capability_loop_unreadable", detail: "work store requires PostgreSQL" }),
  });
  const out = await callOp(providers, "obs.capability");
  assert.equal(out.ok, false);
  assert.match(out.reason, /work store requires PostgreSQL/);
});

test("obs.observation renders no_denominator cells as — instead of 0", async () => {
  const obs = {
    ok: true,
    available: true,
    range: { from: "2026-12-24", to: "2026-12-30" },
    catalog_digests: ["abcdef0123456789"],
    snapshot_count: 7,
    days: [
      { bucket: "2026-12-30", values: { "tide.done_cards": 3, "tide.sessions": 9, "retro.gate_pass_code": 66.7, "tide.eval.slot_hours_per_card_attributed": null, "tide.eval.slot_hours_per_card_attributed_effective": 2.5 }, quality: { "tide.eval.slot_hours_per_card_attributed": "no_denominator", "tide.eval.slot_hours_per_card_attributed_effective": "ok" } },
    ],
  };
  const providers = observabilityOps({ fetchJson: async () => obs });
  const out = await callOp(providers, "obs.observation");
  assert.equal(out.data[0].done, "3");
  assert.equal(out.data[0].gate, "66.7%");
  assert.equal(out.data[0].attributed, "—");
  assert.equal(out.data[0].effective, "2.50");
});

test("obs.collab formats the north-star ratio and obs.collab.detail lists every metric row", async () => {
  const payload = {
    ok: true,
    cohortKey: "coh:abc",
    catalogVersion: 7,
    summary: { guardrailBreaches: [] },
    metrics: [
      { id: "north_star_continuation_success_rate", title: "北极星", family: "continuity", unit: "ratio", value: 0.5, status: "partial" },
      { id: "x", title: "缺值指标", family: "guardrail", unit: "count", value: null, status: "missing" },
    ],
  };
  const providers = observabilityOps({ fetchJson: async () => payload });
  const head = await callOp(providers, "obs.collab");
  assert.equal(head.data.value, "50.0%");
  assert.match(head.data.hint, /1\/2/);
  const detail = await callOp(providers, "obs.collab.detail");
  assert.equal(detail.data.length, 2);
  assert.equal(detail.data[1].value, "—");
  assert.equal(detail.data[0].family, "连续性与新鲜度");
});

test("obs ops fail honestly when there is no request context and no fetchJson", async () => {
  const providers = observabilityOps({});
  const out = await callOp(providers, "obs.runtime", { req: null });
  assert.equal(out.ok, false);
  assert.equal(out.code, "SOURCE_UNAVAILABLE");
  assert.match(out.reason, /请求上下文/);
});
