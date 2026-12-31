// Pure-rule + source-contract tests for the viewport gate's page-state verdict
// (round 23) — "a skeleton screen or an error box is not a measured page".
//
// What happened before this: the gate waited on `main, h1` + "≥5 controls" and
// then measured. On /tide the shell (tab bar + h1) satisfies both at ~200ms
// while the board itself still shows 「正在读取潮汐台账…」 with a skeleton, so
// the gate called a skeleton green (r22 /tide: interactiveCount=6 = tab bar).
//
// Contract being pinned here (mobile-page-state/1):
// - loading markers (data-page-state="loading" / route-skeleton / aria-busy)
//   are waited on up to readyTimeoutMs; if still there → violation still-loading;
// - an error state (data-page-state="error") is a violation page-error-state
//   unless the HTTP error that caused it is already exempted by the allowlist
//   (then it is recorded as exempted, not red);
// - ready / unmarked never verdict (unmarked is recorded so the debt is visible);
// - the library states and /tide really do carry the markers.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PAGE_STATE_MARKERS,
  PAGE_STATE_SCHEMA,
  countExemptedHttpErrors,
  evaluatePage,
  evaluatePageState,
  resolvePageState,
} from "../scripts/mobile-viewport-gate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

const okPage = (over = {}) => ({
  viewportWidth: 390,
  scrollWidth: 390,
  overflowPx: 0,
  offenders: [],
  smallTargets: [],
  interactiveCount: 8,
  scripts: [{ url: "http://x/assets/index-abc.js", bytes: 1000 }],
  initialJsBytes: 1000,
  lcp: { ms: 800, element: "h1" },
  backdrop: { color: "rgb(255, 255, 255)" },
  ...over,
});

test("schema + markers: the contract string and the selectors it names are pinned", () => {
  assert.equal(PAGE_STATE_SCHEMA, "mobile-page-state/1");
  assert.match(PAGE_STATE_MARKERS.loading, /data-page-state="loading"/);
  assert.match(PAGE_STATE_MARKERS.loading, /data-testid="route-skeleton"/);
  assert.match(PAGE_STATE_MARKERS.loading, /aria-busy="true"/);
  assert.equal(PAGE_STATE_MARKERS.error, '[data-page-state="error"]');
  assert.equal(PAGE_STATE_MARKERS.ready, '[data-page-state="ready"]');
});

test("resolvePageState: error beats loading beats ready; nothing declared is unmarked", () => {
  assert.equal(resolvePageState({ error: 1, loading: 2, ready: 3 }), "error");
  assert.equal(resolvePageState({ loading: 1, ready: 3 }), "loading");
  assert.equal(resolvePageState({ ready: 1 }), "ready");
  assert.equal(resolvePageState({ error: 0, loading: 0, ready: 0 }), "unmarked");
  assert.equal(resolvePageState(), "unmarked");
});

test("countExemptedHttpErrors: only real http lines count, echoes and console lines do not", () => {
  const exempted = [
    { text: "404 GET /api/projects", rule: "loopback-old-release-get-404" },
    { text: "404 GET /api/inbox", rule: "loopback-old-release-get-404" },
    { text: "Failed to load resource: the server responded with a status of 404", rule: "echo-of-exempt-http" },
    { text: "WebSocket connection to 'ws://127.0.0.1:3155/' failed", rule: "loopback-ws-root-200" },
  ];
  assert.equal(countExemptedHttpErrors(exempted), 2);
  assert.equal(countExemptedHttpErrors([]), 0);
  assert.equal(countExemptedHttpErrors(undefined), 0);
});

test("still-loading: a page measured in its loading state is red, with the wait time and marker named", () => {
  const v = evaluatePageState({ pageState: "loading", detail: 'state=loading [data-testid="tide-board-page"] 正在读取潮汐台账…', waitMs: 10000 });
  assert.equal(v.kind, "still-loading");
  assert.match(v.message, /10000ms/);
  assert.match(v.message, /tide-board-page/);
  assert.equal(v.details.pageState, "loading");
});

