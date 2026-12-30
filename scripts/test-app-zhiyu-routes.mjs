// The app's zhiyu routes, from expo-router's OWN manifest (openspec:
// add-zhiyu-mobile-clients, task 4.1).
//
// "路由可直达且不与既有 tab 冲突" is a claim about the router's resolved route
// tree, not about files existing on disk — a page can sit in the right folder
// and still not be routable (a stray `_layout`, a mis-typed group name, a
// dynamic segment that never materializes). So this calls expo-router's real
// `getRoutes()` over a fake Metro context and asserts the TREE.
//
// Why a fake context: `getRoutes` only needs `keys()` (the file list) and a
// module getter for `unstable_settings`; it does not evaluate components. That
// keeps this runnable in node — no Metro, no simulator, no device.
//
//   node --test scripts/test-app-zhiyu-routes.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const APP_ROOT = path.resolve(import.meta.dirname, "..", "app");
const ROUTES_DIR = path.join(APP_ROOT, "src", "app");
const require = createRequire(path.join(APP_ROOT, "package.json"));
// The route-tree assertions drive expo-router's own getRoutes(); that lives in
// app/node_modules, installed by `npm --prefix app ci`. A checkout without the
// app dependencies (dev Macs that never build the mobile app) cannot judge the
// tree — say so loudly per test instead of dying on MODULE_NOT_FOUND. The
// layout/i18n test below reads files only and always runs.
const EXPO_ROUTER_ENTRY = path.join(APP_ROOT, "node_modules", "expo-router", "build", "getRoutes.js");
const NO_EXPO_ROUTER = fs.existsSync(EXPO_ROUTER_ENTRY)
  ? false
  : "app/node_modules/expo-router is not installed (run: npm --prefix app ci) — route tree cannot be resolved here";
const { getRoutes } = NO_EXPO_ROUTER ? {} : require("./node_modules/expo-router/build/getRoutes.js");

function manifest() {
  const walk = (dir) => {
    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...walk(p));
      else if (/\.(tsx|ts|jsx|js)$/.test(e.name)) out.push(p);
    }
    return out;
  };
  const keys = walk(ROUTES_DIR).map((f) => `./${path.relative(ROUTES_DIR, f)}`);
  const mod = () => ({ default: () => null, unstable_settings: undefined });
  const ctx = Object.assign(mod, { keys: () => keys, resolve: (k) => k, id: "zhiyu-routes-test" });
  return getRoutes(ctx, { platform: "ios" });
}

function find(node, route) {
  if (!node) return null;
  if (node.route === route) return node;
  for (const child of node.children ?? []) {
    const hit = find(child, route);
    if (hit) return hit;
  }
  return null;
}

const childNames = (node) => (node?.children ?? []).map((c) => c.route);

test("4.1 the tab group resolves, and the existing three tabs are still routable", { skip: NO_EXPO_ROUTER }, () => {
  const tree = manifest();
  const tabs = find(tree, "(tabs)");
  assert.ok(tabs, "(tabs) group resolves");
  const names = childNames(tabs);
  for (const existing of ["index", "cron", "resources"]) {
    assert.ok(names.includes(existing), `existing tab "${existing}" must still resolve, got ${names.join(", ")}`);
  }
  // Group-level screens that are not routes need not change either.
  assert.ok(find(tree, "+not-found"), "the not-found route is untouched");
});

test("4.1 zhiyu is one tab with a stack inside it: list + dynamic room", { skip: NO_EXPO_ROUTER }, () => {
  const tree = manifest();
  const tabs = find(tree, "(tabs)");
  const zhiyu = (tabs.children ?? []).find((c) => c.route === "zhiyu");
  assert.ok(zhiyu, "zhiyu resolves under (tabs)");
  const inner = childNames(zhiyu).sort();
  assert.deepEqual(inner, ["[roomId]", "index"], `the stack holds the list and the room, got ${inner.join(", ")}`);
  // Route files are what make it a stack rather than a second tab bar.
  assert.ok(fs.existsSync(path.join(ROUTES_DIR, "(tabs)", "zhiyu", "_layout.tsx")), "the nested _layout exists");
  assert.ok(fs.existsSync(path.join(ROUTES_DIR, "(tabs)", "zhiyu", "index.tsx")));
  assert.deepEqual(
    fs.readdirSync(path.join(ROUTES_DIR, "(tabs)", "zhiyu")).filter((f) => f.endsWith(".tsx")).sort(),
    ["[roomId].tsx", "_layout.tsx", "index.tsx"],
    "exactly the three route files — nothing that would create a fourth tab",
  );
});

