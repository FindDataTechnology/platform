// Pure-rule tests for the phone's stackless-back contract (S-mobile-shell-one-nav A2/A4).
//
// The failures these pin:
//   • a deep-linked inner page whose back button does nothing (empty stack,
//     expo-router has no GO_BACK handler) — or, on the mini program, a
//     navigateBack that fails without a landing;
//   • a tab root that still draws a back chevron;
//   • a tab bar going back to being a hand-written list (cron/智语 as slots).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  APP_TABBAR_LAYOUT_REL,
  MOBILE_BACK_ADAPTERS,
  MOBILE_BACK_CORE_REL,
  evaluateMobileBack,
  parseAppRoutes,
  parseMiniappConfig,
  parseMiniappTabBar,
  parseMobileBackParents,
  scanRawBackCalls,
} from "../scripts/mobile-parity-gate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

async function loadKernel() {
  // Node erases the TS itself; only the extensionless relative imports need
  // rewriting to .mts so the copied trio resolves in a temp dir.
  const dir = mkdtempSync(path.join(tmpdir(), "mobile-back-"));
  writeFileSync(path.join(dir, "surfaces.mts"), read("packages/core/src/lib/surfaces.ts"));
  writeFileSync(
    path.join(dir, "mobile-entries.mts"),
    read("packages/core/src/lib/mobile-entries.ts").replace('from "./surfaces"', 'from "./surfaces.mts"'),
  );
  writeFileSync(
    path.join(dir, "mobile-back.mts"),
    read("packages/core/src/lib/mobile-back.ts").replace('from "./mobile-entries"', 'from "./mobile-entries.mts"'),
  );
  return import(pathToFileURL(path.join(dir, "mobile-back.mts")).href);
}

const m = await loadKernel();

const miniappPages = () => parseMiniappConfig(read("miniapp/src/app.config.ts")).pages;
const appRoutes = () => parseAppRoutes(path.join(ROOT, "app/src/app"));
const realSources = () => ({
  coreSource: read(MOBILE_BACK_CORE_REL),
  entriesSource: read("packages/core/src/lib/mobile-entries.ts"),
  adapters: { miniapp: read(MOBILE_BACK_ADAPTERS.miniapp), app: read(MOBILE_BACK_ADAPTERS.app) },
  miniappSource: read("miniapp/src/app.config.ts"),
  appLayoutSource: read(APP_TABBAR_LAYOUT_REL),
  miniappPages: miniappPages(),
  appRoutes: appRoutes(),
});

test("a real stack is always popped, whatever the route is", () => {
  assert.deepEqual(m.resolveMobileBack("miniapp", "pages/control/index", 2), { kind: "pop" });
  assert.deepEqual(m.resolveMobileBack("app", "control", 3), { kind: "pop" });
  assert.deepEqual(m.resolveMobileBack("app", "settings", 2), { kind: "pop" });
});

test("tab roots have no back target — such a screen must not draw a back control", () => {
  assert.deepEqual(m.resolveMobileBack("miniapp", "pages/chat/index", 1), { kind: "none", reason: "tab-root" });
  assert.deepEqual(m.resolveMobileBack("miniapp", "pages/projects/index", 1), { kind: "none", reason: "tab-root" });
  assert.deepEqual(m.resolveMobileBack("app", "/", 1), { kind: "none", reason: "tab-root" });
  assert.deepEqual(m.resolveMobileBack("app", "projects", 1), { kind: "none", reason: "tab-root" });
  assert.equal(m.mobileBackTarget("miniapp", "pages/facet-work/index"), null);
  assert.equal(m.mobileBackTarget("app", "facet-work"), null);
});

test("mini program: a stackless inner page lands on its declared parent", () => {
  assert.deepEqual(m.resolveMobileBack("miniapp", "pages/control/index", 1), {
    kind: "go",
    target: "pages/facet-work/index",
  });
  assert.deepEqual(m.resolveMobileBack("miniapp", "pages/zhiyu/room/index", 1), {
    kind: "go",
    target: "pages/zhiyu/list/index",
  });
  // Leading/trailing slashes must not change the decision (page.route has none,
  // callers sometimes pass one).
  assert.deepEqual(m.resolveMobileBack("miniapp", "/pages/control/index/", 1), {
    kind: "go",
    target: "pages/facet-work/index",
  });
});

test("an inner page with no declared parent falls back to the chat primary entry", () => {
  assert.deepEqual(m.resolveMobileBack("miniapp", "pages/ue/order-detail/index", 1), {
    kind: "go",
    target: "pages/chat/index",
  });
  assert.deepEqual(m.resolveMobileBack("app", "some-unknown-screen", 1), { kind: "go", target: "" });
});

test("app: deep-linked control goes back to 更多 (resources), settings to the root", () => {
  assert.deepEqual(m.resolveMobileBack("app", "/control", 1), { kind: "go", target: "resources" });
  assert.deepEqual(m.resolveMobileBack("app", "settings", 1), { kind: "go", target: "" });
  assert.deepEqual(m.resolveMobileBack("app", "dispatch", 1), { kind: "go", target: "work" });
});

