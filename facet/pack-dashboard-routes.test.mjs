// Tests for the pack dashboard host route (openspec: pack-native-dashboards
// tasks 3.1/3.2/5.1). Run: node --test facet/pack-dashboard-routes.test.mjs
//
// No express needed: the route is mounted through a fake `app` and driven with
// a fake req/res, while the FILE BYTES come from a real temp directory. That
// keeps the containment and header assertions honest (real fs, real symlink)
// without pulling node_modules — the express wiring itself is exercised by CI.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const {
  DASHBOARD_CSP,
  dashboardAssetHeaders,
  dashboardContentType,
  registerPackDashboardRoutes,
  resolveDashboardAssetPath,
  resolveDashboardFile,
} = await import("./pack-dashboard-routes.js");
const { dashboardRootFor, materializeDashboardAssets, planDashboardAssets } = await import(
  "../lib/pack-dashboard-spec.js"
);

const HTML = "<!doctype html><title>tide</title><script src=app.js></script>";
const JS = "console.log('tide');\n";
const CSS = "body{margin:0}";

const section = () => ({
  entry: "web/index.html",
  assetsDir: "web/",
  title: "Tide Dashboard",
  files: { "web/index.html": HTML, "web/app.js": JS, "web/app.css": CSS },
});

function fakeApp() {
  const routes = [];
  return { routes, get(path, handler) { routes.push({ path, handler }); } };
}

function fakeRes() {
  return {
    statusCode: 200,
    headers: {},
    ended: false,
    sentFile: null,
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name] = value; return this; },
    end() { this.ended = true; return this; },
    sendFile(file, opts) { this.sentFile = { file, opts }; return this; },
    set type(v) { this.headers["Content-Type"] = v; },
  };
}

// Drive the real registered handler for a given URL path (the part after
// /api/pack-dashboard/<packId>/).
async function call(packId, urlPath) {
  const app = fakeApp();
  registerPackDashboardRoutes(app, {
    getInstalledPack: (id) => (id === "tide-coding-fleet" ? { manifest: { dashboard: section() } } : null),
    rootDir: FIXTURE.dir,
  });
  const res = fakeRes();
  await app.routes[0].handler({ params: { packId, 0: urlPath } }, res);
  return res;
}

const FIXTURE = { dir: null, root: null };
// Built eagerly: node:test's top-level `before` hook is not guaranteed to run
// before the tests registered above it, and a fixture that silently misses is
// a test that tests 404s.
{
  FIXTURE.dir = mkdtempSync(join(tmpdir(), "pack-dash-route-"));
  FIXTURE.root = dashboardRootFor(FIXTURE.dir, "tide-coding-fleet");
  materializeDashboardAssets({ root: FIXTURE.root, plan: planDashboardAssets(section()) });
  // A file the pack carries but the dashboard did NOT declare — still inside
  // the pack's dashboard root is impossible by construction, so plant one in a
  // sibling assets dir to prove the assetsDir boundary is enforced on requests.
  mkdirSync(join(FIXTURE.root, "skills", "s1"), { recursive: true });
  writeFileSync(join(FIXTURE.root, "skills", "s1", "SKILL.md"), "secret");
}
test.after(() => rmSync(FIXTURE.dir, { recursive: true, force: true }));

test("3.1 a declared asset is served with the sandbox CSP (standalone channel)", async () => {
  const res = await call("tide-coding-fleet", "web/index.html");
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Content-Type"], "text/html; charset=utf-8");
  assert.equal(res.headers["Content-Security-Policy"], "sandbox allow-scripts");
  assert.equal(res.headers["Content-Security-Policy"], DASHBOARD_CSP);
  assert.doesNotMatch(res.headers["Content-Security-Policy"], /allow-same-origin/);
  assert.equal(res.sentFile.file, join("web", "index.html"));
  // The root is the REALPATH (macOS /var → /private/var), which is the point:
  // sendFile is handed the resolved root, never the declared one.
  assert.equal(res.sentFile.opts.dotfiles, "deny");
  assert.ok(res.sentFile.opts.root.endsWith(join("", "tide-coding-fleet")), res.sentFile.opts.root);
});

test("ac-pnd-1 the bare pack URL serves the declared entry", async () => {
  const res = await call("tide-coding-fleet", "");
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Content-Type"], "text/html; charset=utf-8");
  assert.equal(res.sentFile.file, join("web", "index.html"));
});

