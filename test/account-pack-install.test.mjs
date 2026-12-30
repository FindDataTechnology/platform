// account-scoped-pack-install 1.1 — owner table + migration + dual read.
//
// Every case runs against a REAL migrated sqlite file: a fake db would pass a
// migration that never ran. The negative the change exists for is isolation —
// the same pack id installed by two owners is two rows, and one owner's list
// never contains the other's.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const TMP = mkdtempSync(path.join(tmpdir(), "account-pack-install-"));
process.env.DB_PATH = path.join(TMP, "app.db");
process.env.PLATFORM_DATA_DIR = path.join(TMP, "data");
const quietLog = console.log;
console.log = () => {};
const db = await import("../db.js");
await db.initDb();
console.log = quietLog;
const packStore = await import("../pack-store.js");
const { DASHBOARD_STORE_SUBDIR, dashboardRootFor, readDashboardAudit } = await import("../lib/pack-dashboard-spec.js");
const { hashTree } = await import("../lib/applied-ledger.js");

test.after(() => rmSync(TMP, { recursive: true, force: true }));

const A = "alice@example.com";
const B = "bob@example.com";

test("migration creates pack_installs with the owner composite key", () => {
  const tables = db
    .getDb()
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='pack_installs'")
    .all();
  assert.equal(tables.length, 1, "pack_installs must exist after migration");
  assert.ok(db.SCHEMA_HEAD >= 156, `SCHEMA_HEAD should be >= 156, got ${db.SCHEMA_HEAD}`);
  const cols = db.getDb().prepare("PRAGMA table_info(pack_installs)").all().map((c) => c.name);
  for (const want of ["owner_kind", "owner_id", "pack_id", "name", "version", "manifest", "report", "source", "installed_at", "updated_at"]) {
    assert.ok(cols.includes(want), `pack_installs missing column ${want}`);
  }
  const pk = db.getDb().prepare("PRAGMA table_info(pack_installs)").all().filter((c) => c.pk > 0);
  assert.deepEqual(
    pk.map((c) => c.name),
    ["owner_kind", "owner_id", "pack_id"],
    "unique key is (owner_kind, owner_id, pack_id)",
  );
});

test("account install round-trips and is isolated per owner", () => {
  const made = db.upsertPackInstall({
    packId: "iso-pack",
    ownerId: A.toUpperCase(), // normalized on write
    name: "Iso Pack",
    version: 1,
    manifest: { name: "Iso Pack", version: 1 },
    report: { skills: [] },
    source: "market",
  });
  assert.equal(made.packId, "iso-pack");
  assert.equal(made.ownerKind, "account");
  assert.equal(made.ownerId, A, "owner id is normalized like every identity column");

  db.upsertPackInstall({ packId: "iso-pack", ownerId: B, name: "Iso Pack", version: 2, manifest: {}, report: {} });

  assert.equal(db.listPackInstalls(A).length, 1);
  assert.equal(db.listPackInstalls(B).length, 1);
  assert.equal(db.getPackInstall("iso-pack", A).version, 1);
  assert.equal(db.getPackInstall("iso-pack", B).version, 2);
  assert.deepEqual(db.listPackInstalls(A).map((r) => r.packId), ["iso-pack"]);
});

test("upsert is idempotent on (owner_kind, owner_id, pack_id)", () => {
  const first = db.upsertPackInstall({ packId: "idem", ownerId: A, name: "Idem", version: 1, manifest: { v: 1 }, report: {} });
  const second = db.upsertPackInstall({ packId: "idem", ownerId: A, name: "Idem", version: 2, manifest: { v: 2 }, report: {}, source: "bundle" });
  assert.equal(db.listPackInstalls(A).length, 2, "no duplicate row for the same owner+pack"); // iso-pack + idem
  assert.equal(second.version, 2);
  assert.deepEqual(second.manifest, { v: 2 });
  assert.equal(second.source, "bundle");
  assert.equal(second.installedAt, first.installedAt, "installed_at survives an upgrade");
  assert.equal(db.getPackInstall("idem", B), null, "another owner sees nothing");
});