test("still-loading: evaluatePage folds it into violations and metrics", () => {
  const r = evaluatePage({
    url: "http://127.0.0.1:4180/tide",
    measurement: okPage({ pageState: "loading", pageStateDetail: "state=loading", readyWaitMs: 10000 }),
  });
  assert.equal(r.ok, false);
  assert.deepEqual(
    r.violations.map((v) => v.kind),
    ["still-loading"],
  );
  assert.equal(r.metrics.pageState, "loading");
  assert.equal(r.metrics.readyWaitMs, 10000);
});

test("error state: red when nothing explains it; recorded as exempt when an exempted HTTP error does", () => {
  const bare = evaluatePageState({ pageState: "error", detail: "state=error" });
  assert.equal(bare.kind, "page-error-state");

  const explained = evaluatePageState({ pageState: "error", detail: "state=error", exemptedHttpErrors: 1 });
  assert.equal(explained, null);

  const allow = [
    { id: "loopback-old-release-get-404", kind: "http", pattern: "^404 GET /api/(projects|inbox)$", condition: "loopback", reason: "旧实例缺路由" },
  ];
  const exempted = evaluatePage({
    url: "http://127.0.0.1:4180/inbox",
    measurement: okPage({
      pageState: "error",
      pageStateDetail: "state=error 读取失败：inbox 404",
      httpErrors: [{ status: 404, method: "GET", path: "/api/inbox", url: "http://127.0.0.1:4180/api/inbox" }],
    }),
    consoleAllowlist: allow,
    loopback: true,
  });
  assert.equal(exempted.ok, true, JSON.stringify(exempted.violations));
  assert.equal(exempted.metrics.pageState, "error");
  assert.equal(exempted.metrics.pageStateExempted, true);

  // Same error state on a non-loopback base: the loopback entry does not hold → red (and the 404 is red too).
  const prod = evaluatePage({
    url: "https://pages.finddatatech.cloud/inbox",
    measurement: okPage({
      pageState: "error",
      pageStateDetail: "state=error 读取失败：inbox 404",
      httpErrors: [{ status: 404, method: "GET", path: "/api/inbox", url: "https://pages.finddatatech.cloud/api/inbox" }],
    }),
    consoleAllowlist: allow,
    loopback: false,
  });
  assert.equal(prod.ok, false);
  assert.ok(prod.violations.some((v) => v.kind === "page-error-state"));
  assert.ok(prod.violations.some((v) => v.kind === "http-4xx"));

  // An error state whose HTTP error was NOT exempted is red even though the allowlist exists.
  const unexplained = evaluatePage({
    url: "http://127.0.0.1:4180/projects",
    measurement: okPage({
      pageState: "error",
      pageStateDetail: "state=error",
      httpErrors: [{ status: 500, method: "GET", path: "/api/projects", url: "http://127.0.0.1:4180/api/projects" }],
    }),
    consoleAllowlist: allow,
    loopback: true,
  });
  assert.ok(unexplained.violations.some((v) => v.kind === "page-error-state"));
});

test("ready / unmarked: never a violation; unmarked is recorded so the debt stays visible", () => {
  const ready = evaluatePage({ url: "http://127.0.0.1:4180/tide", measurement: okPage({ pageState: "ready", readyWaitMs: 240 }) });
  assert.equal(ready.ok, true);
  assert.equal(ready.metrics.pageState, "ready");
  assert.equal(ready.metrics.readyWaitMs, 240);

  const unmarked = evaluatePage({ url: "http://127.0.0.1:4180/domains", measurement: okPage({}) });
  assert.equal(unmarked.ok, true);
  assert.equal(unmarked.metrics.pageState, "unmarked");
  assert.equal(unmarked.metrics.pageStateExempted, false);
});

