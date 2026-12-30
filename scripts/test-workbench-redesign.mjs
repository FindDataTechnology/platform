// redesign-tide-workbench P1–P3 contract checks (pure, no browser needed).
// Run: node --test scripts/test-workbench-redesign.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { registerHooks } from "node:module";

// workbench.ts uses Vite-style extensionless relative imports; teach node --test
// to resolve them to .ts so the pure projections can be exercised directly.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.startsWith(".") && !/\.[a-z0-9]+$/i.test(specifier)) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw err;
    }
  },
});

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { FACTORY_LANDING, FACTORY_PRESETS, FACTORY_PRESET_SLUG, NAV_ZONES, resolveLayout } =
  await import("../packages/core/src/lib/surfaces.ts");
const { objectUrl, parseFocus } = await import("../web/src/lib/object-links.ts");
const wb = await import("../web/src/lib/workbench.ts");

test("D1 five zones are the single presentation order and cover the factory nav", () => {
  assert.deepEqual(NAV_ZONES.map((z) => z.id), ["workbench", "chat", "assets", "capabilities", "run"]);
  assert.deepEqual(FACTORY_PRESETS[FACTORY_PRESET_SLUG].nav, NAV_ZONES.flatMap((z) => z.slugs));
  assert.equal(FACTORY_PRESETS[FACTORY_PRESET_SLUG].nav[0], "workbench");
  assert.equal(FACTORY_PRESETS.simple.nav[0], "workbench");
});

test("D2 default landing is /workbench, hidden workbench falls back to a visible surface", () => {
  assert.equal(FACTORY_LANDING, "/workbench");
  assert.equal(resolveLayout({}, {}).landing, "/workbench");
  const hidden = resolveLayout(
    { deployment: { preset: FACTORY_PRESETS[FACTORY_PRESET_SLUG], hidden: ["workbench"] } },
    {},
  );
  assert.equal(hidden.nav.includes("workbench"), false);
  assert.equal(hidden.landing, "/chat");
});

test("D4 workbench projections never fake zero, sum unrelated sources, or hide failure", () => {
  const item = (id, bucket) => ({ itemRef: id, bucket, title: id, actions: [] });
  const payload = {
    lanes: [
      { id: "a", status: "ok", items: [item("w1", "waiting"), item("i1", "inflight")] },
      { id: "b", status: "ok", items: [item("w2", "waiting"), item("w3", "waiting"), item("w4", "waiting"), item("w5", "waiting"), item("w6", "waiting")] },
      { id: "c", status: "error", items: [] },
    ],
  };
  assert.equal(wb.waitingCount(payload), 6);
  assert.equal(wb.topWaiting(payload, 5).length, 5, "cap at five");
  assert.equal(wb.inflightCount(payload), 1);
  assert.deepEqual(wb.failedInboxLanes(payload).map((l) => l.id), ["c"]);
  assert.deepEqual(wb.summarizeFlows([
    { id: "f1", state: "running" },
    { id: "f2", state: "failed" },
    { id: "f3", state: "done", flow: { verdict: { outcome: "pass" } } },
  ]), { active: 1, blocked: 1 });
  assert.deepEqual(wb.summarizeMachines([{ deviceId: "m1", health: { silence: "online" } }, { deviceId: "m2", health: { silence: "silent" } }]),
    { total: 2, online: 1, offline: [{ deviceId: "m2", health: { silence: "silent" } }] });
  const cronUnloaded = wb.summarizeCron([], false);
  assert.equal(cronUnloaded.loaded, false);
  assert.equal(cronUnloaded.total, 0);
  const cron = wb.summarizeCron([{ id: "c1", state: "running" }, { id: "c2", state: "failed" }], true);
  assert.equal(cron.running, 1);
  assert.deepEqual(cron.failed.map((j) => j.id), ["c2"]);
  assert.deepEqual(wb.projectOverviewCounts({ sessions: { ok: true, value: 3 }, tasks: { ok: false, value: 9 } }),
    { sessions: 3, tasks: null, pending: null });
  assert.equal(wb.asOfLabel(null), null);
  assert.match(wb.asOfLabel(Date.now(), "en-US"), /^\d{2}:\d{2}/);
});

test("D4 workbench page wires all four blocks and existing read surfaces only", () => {
  const page = fs.readFileSync(path.join(ROOT, "web/src/pages/WorkbenchPage.tsx"), "utf8");
  for (const id of ["workbench-waiting", "workbench-active", "workbench-blocked", "workbench-workspace"]) {
    assert.ok(page.includes(id), `${id} block is rendered`);
  }
  for (const ep of ["/api/flows/board", "/api/fleets", "/api/machines", "/api/projects/"]) {
    assert.ok(page.includes(ep), `uses existing read surface ${ep}`);
  }
  assert.equal(page.includes("/api/workbench"), false, "no new heavy aggregate endpoint");
});

test("D5 six new object kinds round-trip through objectUrl and parseFocus", () => {
  const cases = [
    ["project", "p 1", "/projects?focus=project:p%201"],
    ["session", "s/1", "/chat/s%2F1"],
    ["task", "t1", "/tasks?focus=task:t1"],
    ["flow-card", "f1", "/flows?focus=flow-card:f1"],
    ["machine", "m1", "/machines?focus=machine:m1"],
    ["resource", "r1", "/resources?focus=resource:r1"],
  ];
  for (const [kind, id, expected] of cases) {
    const href = objectUrl(kind, id, {});
    assert.equal(href, expected, `${kind} address`);
    const focus = parseFocus(new URL(href, "http://x").searchParams.get("focus") ?? `${kind}:${id}`);
    assert.equal(focus?.kind, kind);
    assert.equal(focus?.addressable, true);
  }
});

test("D5 shared read-only object inspector consumes /api/objects and is wired into all five focus pages", () => {
  const focus = fs.readFileSync(path.join(ROOT, "web/src/components/ObjectFocus.tsx"), "utf8");
  assert.ok(focus.includes("/api/objects/") && focus.includes("encodeURIComponent(kind)") && focus.includes("encodeURIComponent(id)"));
  assert.ok(focus.includes('data-testid="object-inspector"'));
  assert.ok(focus.includes('data-testid="object-focus-unavailable"'));
  for (const [page, kind] of [
    ["ProjectsPage.tsx", "project"],
    ["TasksPage.tsx", "task"],
    ["FlowBoardPage.tsx", "flow-card"],
    ["MachinesPage.tsx", "machine"],
    ["ResourcesPage.tsx", "resource"],
  ]) {
    const src = fs.readFileSync(path.join(ROOT, "web/src/pages", page), "utf8");
    assert.ok(src.includes(`<ObjectFocusInspector`) && src.includes(`kind="${kind}"`), `${page} renders the object inspector`);
  }
});

test("D6 sidebar renders five zones from the registry with no hardcoded comm entry", () => {
  const sidebar = fs.readFileSync(path.join(ROOT, "web/src/components/Sidebar.tsx"), "utf8");
  assert.equal(sidebar.includes("COMM_NAV_ENTRY"), false);
  for (const id of ["workbench", "chat", "assets", "capabilities", "run"]) {
    assert.ok(sidebar.includes("nav-zone-group-"), "zone group testid present");
    assert.ok(sidebar.includes(`nav-zone-${id}`) || sidebar.includes("zone.id"), "zone rendering is data-driven");
  }
  assert.ok(sidebar.includes("NAV_ZONES"), "sidebar consumes NAV_ZONES");
});
