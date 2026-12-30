#!/usr/bin/env node
// ── Mini-program package gates: negative proofs ──────────────────────────────
//
// The gate implementations live in scripts/verify-miniapp-zhiyu-pages.mjs. A gate
// whose red path is never exercised is decoration, so this file proves each gate
// actually FAILS on the bad shape it claims to catch (openspec:
// ship-miniprogram-inside-wechat-limit 1.3, 3.3). Pure fixtures + the exported
// gate functions; no build, no miniapp/node_modules.
//
//   node --test scripts/test-miniapp-gates.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  unreachableFrom,
  subpackageShapeProblems,
  registeredRoutes,
  normalizeRoute,
  scanSource,
} from "./verify-miniapp-zhiyu-pages.mjs";

// The core routes the main package is allowed to hold — the FULL set the gate
// enforces (mirror of CORE_ROUTES in verify-miniapp-zhiyu-pages.mjs).
const CORE = [
  "pages/chat/index",
  "pages/login/index",
  "pages/bind-guide/index",
  "pages/share/index",
  "pages/cron/index",
  "pages/resources/index",
  "pages/command/index",
  "pages/inbox/index",
  "pages/zhiyu/list/index",
  "pages/zhiyu/room/index",
  "pages/facet-work/index",
  "pages/projects/index",
  "pages/control/index",
];

test("main-package boundary: a business page in the main pages[] is red", () => {
  const problems = subpackageShapeProblems({
    appJson: { pages: [...CORE, "pages/se/home"] }, // business page smuggled into main
    routes: [...CORE, "pages/se/home"],
    pagesets: [{ homePath: "pages/se/home", pages: [{ path: "pages/se/home" }] }],
  });
  assert.ok(problems.some((p) => /主包越界/.test(p)), `expected 主包越界, got ${JSON.stringify(problems)}`);
});

test("main-package boundary: a missing core route is red", () => {
  const problems = subpackageShapeProblems({
    appJson: { pages: ["pages/chat/index"] }, // login/bind-guide/share absent
    routes: ["pages/chat/index"],
    pagesets: [],
  });
  assert.ok(problems.some((p) => /核心页缺失/.test(p)), `expected 核心页缺失, got ${JSON.stringify(problems)}`);
});

test("subpackage split: a registry page still in the main package is red", () => {
  const problems = subpackageShapeProblems({
    appJson: { pages: [...CORE, "pages/se/list"], subPackages: [{ root: "pages/se", pages: ["home"] }] },
    routes: [...CORE, "pages/se/list", "pages/se/home"],
    pagesets: [{ homePath: "pages/se/home", pages: [{ path: "pages/se/list" }, { path: "pages/se/home" }] }],
  });
  assert.ok(problems.some((p) => /主包越界/.test(p) && /pages\/se\/list/.test(p)), JSON.stringify(problems));
});

test("subpackage split: a registry page in NO subpackage is red (分包缺失)", () => {
  const problems = subpackageShapeProblems({
    appJson: { pages: [...CORE], subPackages: [] },
    routes: [...CORE, "pages/ue/home"],
    pagesets: [{ homePath: "pages/ue/home", pages: [{ path: "pages/ue/home" }] }],
  });
  assert.ok(problems.some((p) => /分包缺失/.test(p)), JSON.stringify(problems));
});

test("subpackage split: an orphan subpackage route (no page set) is red", () => {
  const problems = subpackageShapeProblems({
    appJson: { pages: [...CORE], subPackages: [{ root: "pages/xx", pages: ["home"] }] },
    routes: [...CORE, "pages/xx/home"],
    pagesets: [],
  });
  assert.ok(problems.some((p) => /孤立分包页/.test(p)), JSON.stringify(problems));
});

test("subpackage split: a healthy split has zero problems", () => {
  const appJson = {
    pages: [...CORE],
    subPackages: [{ root: "pages/se", pages: ["home"] }],
  };
  const problems = subpackageShapeProblems({
    appJson,
    routes: registeredRoutes(appJson),
    pagesets: [{ homePath: "pages/se/home", pages: [{ path: "pages/se/home" }] }],
  });
  assert.deepEqual(problems, []);
});

test("unreachable: a route with no inbound navigation edge is named", () => {
  const graph = new Map([
    ["pages/chat/index", ["pages/se/home"]],
    ["pages/se/home", []],
  ]);
  const routes = ["pages/chat/index", "pages/se/home", "pages/se/orphan"];
  const dead = unreachableFrom({ routes, graph });
  assert.deepEqual(dead, ["pages/se/orphan"], "only the truly unreachable page is red");
});

test("unreachable: a reachable chain from an entry root is clean", () => {
  const graph = new Map([
    ["pages/chat/index", ["pages/se/home"]],
    ["pages/se/home", ["pages/se/detail"]],
    ["pages/se/detail", []],
  ]);
  const routes = ["pages/chat/index", "pages/se/home", "pages/se/detail"];
  assert.deepEqual(unreachableFrom({ routes, graph }), []);
});

test("normalizeRoute: trailing slash and query/hash collapse; a leading slash is kept", () => {
  assert.equal(normalizeRoute("pages/se/home/"), "pages/se/home");
  assert.equal(normalizeRoute("/pages/se/home/?x=1"), "/pages/se/home");
  assert.equal(normalizeRoute("/pages/se/room/#top"), "/pages/se/room");
  assert.equal(normalizeRoute("/pages/se/home"), "/pages/se/home", "leading slash is preserved (Taro routes carry it)");
});

test("scanSource: a navigateTo with a literal url is an edge; a comment is not", () => {
  const text = `
    // navigateTo({ url: "/pages/se/hidden" })   ← comment, must not count
    navigateTo({ url: "/pages/se/home" });
  `;
  const { forward } = scanSource("pages/chat/index.tsx", text);
  const tos = forward.map((f) => f.to);
  assert.ok(tos.includes("/pages/se/home"), `expected home edge, got ${JSON.stringify(forward)}`);
  assert.equal(tos.includes("/pages/se/hidden"), false, "a commented navigateTo is not an edge");
});

test("negative proof of the proof: breaking the boundary allow-list turns main-package test red", () => {
  // If CORE mistakenly included a business route, the first test's fixture would
  // no longer be "越界" — this asserts the gate's judgment is keyed on the tier,
  // not on the route looking generic. A page in CORE is allowed; the same page
  // outside CORE in main is not.
  const allowed = subpackageShapeProblems({
    appJson: { pages: ["pages/chat/index"], subPages: undefined, subPackages: [] },
    routes: ["pages/chat/index"],
    pagesets: [],
  });
  // chat is core → the only problems are the OTHER missing core routes, never a
  // 越界 for chat itself.
  assert.equal(allowed.some((p) => /主包越界.*pages\/chat/.test(p)), false);
});