test("web contract: RouteSkeleton declares loading, ErrorState and UnavailableState declare error", () => {
  const skeleton = read("web/src/ds/blocks/route-skeleton.tsx");
  assert.match(skeleton, /aria-busy="true"/);
  assert.match(skeleton, /data-page-state="loading"/);

  const kit = read("web/src/ds/blocks/states-kit.tsx");
  const errorMarkers = kit.match(/data-page-state="error"/g) ?? [];
  assert.ok(errorMarkers.length >= 2, `ErrorState 与 UnavailableState 都要带 data-page-state="error"（现在 ${errorMarkers.length} 处）`);
  // ErrorState / UnavailableState 内部必须真的把标记放在根元素上（不是注释）
  const errorFn = kit.slice(kit.indexOf("export function ErrorState("), kit.indexOf("export interface UnavailableStateProps"));
  assert.match(errorFn, /data-page-state="error"/);
  const unavailFn = kit.slice(kit.indexOf("}: UnavailableStateProps) {"));
  assert.match(unavailFn.slice(0, 600), /data-page-state="error"/);
});

test("web contract: /tide declares its three states on the board container", () => {
  const page = read("web/src/pages/TideTaskBoard.tsx");
  const m = page.match(/data-page-state=\{[^}]*\}/);
  assert.ok(m, "/tide 看板容器缺 data-page-state");
  assert.match(m[0], /"loading"/);
  assert.match(m[0], /"ready"/);
  assert.match(m[0], /"error"/);
  // loading 必须在 rows === null 时成立（数据还没到），不能一上来就 ready
  assert.match(m[0], /rows === null \? "loading"/);
});