test("source stays a closed set: unknown degrades to market", () => {
  const row = db.upsertPackInstall({ packId: "src", ownerId: A, name: "S", version: 1, manifest: {}, report: {}, source: "unknown" });
  assert.equal(row.source, "market");
});

test("old read path unchanged: installed_packs rows stay visible to listInstalledPacks", () => {
  db.upsertInstalledPack({ packId: "builtin-knowledge", name: "Knowledge", version: 1, manifest: {}, report: {}, source: "builtin" });
  assert.ok(db.listInstalledPacks().some((p) => p.packId === "builtin-knowledge"));
  // The new table being empty for a fresh owner must not hide the public layer.
  const effective = db.listEffectiveInstalledPacks("nobody@example.com");
  assert.ok(effective.some((p) => p.packId === "builtin-knowledge"), "builtin layer stays visible to every owner");
  assert.deepEqual(db.listPackInstalls("nobody@example.com"), [], "the account layer itself starts empty");
});

test("effective read: account layer wins over the public layer on the same pack id", () => {
  db.upsertInstalledPack({ packId: "overlap", name: "Overlap", version: 9, manifest: { from: "builtin" }, report: {}, source: "builtin" });
  db.upsertPackInstall({ packId: "overlap", ownerId: B, name: "Overlap", version: 3, manifest: { from: "account" }, report: {}, source: "market" });

  const mine = db.listEffectiveInstalledPacks(B).find((p) => p.packId === "overlap");
  assert.equal(mine.version, 3, "account layer wins");
  assert.equal(mine.ownerKind, "account");

  const other = db.listEffectiveInstalledPacks(A).find((p) => p.packId === "overlap");
  assert.equal(other.version, 9, "a different owner still sees the public layer");
  assert.equal(other.ownerKind, "builtin");
});

test("deletePackInstall removes only that owner's row", () => {
  assert.equal(db.deletePackInstall("iso-pack", A), true);
  assert.equal(db.getPackInstall("iso-pack", A), null);
  assert.ok(db.getPackInstall("iso-pack", B), "the other owner's row survives");
  assert.equal(db.deletePackInstall("iso-pack", A), false, "second delete is a no-op");
});

test("empty owner id is refused rather than silently scoped to ''", () => {
  assert.equal(db.getPackInstall("iso-pack", ""), null);
  assert.throws(() => db.upsertPackInstall({ packId: "x", ownerId: "  ", name: "X", version: 1, manifest: {}, report: {} }), /owner/i);
});

// ── 1.2 rematerialize-from-db ────────────────────────────────────────────────
// A pod's disk is a cache. These tests wipe the materialized trees and prove
// the install set comes back FROM THE ROWS — file-level hash compared against
// what the install row recorded, never against "the plan says so".

const DASH_V1 = {
  entry: "web/index.html",
  assetsDir: "web/",
  title: "Account deck",
  height: 480,
  files: { "web/index.html": "<!doctype html><title>deck v1</title>", "web/app.js": "export const v = 1;\n" },
};
const SKILL_FILES = { "references/x.md": "# ref v1\n" };

function manifestWithDashboard(packId, dashboard = DASH_V1, versionLabel = "v1") {
  return {
    name: `Deck ${packId}`,
    description: `${versionLabel} fixture`,
    skills: [
      {
        name: `skill-${packId}`,
        description: "tree skill",
        content: `# body ${versionLabel}\n`,
        files: SKILL_FILES,
      },
    ],
    dashboard,
  };
}

const dataDir = process.env.PLATFORM_DATA_DIR;
const packSkillsDir = (packId) => path.join(dataDir, "custom-skills", "packs", packId);
const dashboardTree = (baseDir, packId) => dashboardRootFor(path.join(baseDir, DASHBOARD_STORE_SUBDIR), packId);

