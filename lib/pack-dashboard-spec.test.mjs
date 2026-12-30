// Tests for the pack-native dashboard section (openspec: pack-native-dashboards
// tasks 1.1–1.3). Run: node --test lib/pack-dashboard-spec.test.mjs
//
// The three negative arms the task names (entry traversal / url key /
// assetsDir escape) each fail on their OWN error, not on a shared generic
// rejection — a validator that rejects everything is as useless as one that
// accepts everything.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const {
  DASHBOARD_LIMITS,
  DASHBOARD_SECTION_KEYS,
  dashboardDisclosure,
  dashboardRootFor,
  materializeDashboardAssets,
  normalizeAssetsDir,
  planDashboardAssets,
  readDashboardAudit,
  removeDashboardAssets,
  validateDashboardSection,
} = await import("./pack-dashboard-spec.js");
const { validatePackManifest, PACK_LIMITS } = await import("./pack-manifest.js");

const HTML = "<!doctype html><html><body><div id=app></div><script src=app.js></script></body></html>";
const JS = "export const boot = () => 1;\n";

const legal = () => ({
  entry: "web/index.html",
  assetsDir: "web/",
  title: "Tide Dashboard",
  height: 640,
  files: { "web/index.html": HTML, "web/app.js": JS },
});

const texts = (errs) => errs.map((e) => `${e.entry ?? ""}:${e.error}`).join(" | ");

test("1.1 legal declaration validates, plans, and discloses", () => {
  const section = legal();
  assert.deepEqual(validateDashboardSection(section), []);
  const plan = planDashboardAssets(section);
  assert.equal(plan.ok, true);
  assert.equal(plan.fileCount, 2);
  assert.equal(plan.assetsDir, "web");
  assert.equal(plan.entry, "web/index.html");
  // rel is what the host URL addresses: assetsDir is stripped.
  assert.deepEqual(plan.files.map((f) => f.rel), ["app.js", "index.html"]);
  assert.match(plan.files[0].sha256, /^[0-9a-f]{64}$/);

  const d = dashboardDisclosure(section);
  assert.equal(d.present, true);
  assert.equal(d.valid, true);
  assert.equal(d.title, "Tide Dashboard");
  assert.equal(d.fileCount, 2);
  assert.equal(d.bytes, Buffer.byteLength(HTML) + Buffer.byteLength(JS));
});

test("1.1 negative arm A: entry traversal is red on its own entry", () => {
  const errs = validateDashboardSection({ ...legal(), entry: "../../etc/passwd" });
  assert.ok(errs.length > 0);
  assert.ok(errs.some((e) => e.entry === "dashboard.entry" && /relative path inside the pack/.test(e.error)), texts(errs));
});

test("1.1 negative arm A2: entry inside the pack but outside assetsDir is red", () => {
  const errs = validateDashboardSection({ ...legal(), entry: "skills/s1/SKILL.md" });
  assert.ok(
    errs.some((e) => e.entry === "dashboard.entry" && /must live inside dashboard\.assetsDir/.test(e.error)),
    texts(errs),
  );
});

test("1.1 negative arm B: a url/credential key is red, at any depth", () => {
  const top = validateDashboardSection({ ...legal(), url: "https://evil.example" });
  assert.ok(top.some((e) => e.entry === "dashboard.url" && /data-access key/.test(e.error)), texts(top));

  const nested = validateDashboardSection({
    ...legal(),
    files: { "web/index.html": HTML },
    meta: { apiKey: "x" },
  });
  assert.ok(nested.some((e) => /data-access key/.test(e.error)), texts(nested));
  // `meta` itself is an unknown key too — both reasons are named.
  assert.ok(nested.some((e) => e.entry === "dashboard" && /unknown key 'meta'/.test(e.error)), texts(nested));
});

test("1.1 negative arm C: assetsDir escape / absolute / root are red", () => {
  for (const bad of ["../outside", "/etc", "./", ""]) {
    const errs = validateDashboardSection({ ...legal(), assetsDir: bad });
    assert.ok(
      errs.some((e) => e.entry === "dashboard.assetsDir" && /relative directory inside the pack/.test(e.error)),
      `${JSON.stringify(bad)} → ${texts(errs)}`,
    );
  }
});

test("1.1 dotfiles are refused as assets and as entry", () => {
  const errs = validateDashboardSection({
    ...legal(),
    files: { "web/index.html": HTML, "web/.env": "SECRET=1" },
  });
  assert.ok(errs.some((e) => /must not be a dotfile/.test(e.error)), texts(errs));
});

test("1.1 entry must be carried by files (a dangling pointer is not installable)", () => {
  const errs = validateDashboardSection({ ...legal(), files: { "web/app.js": JS } });
  assert.ok(
    errs.some((e) => e.code === "dashboard_entry_missing" && /not among dashboard\.files/.test(e.error)),
    texts(errs),
  );
});

test("1.2 size ceiling names the limit AND the actual value", () => {
  // Each file is under the per-file cap; the aggregate crosses the total cap,
  // so this arm proves the TOTAL gate, not the per-file one.
  const chunk = "x".repeat(DASHBOARD_LIMITS.maxDashboardFileChars);
  const count = Math.ceil(DASHBOARD_LIMITS.maxDashboardBytes / chunk.length) + 1;
  const files = { "web/index.html": HTML };
  for (let i = 0; i < count; i++) files[`web/chunk-${i}.js`] = chunk;
  const errs = validateDashboardSection({ ...legal(), files });
  const err = errs.find((e) => e.code === "dashboard_too_large");
  assert.ok(err, texts(errs));
  assert.match(err.error, new RegExp(String(DASHBOARD_LIMITS.maxDashboardBytes)));
  assert.match(err.error, new RegExp(String(count * chunk.length + HTML.length)));
  assert.equal(PACK_LIMITS.maxDashboardBytes, DASHBOARD_LIMITS.maxDashboardBytes);
});