test("gate contract: it waits on the loading markers before measuring and calls evaluatePageState", () => {
  const gate = read("scripts/mobile-viewport-gate.mjs");
  assert.match(gate, /waitForFunction\(\(sel\) => document\.querySelector\(sel\) === null, PAGE_STATE_MARKERS\.loading/);
  assert.match(gate, /evaluatePageState\(\{ pageState, detail: pageStateDetail, waitMs: readyWaitMs, exemptedHttpErrors \}\)/);
  assert.match(gate, /resolvePageState\(dom\.stateCounts \?\? \{\}\)/);
  // 默认要给一个有限的等就绪上限，且可被 CLI 覆盖
  assert.match(gate, /readyTimeoutMs = 10000/);
  assert.match(gate, /ready-timeout-ms/);
});

// ── parity gate section 13 (the gate that is supposed to catch this) ─────────
test("parity section: the live repo passes, and each side of the contract is really checked", async () => {
  const gate = await import("../scripts/mobile-parity-gate.mjs");
  const inputs = {
    gateSource: read("scripts/mobile-viewport-gate.mjs"),
    skeletonSource: read("web/src/ds/blocks/route-skeleton.tsx"),
    statesKitSource: read("web/src/ds/blocks/states-kit.tsx"),
    tidePageSource: read("web/src/pages/TideTaskBoard.tsx"),
    appShellSource: read("web/src/App.tsx"),
    inboxSource: read("web/src/pages/InboxPage.tsx"),
    projectsSource: read("web/src/pages/ProjectsPage.tsx"),
    machinesSource: read("web/src/pages/MachinesPage.tsx"),
    domainsSource: read("web/src/pages/DomainsPage.tsx"),
    abilityCatalogSource: read("web/src/components/domain/AbilityCatalogView.tsx"),
    abilityDetailSource: read("packages/core/src/shared/components/domain/AbilityDetailView.tsx"),
    fleetSource: read("web/src/pages/FleetPage.tsx"),
  };
  assert.equal(gate.MOBILE_PAGE_STATE_SCHEMA, PAGE_STATE_SCHEMA);
  const ok = gate.evaluateMobilePageState(inputs);
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.ok, true);
  // every route group the mobile audit walks is covered by the contract
  assert.equal(ok.routes.length, gate.MOBILE_PAGE_STATE_ROUTES.length);
  assert.ok(ok.routes.some((r) => r.includes("/chat")));
  assert.ok(ok.routes.includes("/tide"));

  // Each regression is caught on its own (not only when everything is missing).
  const cases = [
    ["门不再等 loading 消失", { ...inputs, gateSource: inputs.gateSource.replace(/waitForFunction\(\(sel\) => document\.querySelector\(sel\) === null, PAGE_STATE_MARKERS\.loading/, "waitForTimeout(1") }],
    ["门不再判 still-loading", { ...inputs, gateSource: inputs.gateSource.replace(/return \{\s*kind: "still-loading"/, 'return { kind: "loading-ok"') }],
    ["门不再判 page-error-state", { ...inputs, gateSource: inputs.gateSource.replace('kind: "page-error-state"', 'kind: "error-ok"') }],
    ["骨架屏丢了 loading 标记", { ...inputs, skeletonSource: inputs.skeletonSource.replace('data-page-state="loading"', "") }],
    ["错误态组件丢了 error 标记", { ...inputs, statesKitSource: inputs.statesKitSource.replace(/data-page-state="error"/g, "") }],
    ["/tide 不再自报 loading", { ...inputs, tidePageSource: inputs.tidePageSource.replace(/rows === null \? "loading"/, 'rows === null ? "ready"') }],
  ];
  for (const [label, broken] of cases) {
    const r = gate.evaluateMobilePageState(broken);
    assert.equal(r.ok, false, `${label} 应被判红`);
    assert.ok(r.problems.length > 0, `${label} 应给出问题`);
  }

  // The other nine routes must not fall back to "unmarked".
  const routeCases = [
    ["App 壳丢了已挂载的 ready", { ...inputs, appShellSource: inputs.appShellSource.replace('overflow-hidden bg-background text-foreground" data-page-state="ready"', 'overflow-hidden bg-background text-foreground"') }],
    ["App 壳的鉴权等待态丢了 loading", { ...inputs, appShellSource: inputs.appShellSource.replace('bg-background text-foreground" data-page-state="loading"', 'bg-background text-foreground"') }],
    ["/inbox 不再自报状态", { ...inputs, inboxSource: inputs.inboxSource.replace(/data-page-state=\{error \? "error" : loading && !payload \? "loading" : "ready"\}/, "") }],
    ["/abilities 丢了 error 分支", { ...inputs, abilityCatalogSource: inputs.abilityCatalogSource.replace(/err \|\| registryError \? "error" : /, "") }],
    ["/domains 没把错误放最前", { ...inputs, domainsSource: inputs.domainsSource.replace('data-page-state={err ? "error" : !data ? "loading" : "ready"}', 'data-page-state={!data ? "loading" : err ? "error" : "ready"}') }],
    ["/fleet 只剩 ready", { ...inputs, fleetSource: inputs.fleetSource.replace(/data-page-state=\{[^}]*\}/, 'data-page-state={"ready"}') }],
    ["/projects 退回自绘报错框", { ...inputs, projectsSource: inputs.projectsSource.replace(/<ErrorState\s+data-testid="projects-load-error"/, '<section className="p-4" data-testid="projects-load-error"') }],
    ["/machines 的 ErrorState 丢了重试", { ...inputs, machinesSource: inputs.machinesSource.replace(/data-testid="machines-error"\s+message=\{t\("machines\.rosterError"\)\}\s+onRetry=\{\(\) => void loadRoster\(\)\}/, 'data-testid="machines-error" message={t("machines.rosterError")}') }],
  ];
  for (const [label, broken] of routeCases) {
    const r = gate.evaluateMobilePageState(broken);
    assert.equal(r.ok, false, `${label} 应被判红`);
    assert.ok(
      r.problems.some((p) => p.includes("data-page-state") || p.includes("ErrorState") || p.includes("onRetry")),
      `${label} 的问题应指向页面态/报错框：${r.problems.join("；")}`,
    );
  }
});