test("1.2 a rebuilt pod replays installs from the rows: skills and dashboards restored at file-level hash", async () => {
  const packId = "deck-cell";
  const { report } = await packStore.installPack({ packId, version: 1, manifest: manifestWithDashboard(packId), user: null });
  // The install row is the durable reference: per-file sha256s + aggregate.
  const installed = db.getInstalledPack(packId);
  assert.equal(installed.report.dashboard.hash, report.dashboard.hash);
  const recorded = installed.report.dashboard.files;
  assert.equal(recorded.length, 2);

  const skillHashBefore = hashTree(packSkillsDir(packId));

  // Simulate a rebuilt pod: every materialized byte is gone, the DB survives.
  rmSync(path.join(dataDir, "custom-skills"), { recursive: true, force: true });
  rmSync(path.join(dataDir, "pack-dashboards"), { recursive: true, force: true });

  const result = packStore.rematerializeInstalledPacks();
  assert.deepEqual(result.mismatched, [], "a faithful replay reports no drift");
  assert.deepEqual(result.skills.failures, []);

  const replay = result.replays.find((r) => r.packId === packId);
  assert.equal(replay.ok, true);
  assert.equal(replay.hash, installed.report.dashboard.hash, "replayed aggregate hash matches the install row");

  // File-level, from the bytes on disk (the audit the materializer wrote), not
  // from the plan: what is servable now equals what the install recorded.
  const audit = readDashboardAudit(dashboardTree(dataDir, packId));
  const onDisk = new Map(audit.files.map((f) => [f.path, f.sha256]));
  for (const f of recorded) assert.equal(onDisk.get(f.path), f.sha256, `sha256 mismatch for ${f.path}`);

  // Skills come back byte-identical to what the install had materialized.
  assert.equal(hashTree(packSkillsDir(packId)), skillHashBefore, "skill tree hash after replay equals the installed one");
  assert.ok(existsSync(path.join(packSkillsDir(packId), `skill-${packId}`, "SKILL.md")));
  assert.ok(existsSync(path.join(packSkillsDir(packId), `skill-${packId}`, "references", "x.md")));
});

test("1.2 replay into a different root is byte-equivalent (and the probe can tell versions apart)", async () => {
  const packId = "deck-cell";
  const row = db.getInstalledPack(packId);
  const rootA = mkdtempSync(path.join(tmpdir(), "replay-a-"));
  const rootB = mkdtempSync(path.join(tmpdir(), "replay-b-"));
  try {
    const a = packStore.rematerializeInstalledPacks({ baseDir: rootA, rows: [row] });
    const b = packStore.rematerializeInstalledPacks({ baseDir: rootB, rows: [row] });
    assert.deepEqual(a.mismatched, []);
    assert.deepEqual(b.mismatched, []);
    assert.equal(
      hashTree(dashboardTree(rootA, packId)),
      hashTree(dashboardTree(rootB, packId)),
      "same row replayed into two roots produces the same bytes",
    );
    const skillTree = (root) => path.join(root, "custom-skills", "packs", packId);
    assert.ok(existsSync(path.join(skillTree(rootA), `skill-${packId}`, "SKILL.md")), "skills replay into the chosen root too");
    assert.equal(hashTree(skillTree(rootA)), hashTree(skillTree(rootB)), "skill trees are byte-equivalent across roots");
    assert.deepEqual(a.skills.failures, []);

    // Negative arm: the equality above must be able to fire. A different
    // dashboard version rendered into B is NOT equal to A.
    const other = { ...row, manifest: manifestWithDashboard(packId, {
      ...DASH_V1,
      files: { "web/index.html": "<!doctype html><title>deck v2</title>", "web/app.js": "export const v = 2;\n" },
    }, "v2") };
    packStore.rematerializeInstalledPacks({ baseDir: rootB, rows: [other] });
    assert.notEqual(hashTree(dashboardTree(rootA, packId)), hashTree(dashboardTree(rootB, packId)), "v1 vs v2 must differ");
  } finally {
    rmSync(rootA, { recursive: true, force: true });
    rmSync(rootB, { recursive: true, force: true });
  }
});

