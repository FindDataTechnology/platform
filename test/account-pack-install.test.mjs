// account-scoped-pack-install 1.1 — owner table + migration + dual read.
//
// Every case runs against a REAL migrated sqlite file: a fake db would pass a
// migration that never ran. The negative the change exists for is isolation —
// the same pack id installed by two owners is two rows, and one owner's list
// never contains the other's.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