test("1.2 manifest validator: dashboard is optional and coexists with console", () => {
  const base = () => ({
    name: "p",
    description: "d",
    skills: [{ name: "s1", description: "x", content: "body" }],
    mcpServers: [],
  });
  // Absent ⇒ byte-identical behaviour (the whole existing corpus).
  assert.deepEqual(validatePackManifest(base()), []);

  // dashboard alone.
  assert.deepEqual(validatePackManifest({ ...base(), dashboard: legal() }), []);

  // dashboard + console together: neither is degraded into the other.
  const both = validatePackManifest({
    ...base(),
    console: { blocks: [{ block: "kpi" }] },
    dashboard: legal(),
  });
  assert.deepEqual(both, []);

  // A broken dashboard is red through the same validator (one pipeline).
  const bad = validatePackManifest({ ...base(), dashboard: { ...legal(), url: "https://x" } });
  assert.ok(bad.some((e) => /data-access key/.test(e.error)), texts(bad));
});

test("1.3 one spec: only lib/pack-dashboard-spec.js defines the section rules", () => {
  const root = new URL("../", import.meta.url);
  const spec = readFileSync(new URL("./pack-dashboard-spec.js", import.meta.url), "utf8");
  assert.ok(spec.includes("export function validateDashboardSection"));
  assert.deepEqual(DASHBOARD_SECTION_KEYS, ["entry", "assetsDir", "title", "height", "files", "requiredGroups"]);

  // The two consumers import the module — neither re-declares the rules.
  for (const rel of ["pack-store.js", "facet/pack-dashboard-routes.js"]) {
    const src = readFileSync(new URL(rel, root), "utf8");
    assert.match(src, /pack-dashboard-spec\.js/, `${rel} must import the shared spec`);
    assert.equal(
      /export\s+(const|function)\s+(DASHBOARD_LIMITS|validateDashboardSection|planDashboardAssets)/.test(src),
      false,
      `${rel} must not define a second copy of the dashboard rules`,
    );
  }
});

test("2.1 real-fs materialization writes bytes + per-file hashes, then reconciles an upgrade", () => {
  const dir = mkdtempSync(join(tmpdir(), "pack-dash-"));
  try {
    const root = dashboardRootFor(dir, "tide-coding-fleet");
    const plan = planDashboardAssets(legal());
    const first = materializeDashboardAssets({ root, plan });
    assert.equal(first.fileCount, 2);
    assert.equal(existsSync(join(root, "web/index.html")), true);
    assert.equal(readFileSync(join(root, "web/app.js"), "utf8"), JS);

    const audit = readDashboardAudit(root);
    assert.equal(audit.title, "Tide Dashboard");
    assert.equal(audit.files.length, 2);
    assert.equal(audit.files.find((f) => f.path === "web/index.html").sha256, plan.files.find((f) => f.path === "web/index.html").sha256);
    assert.match(audit.hash, /^[0-9a-f]{64}$/);

    // Upgrade drops app.js: the stale executable must not survive at the URL.
    const next = planDashboardAssets({ ...legal(), files: { "web/index.html": HTML, "web/app.css": "body{margin:0}" } });
    const second = materializeDashboardAssets({ root, plan: next });
    assert.deepEqual(second.removed, ["web/app.js"]);
    assert.equal(existsSync(join(root, "web/app.js")), false);
    assert.equal(existsSync(join(root, "web/app.css")), true);

    // Declaration removed entirely: the tree goes with it (uninstall path).
    assert.equal(materializeDashboardAssets({ root, plan: null }), null);
    assert.equal(existsSync(root), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("2.1 traversal can never be written even if a caller fabricates a plan", () => {
  const dir = mkdtempSync(join(tmpdir(), "pack-dash-"));
  try {
    const root = join(dir, "p");
    assert.throws(
      () =>
        materializeDashboardAssets({
          root,
          plan: { ok: true, title: "t", entry: "web/index.html", assetsDir: "web", files: [{ path: "../escape.js", text: "x", bytes: 1, sha256: "0" }] },
        }),
      /outside its root/,
    );
    assert.equal(existsSync(join(dir, "escape.js")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("normalizeAssetsDir trims the trailing slash and refuses escapes", () => {
  assert.equal(normalizeAssetsDir("web/"), "web");
  assert.equal(normalizeAssetsDir("./web/"), "web");
  assert.equal(normalizeAssetsDir("a/b/"), "a/b");
  assert.equal(normalizeAssetsDir("../web"), null);
  assert.equal(normalizeAssetsDir(""), null);
});

test("removeDashboardAssets is idempotent", () => {
  const dir = mkdtempSync(join(tmpdir(), "pack-dash-"));
  try {
    const root = join(dir, "p");
    assert.deepEqual(removeDashboardAssets(root), { removed: false });
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "x.txt"), "x");
    assert.deepEqual(removeDashboardAssets(root), { removed: true });
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