test("1.2 drift between the row's recorded hashes and the replayed bytes is reported, not smoothed over", async () => {
  const packId = "deck-cell";
  // Tamper the recorded reference — the real shape of "the row and the
  // declaration disagreed" (a hand-edited DB row, a half-migrated cell).
  const row = db.getInstalledPack(packId);
  const tampered = {
    ...row.report,
    dashboard: {
      ...row.report.dashboard,
      files: row.report.dashboard.files.map((f) => (f.path === "web/app.js" ? { ...f, sha256: "0".repeat(64) } : f)),
    },
  };
  db.getDb().prepare("UPDATE installed_packs SET report = ? WHERE pack_id = ?").run(JSON.stringify(tampered), packId);
  try {
    const result = packStore.rematerializeInstalledPacks();
    const replay = result.replays.find((r) => r.packId === packId);
    assert.equal(replay.ok, false, "a drifted row must not replay as success");
    assert.deepEqual(replay.drifted, ["web/app.js"]);
    assert.deepEqual(result.mismatched, [packId]);
  } finally {
    db.getDb().prepare("UPDATE installed_packs SET report = ? WHERE pack_id = ?").run(JSON.stringify(row.report), packId);
  }
});

test("1.2 an account-layer install row replays the same way (rows come from the owner ledger)", async () => {
  const packId = "deck-owner";
  const manifest = manifestWithDashboard(packId);
  // Shape a real account install row exactly as installPack records one.
  const { dashboardDisclosure, planDashboardAssets } = await import("../lib/pack-dashboard-spec.js");
  const plan = planDashboardAssets(manifest.dashboard);
  const report = { skills: [], dashboard: dashboardDisclosure(plan) };
  db.upsertPackInstall({ packId, ownerId: A, name: manifest.name, version: 1, manifest, report, source: "market" });
  // The owner ledger is the only source here — nothing in installed_packs.
  assert.equal(db.getInstalledPack(packId), null);
  const root = mkdtempSync(path.join(tmpdir(), "replay-owner-"));
  try {
    const rows = db.listPackInstalls(A);
    const result = packStore.rematerializeInstalledPacks({ baseDir: root, rows });
    assert.deepEqual(result.mismatched, []);
    const replay = result.replays.find((r) => r.packId === packId);
    const audit = readDashboardAudit(dashboardTree(root, packId));
    assert.equal(audit.hash, replay.hash, "the tree on disk is the one this replay landed");
    assert.deepEqual(audit.files.map((f) => f.path).sort(), ["web/app.js", "web/index.html"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── 2.1 identity-scoped writes ───────────────────────────────────────────────
// A real express app over the real migrated DB. The three assertions the card
// names: A's install is invisible to B, a request with no identity is refused,
// and an admin surrogate install lands an audit event. The durable fact is the
// owner row; nothing here may write the global installed_packs layer.

const express = (await import("express")).default;
const { registerExtensionRoutes } = await import("../server/routes/extensions.js");
const { createAdminRoutes } = await import("../server/routes/admin.js");

const MARKET_VIEW = { getLatest: () => ({ pricing: null, version: 1, manifest: { name: "stub" } }) };
const quiet = () => {};
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const email = req.headers["x-test-user"];
  if (email) req.user = { email, groups: [], isAdmin: req.headers["x-test-admin"] === "1" };
  next();
});
const ctxStub = {
  app,
  db,
  authEnabled: true,
  bundle: { skills: [], permissions: {} },
  extensionStore: {},
  skillMaterialize: {},
  broadcast: quiet,
  requireMcpManage: () => true,
  splitPolicy: () => ({ locked: false, permissions: null }),
  externalSources: { enabled: [], searchAll: async () => [], getEntry: async () => null },
  localPackMarket: MARKET_VIEW,
};
registerExtensionRoutes(ctxStub);
createAdminRoutes(app);
const server = app.listen(0);
await new Promise((r) => server.once("listening", r));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

const acctPack = {
  name: "Acct-only pack",
  // manifest.version is the author's semver label; the install revision is the
  // integer `version` field on the install request (market-assigned).
  version: "1.2.3",
  skills: [{ name: "acct-only-skill", description: "owned by the pack", content: "# body\n" }],
};
const asA = { "x-test-user": A };
const asB = { "x-test-user": B };

test("2.1 an install is visible to its owner and to nobody else", async () => {
  const res = await fetch(`${base}/api/extensions/packs/install`, {
    method: "POST",
    headers: { ...asA, "content-type": "application/json" },
    body: JSON.stringify({ packId: "acct-pack", version: 1, manifest: acctPack }),
  });
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const { installed } = await res.json();
  assert.equal(installed.ownerId, A);
  assert.equal(installed.ownerKind, "account");
  // The global layer is NOT written by an account install.
  assert.equal(db.getInstalledPack("acct-pack"), null, "no process-level row may appear");

  const listA = await (await fetch(`${base}/api/extensions/packs`, { headers: asA })).json();
  assert.ok(listA.packs.some((p) => p.packId === "acct-pack"), "A sees the pack they installed");

  const listB = await (await fetch(`${base}/api/extensions/packs`, { headers: asB })).json();
  assert.equal(listB.packs.some((p) => p.packId === "acct-pack"), false, "B must not see A's install");
});

test("2.1 a request with no identity is refused", async () => {
  const res = await fetch(`${base}/api/extensions/packs/install`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ packId: "anon-pack", version: 1, manifest: acctPack }),
  });
  assert.equal(res.status, 401);
  assert.equal(db.getPackInstall("anon-pack", "owner@local"), null, "nothing was written for anyone");
  const list = await fetch(`${base}/api/extensions/packs`);
  assert.equal(list.status, 401);
});