test("normalizeMobileRoute + mobileTabRoots", () => {
  assert.equal(m.normalizeMobileRoute("/control/"), "control");
  assert.equal(m.normalizeMobileRoute("/"), "");
  assert.equal(m.normalizeMobileRoute("pages/chat/index"), "pages/chat/index");
  assert.deepEqual(m.mobileTabRoots("miniapp"), [
    "pages/chat/index",
    "pages/projects/index",
    "pages/facet-work/index",
    "pages/inbox/index",
  ]);
  assert.deepEqual(m.mobileTabRoots("app"), ["", "projects", "facet-work", "inbox"]);
  assert.equal(m.mobileBackHome("miniapp"), "pages/chat/index");
  assert.equal(m.mobileBackHome("app"), "");
  assert.equal(m.isMobileTabRoot("app", "/projects"), true);
  assert.equal(m.isMobileTabRoot("app", "control"), false);
});

test("parseMobileBackParents reads the real kernel tables (and refuses a missing table)", () => {
  const parsed = parseMobileBackParents(read(MOBILE_BACK_CORE_REL));
  assert.equal(parsed.error, null);
  assert.equal(parsed.miniapp["pages/control/index"], "pages/facet-work/index");
  assert.equal(parsed.app.control, "resources");
  assert.equal(parsed.app.settings, "");
  assert.ok(parseMobileBackParents("export const X = {}").error);
});

test("scanRawBackCalls: raw router.back() in a screen fails; the adapter is exempt", () => {
  const problems = scanRawBackCalls({
    app: [
      { file: MOBILE_BACK_ADAPTERS.app, source: "router.back();" },
      { file: "app/src/app/foo.tsx", source: "const onPress = () => router.back();" },
    ],
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /lib\/back\.ts/);
  // Comments are not calls.
  assert.deepEqual(scanRawBackCalls({ app: [{ file: "app/src/x.tsx", source: "// router.back() was removed\nconst a = 1;" }] }), []);
});

test("scanRawBackCalls: mini program navigateBack needs a fail landing; safeBack is exempt", () => {
  const ok = scanRawBackCalls({
    miniapp: [
      { file: MOBILE_BACK_ADAPTERS.miniapp, source: "Taro.navigateBack();" },
      { file: "miniapp/src/pages/x/index.tsx", source: 'onBack={() => Taro.navigateBack({ fail: () => Taro.reLaunch({ url: "/pages/x/home" }) })}' },
    ],
  });
  assert.deepEqual(ok, []);
  const bad = scanRawBackCalls({
    miniapp: [
      { file: "miniapp/src/pages/y/index.tsx", source: "Taro.navigateBack({ delta: 1 });" },
      { file: "miniapp/src/pages/z/index.tsx", source: "Taro.navigateBack(); const later = { a: 1 };" },
    ],
  });
  assert.equal(bad.length, 2);
  assert.match(bad[0], /fail/);
});

test("parseMiniappTabBar reads the native list in order", () => {
  const bar = parseMiniappTabBar(read("miniapp/src/app.config.ts"));
  assert.equal(bar.error, null);
  assert.deepEqual(
    bar.entries.map((e) => e.pagePath),
    ["pages/chat/index", "pages/projects/index", "pages/facet-work/index", "pages/inbox/index"],
  );
  assert.deepEqual(
    bar.entries.map((e) => e.text),
    ["对话", "项目", "机器", "待办"],
  );
});

test("evaluateMobileBack passes on the real workspace sources", () => {
  const section = evaluateMobileBack(realSources());
  assert.deepEqual(section.problems, []);
  assert.equal(section.ok, true);
  // Sanity: the inventories really are the workspace's (so the pass is not vacuous).
  assert.ok(miniappPages().includes("pages/control/index"));
  assert.ok(appRoutes().includes("/facet-work"));
});

test("evaluateMobileBack fails when the tab bar stops consuming the kernel entries", () => {
  const base = realSources();
  const handListed = evaluateMobileBack({ ...base, appLayoutSource: '<Tabs.Screen name="cron" options={{ title: "定时任务" }} />' });
  assert.equal(handListed.ok, false);
  assert.ok(handListed.problems.some((p) => /appReadyEntries/.test(p)));
  assert.ok(handListed.problems.some((p) => /cron/.test(p)));

  const wrongOrder = evaluateMobileBack({
    ...base,
    appLayoutSource: read(APP_TABBAR_LAYOUT_REL),
    miniappSource: read("miniapp/src/app.config.ts").replace(
      '      { pagePath: "pages/projects/index", text: "项目" },\n',
      "",
    ),
  });
  assert.equal(wrongOrder.ok, false);
  assert.ok(wrongOrder.problems.some((p) => /tabBar\.list 与内核主入口不一致/.test(p)));
});

test("evaluateMobileBack fails when a parent table points at an unregistered route or a tab root is given a parent", () => {
  const core = read(MOBILE_BACK_CORE_REL)
    .replace('"pages/control/index": "pages/facet-work/index"', '"pages/control/index": "pages/nope/index"')
    .replace('    control: "resources",', '    control: "resources",\n    projects: "work",');
  const section = evaluateMobileBack({ ...realSources(), coreSource: core });
  assert.equal(section.ok, false);
  assert.ok(section.problems.some((p) => /pages\/nope\/index/.test(p)));
  assert.ok(section.problems.some((p) => /tab 根 projects/.test(p)));
});