test("4.1 the list pushes the exact pathname the router resolved", { skip: NO_EXPO_ROUTER }, () => {
  // A rename on either side breaks the jump silently (router.push with an
  // unknown pathname is a runtime no-op, not a type error with typed routes off).
  const src = fs.readFileSync(path.join(ROUTES_DIR, "(tabs)", "zhiyu", "index.tsx"), "utf8");
  const pushed = [...src.matchAll(/pathname:\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(pushed, ["/(tabs)/zhiyu/[roomId]"], "the pushed pathname");
  const tree = manifest();
  const room = find(tree, "[roomId]");
  assert.ok(room, "the dynamic segment the pathname names resolves");
});

test("4.1 zhiyu is registered in the tab layout and every tab has a translator key", () => {
  const layout = fs.readFileSync(path.join(ROUTES_DIR, "(tabs)", "_layout.tsx"), "utf8");
  // S-mobile-shell-one-nav：四格主入口（chat/projects/machines/inbox）由内核
  // mobile entries 决定并经 primary.map 动态注册；其余面——含智语——在
  // ALL_SCREEN_NAMES 里以 href:null 隐藏注册；工作模式的「更多」是字面量
  // resources 一格。智语必须仍在这张注册表里，且两条渲染路径都在。
  const allMatch = layout.match(/const ALL_SCREEN_NAMES = \[([^\]]+)\]/);
  assert.ok(allMatch, "ALL_SCREEN_NAMES declaration");
  const names = [...allMatch[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(names.includes("zhiyu"), `zhiyu must stay a declared screen, got ${names.join(", ")}`);
  for (const name of ["index", "work", "resources"]) {
    assert.ok(names.includes(name), `declared screen ${name} must stay registered`);
  }
  assert.ok(/primary\.map\(/.test(layout) && /hidden\.map\(/.test(layout), "primary + hidden Tabs.Screen maps both render");
  assert.ok(/name="resources"/.test(layout), "the more/resources screen is declared literally");

  // Every title the layout builds literally must have a translator key in both
  // locales; primary tabs title = t(`tabs.${entry.slug}`) — one key per kernel
  // slug (chat/projects/machines/inbox).
  const titleKeys = [...layout.matchAll(/title:\s*t\("([^"]+)"\)/g)].map((m) => m[1]);
  assert.ok(titleKeys.includes("tabs.more"), "the trailing more control declares tabs.more");
  assert.ok(/title:\s*t\(`tabs\.\$\{entry\.slug\}`\)/.test(layout), "primary tabs title comes from tabs.<slug>");
  for (const locale of ["zh-CN.json", "en.json"]) {
    const dict = JSON.parse(fs.readFileSync(path.join(APP_ROOT, "src", "i18n", locale), "utf8"));
    const lookup = (key) => key.split(".").reduce((o, k) => o?.[k], dict);
    for (const key of titleKeys) {
      assert.ok(lookup(key), `${locale}: ${key} (a tab title has no translator key)`);
    }
    for (const slug of ["chat", "projects", "machines", "inbox"]) {
      assert.ok(dict.tabs?.[slug], `${locale}: tabs.${slug} (a primary tab title)`);
    }
    assert.ok(dict.tabs?.zhiyu, `${locale}: tabs.zhiyu`);
    assert.ok(dict.zhiyu, `${locale}: zhiyu namespace`);
    for (const key of ["untitled", "emptyList", "loadEarlier", "placeholder", "send", "talk", "shortPoll", "handoffCopied"]) {
      assert.ok(dict.zhiyu[key], `${locale}: zhiyu.${key}`);
    }
    for (const purpose of ["private_window", "invite", "subscription"]) {
      assert.ok(dict.zhiyu.handoff?.[purpose], `${locale}: zhiyu.handoff.${purpose}`);
    }
  }
});