test("2.1 uninstall removes only the caller's row", async () => {
  const byB = await fetch(`${base}/api/extensions/packs/acct-pack`, { method: "DELETE", headers: asB });
  assert.equal(byB.status, 404, "B cannot uninstall what B does not own");
  assert.ok(db.getPackInstall("acct-pack", A), "A's row survived B's attempt");
  const byA = await fetch(`${base}/api/extensions/packs/acct-pack`, { method: "DELETE", headers: asA });
  assert.equal(byA.status, 200);
  assert.equal(db.getPackInstall("acct-pack", A), null);
});

test("2.1 admin surrogate install lands in the target account and writes an audit row", async () => {
  const C = "carol@example.com";
  const denied = await fetch(`${base}/api/admin/pack-installs`, {
    method: "POST",
    headers: { ...asB, "content-type": "application/json" },
    body: JSON.stringify({ ownerEmail: C, packId: "surrogate-pack", version: 2, manifest: acctPack }),
  });
  assert.equal(denied.status, 403, "non-admin cannot install for someone else");

  const res = await fetch(`${base}/api/admin/pack-installs`, {
    method: "POST",
    headers: { ...asB, "x-test-admin": "1", "content-type": "application/json" },
    body: JSON.stringify({ ownerEmail: C, packId: "surrogate-pack", version: 2, manifest: acctPack }),
  });
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  assert.equal(db.getPackInstall("surrogate-pack", C).version, 2, "the install is C's property, not the operator's");
  assert.equal(db.getPackInstall("surrogate-pack", B), null, "the operator's own account was not touched");

  const audit = db
    .getDb()
    .prepare("SELECT * FROM action_audit WHERE action_id = 'pack.install.surrogate' AND target = ?")
    .all(C);
  assert.equal(audit.length, 1, "the surrogate act is attributable");
  assert.equal(JSON.parse(audit[0].executor_info).operator, B, "the audit names who performed it");
  assert.match(audit[0].result_summary, /surrogate-pack v2/);
  // The audit ledger carries the digest, never a manifest body.
  assert.equal(audit[0].args_digest.length, 64);
  assert.equal(audit[0].args_json ?? null, null);
});