test("3.2 MIME whitelist: js/css inline, unknown becomes an opaque attachment", async () => {
  assert.deepEqual(dashboardContentType("web/app.js"), { type: "text/javascript; charset=utf-8", inline: true });
  assert.deepEqual(dashboardContentType("web/app.css"), { type: "text/css; charset=utf-8", inline: true });
  const bin = dashboardContentType("web/payload.wasm");
  assert.equal(bin.inline, false);
  assert.equal(bin.type, "application/octet-stream");

  const res = await call("tide-coding-fleet", "web/app.js");
  assert.equal(res.headers["Content-Type"], "text/javascript; charset=utf-8");
  assert.match(res.headers["Content-Disposition"], /^inline;/);
});

test("3.2 zero credential injection: no auth/identity header is ever emitted", async () => {
  const res = await call("tide-coding-fleet", "web/index.html");
  const names = Object.keys(res.headers).join(",").toLowerCase();
  assert.doesNotMatch(names, /authorization|token|credential|cookie|x-facet-user/);
  assert.equal(Object.values(res.headers).join(",").includes("Bearer"), false);
});

test("3.1 unknown / uninstalled pack is 404 (ac-pnd-2: uninstall closes the URL)", async () => {
  const res = await call("not-installed", "web/index.html");
  assert.equal(res.statusCode, 404);
  assert.equal(res.sentFile, null);
});

test("3.1 traversal is refused before touching the filesystem", async () => {
  for (const bad of ["../etc/passwd", "web/../../etc/passwd", "/etc/passwd", "web\\..\\x"]) {
    const res = await call("tide-coding-fleet", bad);
    assert.ok([403, 404].includes(res.statusCode), `${bad} → ${res.statusCode}`);
    assert.equal(res.sentFile, null, bad);
  }
});

test("3.1 dotfiles are 403 even when they exist on disk", async () => {
  writeFileSync(join(FIXTURE.root, "web", ".env"), "SECRET=1");
  const res = await call("tide-coding-fleet", "web/.env");
  assert.equal(res.statusCode, 403);
  assert.equal(res.sentFile, null);
});

test("3.1 in-root but outside assetsDir is refused (cross-tree masquerade)", async () => {
  const res = await call("tide-coding-fleet", "skills/s1/SKILL.md");
  assert.equal(res.statusCode, 403);
  assert.equal(res.sentFile, null);
});

test("3.1 lexical + realpath containment: a symlink out of the root is refused", async () => {
  const outside = join(FIXTURE.dir, "outside.txt");
  writeFileSync(outside, "outside");
  symlinkSync(outside, join(FIXTURE.root, "web", "escape.txt"));
  const res = await call("tide-coding-fleet", "web/escape.txt");
  assert.equal(res.statusCode, 403);
  assert.equal(res.sentFile, null);
});

test("3.1 a missing declared file is an honest 404, not a directory listing", async () => {
  const res = await call("tide-coding-fleet", "web/missing.html");
  assert.equal(res.statusCode, 404);
  assert.equal(res.sentFile, null);
});

test("3.1 request resolution is a pure function (no fs, no manifest mutation)", () => {
  const ok = resolveDashboardAssetPath({ urlPath: "", assetsDir: "web/", entry: "web/index.html" });
  assert.deepEqual(ok, { ok: true, path: "web/index.html", rel: "index.html" });

  assert.equal(resolveDashboardAssetPath({ urlPath: "x", assetsDir: "", entry: "web/index.html" }).status, 404);
  assert.equal(resolveDashboardAssetPath({ urlPath: "README.md", assetsDir: "web/", entry: "web/index.html" }).code, "dashboard_outside_assets");
});

test("3.1 resolveDashboardFile refuses a lexical escape with no fs dependency on the target", async () => {
  const res = await resolveDashboardFile({ root: FIXTURE.root, relPath: "../outside.txt" });
  assert.deepEqual(res, { ok: false, status: 403 });
});

test("3.2 header builder is the single place CSP/MIME/disposition come from", () => {
  const headers = dashboardAssetHeaders("web/index.html");
  assert.equal(headers["Content-Security-Policy"], DASHBOARD_CSP);
  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.equal(headers["Referrer-Policy"], "no-referrer");
  assert.match(headers["Content-Disposition"], /^inline;/);

  const bin = dashboardAssetHeaders("web/x.bin");
  assert.match(bin["Content-Disposition"], /^attachment;/);
  assert.equal(bin["Content-Type"], "application/octet-stream");
});

test("3.3 the module mounts both the bare and the wildcard path", () => {
  const app = fakeApp();
  registerPackDashboardRoutes(app, { getInstalledPack: () => null });
  assert.deepEqual(app.routes.map((r) => r.path), ["/api/pack-dashboard/:packId", "/api/pack-dashboard/:packId/*"]);
});
