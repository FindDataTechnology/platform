#!/usr/bin/env node
// ── PostgreSQL lane: run a curated slice of the unit suite against REAL PG ───
//
// Why this exists: every unit suite defaults to SQLite under `node --test`
// (lib/platform-pg-url.js `pgDisabledForTests`), so PostgreSQL-only breakage is
// invisible to the unit shards. 2026-12-29/30 found three of those in one
// sweep — a `WHERE … IS NOT excluded.x` (SQLite-only syntax) that took the
// whole connector role-mapping write path down on PG, a `IFNULL(…)` that
// silently disabled persona de-duplication, and an integer column that SQLite
// happily stored semver text in. None of them failed a single CI run.
//
// The lane is a LIST (scripts/unit-pg-lane.json), not a glob: not every suite
// is PG-capable by design (some build their own SQLite file fixture or assert
// PRAGMA/sqlite_master — see the manifest's `excluded`, each triaged). What is
// listed here is data-driven, and scripts/test-pg-lane-manifest.mjs keeps the
// list honest (exists, in the suite, no duplicates, no SQLite-only fixture).
//
// Each suite gets its OWN throwaway database: PG state outlives a test file
// the way a temp SQLite file does not, and two suites sharing one database
// would make the result depend on order.
//
// Usage
//   node scripts/unit-pg-lane.mjs --list
//   node scripts/unit-pg-lane.mjs --check-manifest
//   PLATFORM_PG_URI=postgresql://user:pass@host:5432/postgres node scripts/unit-pg-lane.mjs
//   PLATFORM_PG_URI=… node scripts/unit-pg-lane.mjs --only scripts/test-pack-surfaces.mjs
//
// Exit: 0 all green, 1 any suite red, 2 setup problem (no PG / bad manifest).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import { runnableFiles } from "./unit-shard.mjs";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const MANIFEST_PATH = path.join(REPO, "scripts", "unit-pg-lane.json");

/** Read scripts/unit-pg-lane.json. Throws with the path — a missing list is setup, not a pass. */
export function loadManifest(manifestPath = MANIFEST_PATH) {
  if (!existsSync(manifestPath)) throw new Error(`PG lane manifest missing: ${manifestPath}`);
  const m = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (m.schema !== "unit-pg-lane/1") throw new Error(`PG lane manifest schema must be unit-pg-lane/1, got ${JSON.stringify(m.schema)}`);
  if (!Array.isArray(m.suites)) throw new Error("PG lane manifest: `suites` must be an array");
  m.excluded ??= {};
  return m;
}

/**
 * Pure check of the manifest against the suite: the list is what makes the
 * lane a gate, so a typo'd path (or a suite that was deleted, or a duplicate)
 * must redden here rather than shrink the lane silently.
 */
export function checkManifest(manifest, runnable) {
  const problems = [];
  const runnableSet = new Set(runnable);
  const seen = new Set();
  for (const f of manifest.suites) {
    if (seen.has(f)) problems.push(`duplicate suite: ${f}`);
    seen.add(f);
    if (!runnableSet.has(f)) problems.push(`not in the runnable unit suite (typo, deleted, or lane-skip): ${f}`);
    if (Object.hasOwn(manifest.excluded, f)) problems.push(`listed in both suites and excluded: ${f}`);
  }
  for (const f of Object.keys(manifest.excluded)) {
    if (!existsSync(path.join(REPO, f))) problems.push(`excluded entry does not exist: ${f}`);
    if (!String(manifest.excluded[f] ?? "").trim()) problems.push(`excluded entry has no reason: ${f}`);
  }
  if (manifest.suites.length === 0) problems.push("suites is empty — an empty lane is a silent skip, not a pass");
  return problems;
}

/**
 * Admin connection string: same host/credentials as the lane URI, connected to
 * the maintenance database, because CREATE/DROP DATABASE cannot run from inside
 * the database being created. `PLATFORM_PG_ADMIN_URI` overrides when the role
 * may create databases through a different entry point.
 */
export function adminUriFor(uri, env = process.env) {
  if (env.PLATFORM_PG_ADMIN_URI) return env.PLATFORM_PG_ADMIN_URI;
  const u = new URL(uri);
  if (!/^postgres(ql)?:$/.test(u.protocol)) throw new Error(`PG lane needs a postgres:// URI, got ${JSON.stringify(uri)}`);
  u.pathname = "/postgres";
  return u.toString();
}

/** URL for one suite's throwaway database, derived from the lane URI. */
export function dbUriFor(uri, name) {
  const u = new URL(uri);
  u.pathname = `/${name}`;
  return u.toString();
}

/** Fresh identifier per suite/attempt; lower-case, alnum+underscore, well under PG's 63-char cap. */
export function laneDbName(seq, rand = Math.random().toString(36).slice(2, 8)) {
  return `facet_lane_${seq}_${rand}`;
}

function quoteIdent(name) {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`refusing to quote unsafe identifier ${JSON.stringify(name)}`);
  return `"${name}"`;
}

const SUMMARY = /^ℹ (tests|pass|fail|skipped) (\d+)/gm;
function countsOf(stdout) {
  const out = {};
  for (const m of stdout.matchAll(SUMMARY)) out[m[1]] = Number(m[2]);
  return out;
}

/** The env a listed suite runs under: PG forced on, no leaked SQLite file path, no test-runner nesting. */
export function childEnvFor(uri, baseEnv = process.env) {
  const env = { ...baseEnv };
  delete env.NODE_TEST_CONTEXT;
  delete env.DB_PATH;
  env.PLATFORM_ALLOW_PG_IN_TESTS = "1";
  env.FACET_ALLOW_PG_IN_TESTS = "1";
  env.PLATFORM_PG_URI = uri;
  env.FACET_PG_URI = uri;
  return env;
}