// ── 2.2 session assembly by identity ────────────────────────────────────────
// The card's three facts: A's session face carries A's pack tools, B's does
// not (the negative, tested twice — pure derivation and the live roster), and
// an upgrade re-derives the face without any persisted allowlist.

const { assembleSessionPacks } = await import("../lib/full-mode-tool-scope.js");
const { attachAgentSession } = await import("../server/agent-session.js");

const asPack = (packId, { tools = ["read"], extra = null, ownerKind = "account" } = {}) => ({
  packId,
  ownerKind,
  manifest: {
    name: packId,
    mcpServers: tools ? [{ registryName: "srv-a", allowTools: tools }] : [],
    ...extra,
  },
  report: {},
});

test("2.2 assembly dedupes by pack id with the account row winning the public layer's", () => {
  const { packs, packIds, toolFace } = assembleSessionPacks([
    asPack("shared", { tools: ["from-builtin"], ownerKind: "builtin" }),
    asPack("shared", { tools: ["from-account"], ownerKind: "account" }),
    asPack("only-builtin", { tools: ["b"], ownerKind: "builtin" }),
    { packId: "", manifest: {} }, // no id ⇒ inert, never a scope
  ]);
  assert.deepEqual(packIds.sort(), ["only-builtin", "shared"]);
  assert.equal(packs.find((p) => p.packId === "shared").ownerKind, "account");
  // The same server declared by both packs unions the two faces — one derived
  // map, account row's list included verbatim.
  assert.deepEqual(toolFace["srv-a"].sort(), ["b", "from-account"]);
});

test("2.2 a full-surface override still lifts the assembly's filter (safety valve intact)", () => {
  const { toolFace } = assembleSessionPacks([asPack("p1", { tools: ["read"] })], { fullSurfaceServers: ["srv-a"] });
  assert.equal(toolFace, null, "the user's override must not be defeated by the new assembly read");
});

