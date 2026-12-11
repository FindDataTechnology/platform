// End-to-end arm of the mechanism, without express or a database:
// manifest.fragment.json (built by build.mjs) → validatePackManifest green →
// materialize to a real temp tree → the REAL host handler serves it (ac-pnd-1)
// → removing the pack makes the same URL 404 (ac-pnd-2).
//
// Run inside this directory: node --test pack.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..", "..", "..", "..");
const { validatePackManifest } = await import(join(REPO, "lib", "pack-manifest.js"));
const { materializeDashboardAssets, planDashboardAssets, removeDashboardAssets } = await import(
  join(REPO, "lib", "pack-dashboard-spec.js")
);
const { registerPackDashboardRoutes } = await import(join(REPO, "facet", "pack-dashboard-routes.js"));

const fragment = JSON.parse(readFileSync(join(HERE, "manifest.fragment.json"), "utf8"));

/** The smallest valid pack manifest carrying the built dashboard section. */
function packManifest() {
  return {
    id: "tide-coding-fleet",
    name: "潮汐开发舰队",
    description: "fixture pack carrying the tide dashboard",
    mcpServers: [],
    // A pack must carry at least one reference; the fixture's own skill keeps
    // the manifest otherwise minimal.
    skills: [{ name: "tide-status", description: "读波次进度", content: "# tide status" }],
    ...fragment,
  };
}

function fakeRes() {
  return {
    statusCode: 200,
    headers: {},
    ended: false,
    sentFile: null,
    status(code) { this.statusCode = code; return this; },
    setHeader(n, v) { this.headers[n] = v; return this; },
    end() { this.ended = true; return this; },
    sendFile(file, opts) { this.sentFile = { file, opts }; return this; },
  };
}

function mount(installed) {
  const app = { routes: [], get(path, handler) { this.routes.push({ path, handler }); } };
  registerPackDashboardRoutes(app, {
    getInstalledPack: (id) => (installed && id === "tide-coding-fleet" ? installed : null),
    rootDir: ROOT,
  });
  return app.routes[0].handler;
}

const ROOT = mkdtempSync(join(tmpdir(), "tide-dashboard-pack-"));
test.after(() => rmSync(ROOT, { recursive: true, force: true }));

test("4.2 the built fragment validates as a pack manifest (pack 校验绿)", () => {
  assert.deepEqual(validatePackManifest(packManifest()), []);
});

test("4.2 web/ is current with web-src/ (build.mjs --check)", () => {
  // A committed artifact that drifted from its source is how a "small fix"
  // ships a dashboard nobody rebuilt.
  execFileSync(process.execPath, [join(HERE, "build.mjs"), "--check"], { cwd: HERE, stdio: "pipe" });
});

test("ac-pnd-1 installed pack → 200 + sandbox CSP + no allow-same-origin + zero credentials", async () => {
  const manifest = packManifest();
  const installed = { manifest };
  const plan = planDashboardAssets(manifest.dashboard);
  assert.equal(plan.ok, true);
  assert.ok(plan.totalBytes <= 2 * 1024 * 1024, `${plan.totalBytes} bytes`);
  materializeDashboardAssets({ root: join(ROOT, "tide-coding-fleet"), plan });

  const handler = mount(installed);
  const res = fakeRes();
  await handler({ params: { packId: "tide-coding-fleet", 0: "" } }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Content-Type"], "text/html; charset=utf-8");
  assert.match(res.headers["Content-Security-Policy"], /sandbox/);
  assert.match(res.headers["Content-Security-Policy"], /allow-scripts/);
  assert.doesNotMatch(res.headers["Content-Security-Policy"], /allow-same-origin/);
  assert.doesNotMatch(Object.keys(res.headers).join(",").toLowerCase(), /authorization|token|credential/);
  assert.equal(res.sentFile.file, join("web", "index.html"));
});

test("ac-pnd-2 uninstalled pack → the same URL is 404", async () => {
  const manifest = packManifest();
  materializeDashboardAssets({ root: join(ROOT, "tide-coding-fleet"), plan: planDashboardAssets(manifest.dashboard) });
  removeDashboardAssets(join(ROOT, "tide-coding-fleet"));
  const handler = mount(null); // the row is gone
  const res = fakeRes();
  await handler({ params: { packId: "tide-coding-fleet", 0: "" } }, res);
  assert.equal(res.statusCode, 404);
  assert.equal(res.sentFile, null);
});

test("the app is a pure static SPA: no server-side entry, no baked domain", () => {
  const files = fragment.dashboard.files;
  assert.deepEqual(Object.keys(files).sort(), ["web/app.css", "web/app.js", "web/core.mjs", "web/index.html"]);
  const all = Object.values(files).join("\n");
  assert.doesNotMatch(all, /https?:\/\/[a-z0-9.-]+\.[a-z]{2,}/i, "no hardcoded deployment domain");
  assert.doesNotMatch(all, /require\(|createServer|listen\(/);
});