/**
 * Run one listed suite against its own fresh database and return its verdict.
 * A suite that reports zero passing cases is RED: `node --test` exits 0 on an
 * empty file, and "nothing ran" is exactly how a renamed flag turns a gate into
 * decoration.
 */
export async function runOneSuite(admin, uri, seq, file, { timeoutMs = 300000, log = () => {} } = {}) {
  const name = laneDbName(seq);
  await admin.query(`CREATE DATABASE ${quoteIdent(name)}`);
  const laneUri = dbUriFor(uri, name);
  // Every fresh database needs pg_trgm BEFORE the platform baseline DDL: it
  // creates trigram GIN indexes (gin_trgm_ops), and without the extension the
  // first migration dies with `operator class "gin_trgm_ops" does not exist`.
  // lib/platform-pg-bootstrap.js tries too, but only warns on failure, so a
  // missing contrib would look like a product failure instead of setup.
  const boot = new pg.Client({ connectionString: laneUri });
  try {
    await boot.connect();
    await boot.query("CREATE EXTENSION IF NOT EXISTS pg_trgm");
  } catch (e) {
    await admin.query(`DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`).catch(() => {});
    throw new Error(`could not install pg_trgm into ${name} (needs the postgres "contrib" extension): ${e.message}`);
  } finally {
    await boot.end().catch(() => {});
  }
  const started = Date.now();
  let res;
  try {
    res = spawnSync(process.execPath, ["--test", "--test-force-exit", file], {
      cwd: REPO,
      env: childEnvFor(laneUri),
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
    });
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`);
  }
  const out = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  const counts = countsOf(res.stdout ?? "");
  const ms = Date.now() - started;
  // False-green: a story-runner prints `usage: node …` and exits, and
  // `node --test` still reports the file as 1 passing case (measured on
  // scripts/test-team-builder-stories.mjs 2026-12-30). Exit code + counts say
  // green; the output says nothing ran. Name it instead of counting it.
  const usageOnly = /^usage:\s+node\s+/m.test(out);
  const ok = res.status === 0 && (counts.pass ?? 0) > 0 && (counts.fail ?? 0) === 0 && !usageOnly;
  log(
    `[unit-pg] ${ok ? "✓" : "✗"} ${file} (${counts.pass ?? 0} pass, ${counts.fail ?? 0} fail, ${ms}ms` +
      `${usageOnly ? ", printed usage only — nothing ran" : ""})`,
  );
  return { file, ok, status: res.status, signal: res.signal, counts, ms, output: out, usageOnly, timedOut: res.error?.code === "ETIMEDOUT" };
}

function tail(text, lines = 60) {
  const arr = String(text).trimEnd().split("\n");
  return arr.slice(-lines).join("\n");
}

async function main(argv) {
  const manifest = loadManifest();
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i === -1 ? undefined : argv[i + 1];
  };

  if (argv.includes("--list")) {
    console.log(manifest.suites.join("\n"));
    return 0;
  }

  if (argv.includes("--check-manifest")) {
    const { files } = runnableFiles();
    const problems = checkManifest(manifest, files);
    if (problems.length) {
      console.error(`[unit-pg] 清单不自洽（${manifest.suites.length} 个文件）：`);
      for (const p of problems) console.error(`  · ${p}`);
      return 2;
    }
    console.log(`[unit-pg] ✓ PG 车道清单自洽：${manifest.suites.length} 个套件都在可跑全集里（排除 ${Object.keys(manifest.excluded).length} 个已逐个记明原因）`);
    return 0;
  }

  const uri = process.env.PLATFORM_PG_URI || arg("--uri");
  if (!uri) {
    console.error("[unit-pg] 需要 PLATFORM_PG_URI（例如 postgresql://postgres:postgres@127.0.0.1:5432/postgres）");
    return 2;
  }
  const only = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === "--only") only.push(argv[i + 1]);
  const suite = only.length ? only : manifest.suites;
  const unknown = only.filter((f) => !manifest.suites.includes(f));
  if (unknown.length) {
    console.error(`[unit-pg] --only 不在车道清单里：${unknown.join(", ")}`);
    return 2;
  }

  const admin = new pg.Client({ connectionString: adminUriFor(uri) });
  try {
    await admin.connect();
  } catch (e) {
    console.error(`[unit-pg] 连不上 PG 管理库（${adminUriFor(uri).replace(/:[^:@/]+@/, ":***@")}）：${e.message}`);
    return 2;
  }
  console.error(`[unit-pg] ${suite.length} 个套件，每个一套一次性库（POSTGRES，真 PG）`);
  const failed = [];
  try {
    let seq = 0;
    for (const file of suite) {
      const r = await runOneSuite(admin, uri, ++seq, file, { log: (l) => console.error(l) });
      if (!r.ok) failed.push(r);
    }
  } finally {
    await admin.end().catch(() => {});
  }

  if (failed.length === 0) {
    console.log(`[unit-pg] ✓ ${suite.length}/${suite.length} 个套件在真实 PostgreSQL 上全绿`);
    return 0;
  }
  console.error(`[unit-pg] ✗ ${failed.length}/${suite.length} 个套件在 PostgreSQL 上失败：`);
  for (const r of failed) {
    console.error(`  · ${r.file} — status=${r.status}${r.timedOut ? " (timeout)" : ""} counts=${JSON.stringify(r.counts)}`);
    console.error(tail(r.output)
      .split("\n")
      .map((l) => `      ${l}`)
      .join("\n"));
  }
  return 1;
}

if (isEntrypoint(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`[unit-pg] 异常：${e?.stack || e}`);
      process.exit(2);
    },
  );
}