// The live seam: the real attachAgentSession roster, the real migrated DB, a
// stubbed catalog that lists one pack persona — so the ONLY thing deciding
// visibility is the identity-keyed assembly read.
{
  const sessionCtx = { db };
  attachAgentSession(sessionCtx);
  const persona = { id: "rp-persona", type: "agent-remote", mode: "chat", name: "RP", packId: "roster-pack" };
  const fixedCatalog = (agents) => ({ getCatalogFor: () => ({ agents, apps: [] }) });
  sessionCtx.catalog = fixedCatalog([
    { id: "local", type: "agent-local", name: "Platform" },
    persona,
    { id: "op-remote", type: "agent-remote", mode: "chat", name: "Operator" }, // no packId ⇒ untouched
  ]);

  test("2.2 A's session face carries A's pack; B's roster and tool face do not (negative, both axes)", () => {
    db.upsertPackInstall({
      packId: "roster-pack",
      ownerId: A,
      name: "Roster",
      version: 1,
      manifest: asPack("roster-pack", { tools: ["read", "write"] }).manifest,
      report: {},
    });

    // A: roster shows the pack persona; the assembled tool face names its tools.
    assert.ok(sessionCtx.switchableAgents({ email: A }).some((a) => a.id === "rp-persona"));
    const faceA = sessionCtx.sessionPackAssembly(A).toolFace;
    assert.deepEqual(faceA, { "srv-a": ["read", "write"] }, "A's face is A's pack's declaration");

    // B: same catalog, same process — neither the persona nor the tools appear.
    assert.equal(sessionCtx.switchableAgents({ email: B }).some((a) => a.id === "rp-persona"), false);
    assert.equal(sessionCtx.sessionPackAssembly(B).toolFace, null, "B sees no srv-a declaration at all");
    // The pack-less remote entry passes the identity gate unchanged.
    assert.ok(sessionCtx.switchableAgents({ email: B }).some((a) => a.id === "op-remote"));
    // No viewer (auth-off machine owner) keeps the deployment's full roster.
    assert.ok(sessionCtx.switchableAgents(null).some((a) => a.id === "rp-persona"));
  });

  test("2.2 an upgrade re-derives the face; an uninstall removes it", () => {
    db.upsertPackInstall({
      packId: "roster-pack",
      ownerId: A,
      name: "Roster",
      version: 2,
      manifest: asPack("roster-pack", { tools: ["read"] }).manifest,
      report: {},
    });
    assert.deepEqual(sessionCtx.sessionPackAssembly(A).toolFace, { "srv-a": ["read"] }, "v2 narrows without a restart of anything stored");

    assert.equal(db.deletePackInstall("roster-pack", A), true);
    assert.equal(sessionCtx.sessionPackAssembly(A).toolFace, null, "uninstall leaves nothing behind");
    assert.equal(sessionCtx.switchableAgents({ email: A }).some((a) => a.id === "rp-persona"), false);
  });

  test("2.2 an unreadable assembly fails OPEN — the picker keeps its pre-change roster", () => {
    // The fail-open posture is the one branch a green-only suite never sees: a
    // DB that throws must not empty the agent picker for an identified viewer.
    const broken = { ...sessionCtx, db: { ...db, listEffectiveInstalledPacks: () => { throw new Error("ledger down"); } } };
    const brokenCtx = { db: broken.db };
    attachAgentSession(brokenCtx);
    brokenCtx.catalog = sessionCtx.catalog;
    assert.ok(brokenCtx.sessionPackAssembly(A) === null, "the read reports unavailability, not an empty set");
    assert.ok(brokenCtx.switchableAgents({ email: B }).some((a) => a.id === "rp-persona"), "the roster stays whole on an error");
  });
}

test("migration backfill projects pre-existing installed_packs rows (replayed at upgrade)", async () => {
  // A pre-migration cell: a row in installed_packs that never went through the
  // new write path. Rewind the ledger and re-run the migration to prove the
  // backfill — not just the upsert mirror — is what carries it across.
  const now = new Date().toISOString();
  db.getDb()
    .prepare(
      `INSERT INTO installed_packs (pack_id, name, version, manifest, report, source, installed_at, updated_at)
       VALUES ('legacy-row', 'Legacy', 4, '{}', '[]', 'builtin', ?, ?)`,
    )
    .run(now, now);
  db.getDb().exec("DELETE FROM schema_migrations WHERE version = 156");
  await db.initDb();
  const projected = db.getPackInstall("legacy-row", "", "builtin");
  assert.ok(projected, "backfill projects the old row into the builtin layer");
  assert.equal(projected.version, 4);
  assert.equal(projected.ownerKind, "builtin");
});

test("a compacted ledger without the table degrades to the old single layer, not a throw", async () => {
  // The shape scripts/test-db-migration-compacted-ledger.mjs exists for: v156
  // recorded while the CREATE never ran. The two OLD write paths now touch the
  // new table, so an unguarded statement would take down every pack install on
  // such a cell. Run this last — it removes the table for the rest of the file.
  db.getDb().exec("DROP TABLE pack_installs");
  assert.doesNotThrow(() =>
    db.upsertInstalledPack({ packId: "survivor", name: "S", version: 1, manifest: {}, report: {}, source: "builtin" }),
  );
  assert.ok(db.listInstalledPacks().some((p) => p.packId === "survivor"), "the public layer still records the install");
  assert.doesNotThrow(() => db.deleteInstalledPack("survivor"));
});
