// ── test-blueprint-gap-scan ─────────────────────────────────────────────────
//
// ACCEPTANCE: node --test scripts/test-blueprint-gap-scan.mjs (rc=0)
//
// Contract under test (openspec/changes/add-blueprint-gap-scan/specs/
// tide-blueprint-coverage/spec.md):
//   · blueprintGapScan is pure and keeps domains order.
//   · claimedDomainsFromPlans({ plans }) is pure: plans[].files[] →
//     ["product-blueprints/<id>.yaml"] → domain ids.
//   · Negative controls: all covered → [], all claimed → [].
//   · Archive exclusion: openspec/changes/archive/*/tasks.yaml never claims.
//   · Real repo: gaps/covered/claimed partition the domain registry.

import { describe, it, before, after } from "node:test";
import assert from "node:assert";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  blueprintGapScan,
  claimedDomainsFromPlans,
  shouldEmitSuggestion,
  suggestionAction,
  evidenceGapsFromBoards,
  buildSuggestionEventInsert,
  loadDomainsJson,
  loadBlueprints,
  loadPlans,
  runGapScan,
} from "./lib/blueprint-gap-scan.mjs";

const REAL_REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOMAIN_REGISTRY = ["serious-text", "data-ontology", "serious-social", "bench", "investment-research", "facet", "yizuo-platform"];

// ── pure: claimedDomainsFromPlans ───────────────────────────────────────────

describe("claimedDomainsFromPlans (pure, plans in / ids out)", () => {
  it("spec scenario: only product-blueprints/<id>.yaml counts", () => {
    const claimed = claimedDomainsFromPlans({
      plans: [{ files: ["product-blueprints/erp.yaml", "openspec/changes/x/tasks.md"] }],
    });
    assert.deepStrictEqual(claimed, ["erp"]);
  });

  it("ignores non-yaml, non-blueprint and non-string entries", () => {
    const claimed = claimedDomainsFromPlans({
      plans: [
        {
          files: [
            "scripts/something.mjs",
            "product-blueprints/not-a-domain.txt",
            "product-blueprints/nested/erp.yaml",
            "docs/product-blueprints/erp.yaml", // not at repo root → not a claim
            42,
            null,
          ],
        },
      ],
    });
    assert.deepStrictEqual(claimed, []);
  });

  it("dedupes across plans and tasks in first-seen order", () => {
    const claimed = claimedDomainsFromPlans({
      plans: [
        { files: ["product-blueprints/erp.yaml", "product-blueprints/bench.yaml"] },
        { files: ["product-blueprints/erp.yaml"] },
        { files: [] },
        {},
      ],
    });
    assert.deepStrictEqual(claimed, ["erp", "bench"]);
  });

  it("is pure: degrades to [] with no args and never touches disk", () => {
    assert.deepStrictEqual(claimedDomainsFromPlans(), []);
    assert.deepStrictEqual(claimedDomainsFromPlans({ plans: [] }), []);
    assert.deepStrictEqual(claimedDomainsFromPlans({ plans: [{ files: ["product-blueprints/../etc/passwd"] }] }), []);
  });
});

// ── pure: blueprintGapScan ─────────────────────────────────────────────────

describe("blueprintGapScan (pure)", () => {
  it("positive control: gaps fire when nothing is covered or claimed", () => {
    const result = blueprintGapScan({ domains: ["a", "b", "c"], blueprints: [], claimedDomains: [] });
    assert.deepStrictEqual(result.gaps, ["a", "b", "c"]);
    assert.deepStrictEqual(result.covered, []);
    assert.deepStrictEqual(result.claimed, []);
  });

  it("returns gaps for uncovered and unclaimed domains, in domains order", () => {
    const result = blueprintGapScan({
      domains: DOMAIN_REGISTRY,
      blueprints: [
        { uses: { domains: ["serious-text"] } },
        { uses: { domains: ["facet"] } },
        { uses: { domains: ["yizuo-platform"] } },
        { uses: { domains: ["commitment-market"] } }, // covered but not registered → ignored for gaps
      ],
      claimedDomains: ["data-ontology", "serious-social"],
    });
    assert.deepStrictEqual(result.gaps, ["bench", "investment-research"]);
    assert.deepStrictEqual(result.covered, ["commitment-market", "facet", "serious-text", "yizuo-platform"]);
    assert.deepStrictEqual(result.claimed, ["data-ontology", "serious-social"]);
  });

  it("negative control: every domain covered → gaps []", () => {
    const result = blueprintGapScan({
      domains: ["a", "b", "c"],
      blueprints: [{ uses: { domains: ["a", "b"] } }, { uses: { domains: ["c"] } }],
      claimedDomains: [],
    });
    assert.deepStrictEqual(result.gaps, []);
  });

  it("negative control: every uncovered domain claimed → gaps []", () => {
    const result = blueprintGapScan({
      domains: ["a", "b", "c", "d"],
      blueprints: [{ uses: { domains: ["a"] } }],
      claimedDomains: ["b", "c", "d"],
    });
    assert.deepStrictEqual(result.gaps, []);
  });

  it("keeps registry order regardless of alphabet", () => {
    const result = blueprintGapScan({ domains: ["z", "a", "m"], blueprints: [{ uses: { domains: ["a"] } }], claimedDomains: [] });
    assert.deepStrictEqual(result.gaps, ["z", "m"]);
  });

  it("tolerates blueprints without uses.domains and empty input", () => {
    assert.deepStrictEqual(
      blueprintGapScan({ domains: ["a", "b"], blueprints: [{}, { uses: {} }, { uses: { domains: ["a"] } }], claimedDomains: [] }).gaps,
      ["b"],
    );
    assert.deepStrictEqual(blueprintGapScan({}).gaps, []);
  });
});

// ── pure: shouldEmitSuggestion (spec Scenario 3, drive's write/skip gate) ───

describe("shouldEmitSuggestion (pure, drive writes only on change)", () => {
  it("positive control: non-empty gaps with no prior event → write", () => {
    assert.strictEqual(shouldEmitSuggestion({ gaps: ["a", "b"], prevGaps: [] }), true);
    assert.strictEqual(shouldEmitSuggestion({ gaps: ["a"], prevGaps: undefined }), true);
  });

  it("negative control: identical list → no write (idempotent round)", () => {
    const gaps = ["data-ontology", "serious-social", "bench"];
    assert.strictEqual(shouldEmitSuggestion({ gaps, prevGaps: [...gaps] }), false);
    assert.strictEqual(shouldEmitSuggestion({ gaps, prevGaps: gaps }), false);
  });

  it("negative control: empty gaps → no write, even right after a non-empty event", () => {
    assert.strictEqual(shouldEmitSuggestion({ gaps: [], prevGaps: ["a", "b"] }), false);
    assert.strictEqual(shouldEmitSuggestion({ gaps: [], prevGaps: [] }), false);
    assert.strictEqual(shouldEmitSuggestion({ gaps: undefined, prevGaps: ["a"] }), false);
  });

  it("any difference fires: length, item, or order", () => {
    assert.strictEqual(shouldEmitSuggestion({ gaps: ["a", "b"], prevGaps: ["a"] }), true);
    assert.strictEqual(shouldEmitSuggestion({ gaps: ["a", "b"], prevGaps: ["a", "c"] }), true);
    assert.strictEqual(shouldEmitSuggestion({ gaps: ["b", "a"], prevGaps: ["a", "b"] }), true);
  });

  it("multi-round simulation: 4 rounds → exactly 2 events (first + changed one)", () => {
    // Rounds over a ledger that only remembers the last emitted gaps.
    const rounds = [
      ["bench", "erp"], // round 1: first event
      ["bench", "erp"], // round 2: unchanged → skip
      ["erp"], // round 3: one landed → new event
      [], // round 4: all cleared → skip (no synthetic empty-gaps row)
    ];
    let prevGaps = [];
    const emissions = [];
    for (const gaps of rounds) {
      if (shouldEmitSuggestion({ gaps, prevGaps })) {
        emissions.push(gaps);
        prevGaps = gaps; // drive only advances the pointer when it writes
      }
    }
    assert.deepStrictEqual(emissions, [["bench", "erp"], ["erp"]]);
  });
});

// ── pure: suggestionAction (print + write matrix, review 2.1 should-fix 1) ──

describe("suggestionAction (pure, one gate for print AND write)", () => {
  it("positive control: new list in a live round → print + emit", () => {
    assert.strictEqual(suggestionAction({ gaps: ["a", "b"], prevGaps: [], dryRun: false }), "print-and-emit");
    assert.strictEqual(suggestionAction({ gaps: ["a"], prevGaps: undefined, dryRun: false }), "print-and-emit");
  });

  it("negative control: unchanged list → silent (no print, no write) — the 15s-pump regression", () => {
    const gaps = ["data-ontology", "serious-social", "bench"];
    assert.strictEqual(suggestionAction({ gaps, prevGaps: [...gaps], dryRun: false }), "silent");
    assert.strictEqual(suggestionAction({ gaps, prevGaps: gaps, dryRun: false }), "silent");
  });

  it("negative control: empty gaps → silent in both live and dry-run rounds", () => {
    assert.strictEqual(suggestionAction({ gaps: [], prevGaps: ["a"], dryRun: false }), "silent");
    assert.strictEqual(suggestionAction({ gaps: [], prevGaps: ["a"], dryRun: true }), "silent");
    assert.strictEqual(suggestionAction({ gaps: undefined, dryRun: true }), "silent");
  });

  it("dry-run always prints (even an unchanged list) and never emits", () => {
    const gaps = ["erp", "wanxing"];
    assert.strictEqual(suggestionAction({ gaps, prevGaps: [], dryRun: true }), "print-only");
    assert.strictEqual(suggestionAction({ gaps, prevGaps: [...gaps], dryRun: true }), "print-only");
  });

  it("any difference fires the pair: length, item, or order", () => {
    assert.strictEqual(suggestionAction({ gaps: ["a", "b"], prevGaps: ["a"], dryRun: false }), "print-and-emit");
    assert.strictEqual(suggestionAction({ gaps: ["a", "b"], prevGaps: ["a", "c"], dryRun: false }), "print-and-emit");
    assert.strictEqual(suggestionAction({ gaps: ["b", "a"], prevGaps: ["a", "b"], dryRun: false }), "print-and-emit");
  });

  it("multi-round simulation: only emission rounds print and advance the ledger", () => {
    const rounds = [
      { gaps: ["bench", "erp"], dryRun: false }, // first → print + emit
      { gaps: ["bench", "erp"], dryRun: false }, // unchanged → silent
      { gaps: ["bench", "erp"], dryRun: true }, // dry-run → print only, ledger untouched
      { gaps: ["erp"], dryRun: false }, // changed → print + emit
      { gaps: [], dryRun: false }, // cleared → silent
    ];
    let prevGaps = [];
    const printed = [];
    const written = [];
    for (const { gaps, dryRun } of rounds) {
      const action = suggestionAction({ gaps, prevGaps, dryRun });
      if (action !== "silent") printed.push(gaps);
      if (action === "print-and-emit") {
        written.push(gaps);
        prevGaps = gaps; // drive only advances the pointer when it writes
      }
    }
    assert.deepStrictEqual(printed, [["bench", "erp"], ["bench", "erp"], ["erp"]]);
    assert.deepStrictEqual(written, [["bench", "erp"], ["erp"]]);
  });
});

// ── IO loaders against a fixture repo ──────────────────────────────────────
let testRepo = "";

function setupTestRepo() {
  testRepo = mkdtempSync(path.join(tmpdir(), "bp-gap-scan-"));
  mkdirSync(path.join(testRepo, "web", "public"), { recursive: true });
  mkdirSync(path.join(testRepo, "product-blueprints"), { recursive: true });
  mkdirSync(path.join(testRepo, "openspec", "changes", "archive"), { recursive: true });

  writeFileSync(
    path.join(testRepo, "web", "public", "domains.json"),
    JSON.stringify({ domains: DOMAIN_REGISTRY.map((id) => ({ id, visibility: "public" })) }),
  );

  writeFileSync(path.join(testRepo, "product-blueprints", "serious-text.yaml"), "uses:\n  domains:\n    - serious-text\n");
  writeFileSync(path.join(testRepo, "product-blueprints", "facet.yaml"), "uses:\n  domains:\n    - facet\n");
  writeFileSync(path.join(testRepo, "product-blueprints", "yizuo.yaml"), "uses:\n  domains:\n    - yizuo-platform\n");
  writeFileSync(path.join(testRepo, "product-blueprints", "career.yaml"), "uses:\n  domains:\n    - commitment-market\n");
  writeFileSync(path.join(testRepo, "product-blueprints", "no-uses.yaml"), "name: no-uses\n");

  const inFlight = path.join(testRepo, "openspec", "changes", "add-domain-blueprints-lex");
  mkdirSync(inFlight, { recursive: true });
  writeFileSync(
    path.join(inFlight, "tasks.yaml"),
    `tasks:
  - id: "1.1"
    kind: implement
    files:
      - product-blueprints/data-ontology.yaml
  - id: "1.2"
    kind: implement
    files:
      - product-blueprints/serious-social.yaml
`,
  );

  const archived = path.join(testRepo, "openspec", "changes", "archive", "old-change-123");
  mkdirSync(archived, { recursive: true });
  writeFileSync(
    path.join(archived, "tasks.yaml"),
    `tasks:
  - id: "1.1"
    kind: implement
    files:
      - product-blueprints/bench.yaml
`,
  );

  return testRepo;
}

function teardownTestRepo() {
  if (testRepo) rmSync(testRepo, { recursive: true, force: true });
  testRepo = "";
}

describe("loaders (fixture repo)", () => {
  before(() => setupTestRepo());
  after(() => teardownTestRepo());

  it("loadDomainsJson returns registry ids in file order", () => {
    assert.deepStrictEqual(loadDomainsJson({ repoRoot: testRepo }), DOMAIN_REGISTRY);
  });

  it("loadBlueprints parses uses.domains and tolerates files without it", () => {
    const blueprints = loadBlueprints({ repoRoot: testRepo });
    assert.strictEqual(blueprints.length, 5);
    const covered = blueprints.flatMap((bp) => bp.uses?.domains ?? []);
    assert.deepStrictEqual(covered.sort(), ["commitment-market", "facet", "serious-text", "yizuo-platform"]);
  });

  it("loadPlans excludes archive and flattens tasks' files[]", () => {
    const plans = loadPlans({ repoRoot: testRepo });
    assert.deepStrictEqual(plans.map((p) => p.name), ["add-domain-blueprints-lex"]);
    assert.deepStrictEqual(plans[0].files, ["product-blueprints/data-ontology.yaml", "product-blueprints/serious-social.yaml"]);
    const claimed = claimedDomainsFromPlans({ plans });
    assert.deepStrictEqual(claimed, ["data-ontology", "serious-social"]);
    assert(!claimed.includes("bench"), "archived claim must not count");
  });

  it("runGapScan composes registry + blueprints + in-flight claims", () => {
    const result = runGapScan({ repoRoot: testRepo });
    assert.deepStrictEqual(result.gaps, ["bench", "investment-research"]);
    assert(!result.claimed.includes("bench"), "archived claim must not suppress the suggestion");
  });
});

// ── real repo: the scan must partition every registered domain ─────────────

// ── fourth axis: evidence gaps (stories WITH carriers, scenarios without) ──

describe("evidenceGapsFromBoards (pure, fourth axis)", () => {
  const board = (product, stories) => ({ product: { id: product }, stories });

  it("positive control: a carried story missing evidence is a gap", () => {
    const gaps = evidenceGapsFromBoards([
      board("p1", [{ id: "us-a", changes: [{ changeId: "c1" }], missingEvidence: ["A1", "A2"] }]),
    ]);
    assert.strictEqual(gaps.length, 1);
    assert.deepStrictEqual(
      { product: gaps[0].product, storiesWithGaps: gaps[0].storiesWithGaps, totalMissingScenarios: gaps[0].totalMissingScenarios },
      { product: "p1", storiesWithGaps: 1, totalMissingScenarios: 2 },
    );
    assert.deepStrictEqual(gaps[0].details[0].missingScenarios, ["A1", "A2"]);
    assert.deepStrictEqual(gaps[0].details[0].linkedChanges, ["c1"]);
  });

  it("negative control: fully evidenced, carrier-less, and draft stories are not gaps", () => {
    const gaps = evidenceGapsFromBoards([
      board("p1", [
        { id: "us-done", changes: [{ changeId: "c1" }], missingEvidence: [] },       // covered
        { id: "us-bare", changes: [], missingEvidence: ["A1"] },                    // no carrier → carrier axis
      ]),
    ]);
    assert.deepStrictEqual(gaps, []);
  });

  it("sorts products by missing-scenario count descending", () => {
    const gaps = evidenceGapsFromBoards([
      board("small", [{ id: "s", changes: [{ changeId: "c" }], missingEvidence: ["A1"] }]),
      board("big", [{ id: "b", changes: [{ changeId: "c" }], missingEvidence: ["A1", "A2", "A3"] }]),
    ]);
    assert.deepStrictEqual(gaps.map((g) => g.product), ["big", "small"]);
  });

  it("tolerates empty/malformed boards", () => {
    assert.deepStrictEqual(evidenceGapsFromBoards([]), []);
    assert.deepStrictEqual(evidenceGapsFromBoards([{}, { stories: null }, null]), []);
  });

  it("real repo: the axis fires on shipped data and stays a partition", () => {
    const boardJson = JSON.parse(
      execFileSync(process.execPath, [path.join(REAL_REPO, "scripts", "tide-blueprint.mjs"), "board", "--json"], {
        encoding: "utf8",
        maxBuffer: 64 << 20,
      }),
    );
    const gaps = evidenceGapsFromBoards(boardJson.boards);
    // Measured 2026-12-18: 11 products / 169 scenarios. A zero here means the
    // criterion cannot fire on production data (constraint ①), not that the
    // repo is clean.
    assert(gaps.length > 0, "evidence axis printed nothing on the real board — criterion is dead");
    assert(gaps.reduce((n, g) => n + g.totalMissingScenarios, 0) > 0);
    // Every reported story must genuinely carry a change (the axis's premise).
    for (const g of gaps) for (const d of g.details) assert(d.linkedChanges.length > 0, `${g.product}/${d.storyId} has no carrier`);
  });
});

describe("real repo scan (criterion fires on shipped data)", () => {
  it("gaps + covered + claimed accounts for every registered domain", () => {
    const domains = loadDomainsJson({ repoRoot: REAL_REPO });
    assert(domains.length >= 16, `registry should have >=16 domains, got ${domains.length}`);

    const result = runGapScan({ repoRoot: REAL_REPO });

    // No domain may silently fall out of the partition.
    const seen = new Set([...result.gaps, ...result.covered, ...result.claimed]);
    for (const d of domains) assert(seen.has(d), `domain ${d} fell out of gaps/covered/claimed`);

    // gaps must exclude covered and claimed by construction.
    assert.deepStrictEqual(result.gaps.filter((g) => result.covered.includes(g)), []);
    assert.deepStrictEqual(result.gaps.filter((g) => result.claimed.includes(g)), []);

    // Every gap must be a registered domain (no phantom ids).
    for (const g of result.gaps) assert(domains.includes(g), `gap ${g} not in domains.json`);
  });
});

// ── integration: the drive CLI's write path (review 2.1 should-fix 2) ──────
//
// The pure suites above cannot catch a typo'd kind (`drive.proposal_suggestion`),
// a dropped `ORDER BY id DESC`, or a bypassed idempotency gate — all of those
// live in tide-drive.mjs's SQL, and every pure test stays green while the
// ledger duplicates a row every pump (the launcher runs drive every 15s).
//
// This suite spawns the REAL CLI against a scratch ledger + fixture repo and
// asserts only observable facts: the human line and the wave_events rows.
//
// Mutation diary — each assertion is the one that goes red if…
//   · round 2 asserts rows stay 1 and stdout has no gap line
//       → red if the idempotency gate is removed / print moves outside the gate
//   · every row's kind is exactly `drive.proposal_suggestions`
//       → red if the kind string drifts (prev-row lookup then matches nothing)
//   · round 6 asserts rows stay 2 right after a changed-list emission
//       → red if the prev-row read loses `ORDER BY id DESC` (reads the first
//         row forever, so every later round looks "changed" and re-emits)
//   · round 4 asserts a cleared gap set writes no synthetic empty row
//       → red if "empty gaps" starts writing a clearing event
//
// The ledger schema below is the SUBSET tide-drive reads (task_ledger /
// session_budget / task_events / wave_reviews / wave_events), created with the
// sqlite3 CLI that tide itself already shells out to. It mirrors
// lib/wave-ledger.js::initTaskTables; drift surfaces as a loud `no such
// column` red, not a silent pass. (Importing wave-ledger here would pull in the
// better-sqlite3 native addon — a different ABI can segfault the whole test
// process, which would mask every assertion in this file.)

const DRIVE = path.join(REAL_REPO, "scripts", "tide-drive.mjs");
const SQLITE3 = spawnSync("sqlite3", ["-version"], { encoding: "utf8" });
const hasSqlite3 = SQLITE3.status === 0;

const LEDGER_DDL = `
CREATE TABLE session_budget (
  session_id TEXT PRIMARY KEY, task_id TEXT, parent_id TEXT, agent TEXT,
  opened_at INTEGER NOT NULL, closed_at INTEGER
);
CREATE TABLE task_ledger (
  task_id TEXT PRIMARY KEY, wave_id TEXT NOT NULL DEFAULT 'fixture-wave',
  cluster_id TEXT, change_id TEXT, repo TEXT NOT NULL DEFAULT '.',
  base_sha TEXT NOT NULL DEFAULT '', branch TEXT NOT NULL DEFAULT 'main',
  file_whitelist TEXT NOT NULL DEFAULT '[]', acceptance TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'ready', kind TEXT, needs TEXT,
  updated_at INTEGER
);
CREATE TABLE task_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, attempt INTEGER,
  kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', at INTEGER NOT NULL
);
CREATE TABLE wave_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT, wave_id TEXT, change_id TEXT, verdict TEXT
);
CREATE TABLE wave_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, wave_id TEXT NOT NULL,
  kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', at INTEGER NOT NULL
);
`;

function sqliteOn(dbPath, statement) {
  return execFileSync("sqlite3", ["-cmd", ".timeout 5000", dbPath, statement], { encoding: "utf8" }).trim();
}

/** wave_events rows, oldest first: [{ id, kind, detail }] with detail parsed. */
function waveEventRows(dbPath) {
  const out = sqliteOn(dbPath, "SELECT id || '|' || kind || '|' || detail FROM wave_events ORDER BY id");
  if (!out) return [];
  return out.split("\n").map((line) => {
    const [id, kind, detail] = line.split("|");
    return { id: Number(id), kind, detail: JSON.parse(detail) };
  });
}

function runDrive({ dbPath, repo, args = [] }) {
  const r = spawnSync(process.execPath, [DRIVE, "--limit", "0", ...args], {
    encoding: "utf8",
    timeout: 120_000,
    // TIDE_SESSION_MAX_LIVE=0 pins free=0 so a fixture round can never spawn a
    // lane; the gap scan runs before the early return on an empty plan.
    env: { ...process.env, TIDE_DB: dbPath, TIDE_DRIVE_REPO: repo, TIDE_SESSION_MAX_LIVE: "0" },
  });
  assert.strictEqual(
    r.status,
    0,
    `tide drive exited ${r.status} (signal=${r.signal})\n--- stdout ---\n${r.stdout}\n--- stderr ---\n${r.stderr}`,
  );
  return r.stdout;
}

/** Same round, both streams — `--json` purity is a property of the pair. */
function runDriveCapture({ dbPath, repo, args = [] }) {
  const r = spawnSync(process.execPath, [DRIVE, "--limit", "0", ...args], {
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, TIDE_DB: dbPath, TIDE_DRIVE_REPO: repo, TIDE_SESSION_MAX_LIVE: "0" },
  });
  assert.strictEqual(
    r.status,
    0,
    `tide drive exited ${r.status} (signal=${r.signal})\n--- stdout ---\n${r.stdout}\n--- stderr ---\n${r.stderr}`,
  );
  return { stdout: r.stdout, stderr: r.stderr };
}

function gapLines(stdout) {
  return stdout.split("\n").filter((line) => line.includes("blueprint gaps"));
}

describe("drive CLI write path (spawned against a scratch ledger)", { skip: hasSqlite3 ? false : "sqlite3 CLI unavailable — tide drive itself cannot run without it" }, () => {
  let root = "";
  let repo = "";
  let dbPath = "";

  before(() => {
    root = mkdtempSync(path.join(tmpdir(), "bp-gap-drive-"));
    repo = path.join(root, "repo");
    dbPath = path.join(root, "ledger.db");
    mkdirSync(path.join(repo, "web", "public"), { recursive: true });
    mkdirSync(path.join(repo, "product-blueprints"), { recursive: true });
    mkdirSync(path.join(repo, "openspec", "changes", "archive"), { recursive: true });
    mkdirSync(path.join(repo, "scripts"), { recursive: true });

    writeFileSync(
      path.join(repo, "web", "public", "domains.json"),
      JSON.stringify({ domains: [{ id: "alpha" }, { id: "beta" }, { id: "gamma" }, { id: "delta" }] }),
    );
    writeFileSync(path.join(repo, "product-blueprints", "alpha.yaml"), "uses:\n  domains:\n    - alpha\n");

    const inFlight = path.join(repo, "openspec", "changes", "inflight-fixture");
    mkdirSync(inFlight, { recursive: true });
    writeFileSync(
      path.join(inFlight, "tasks.yaml"),
      'tasks:\n  - id: "1.1"\n    kind: implement\n    files:\n      - product-blueprints/beta.yaml\n',
    );

    // drive shells out to tide-inspect each live round; the fixture stub keeps
    // that hook quiet (healed=0) instead of painting a MODULE_NOT_FOUND red.
    writeFileSync(path.join(repo, "scripts", "tide-inspect.mjs"), 'console.log("healed=0 (gap-scan fixture stub)");\n');

    execFileSync("sqlite3", [dbPath, LEDGER_DDL]);
  });

  after(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("round 1: first sighting prints the list and writes exactly one event", () => {
    const stdout = runDrive({ dbPath, repo });
    const lines = gapLines(stdout);
    assert.strictEqual(lines.length, 1, `expected one gap line, got:\n${stdout}`);
    assert.match(lines[0], /blueprint gaps → gamma, delta/);

    const rows = waveEventRows(dbPath);
    assert.strictEqual(rows.length, 1, `expected 1 wave_events row, got ${rows.length}`);
    assert.strictEqual(rows[0].kind, "drive.proposal_suggestions");
    assert.deepStrictEqual(rows[0].detail.gaps, ["gamma", "delta"]); // registry order, claim excluded
    assert.ok(rows[0].detail.covered.includes("alpha"));
    assert.ok(rows[0].detail.claimed.includes("beta"), "in-flight claim must reach the event detail");
  });

  it("round 2: identical round prints nothing and writes nothing", () => {
    const stdout = runDrive({ dbPath, repo });
    assert.deepStrictEqual(gapLines(stdout), [], `an unchanged list must be silent, got:\n${stdout}`);
    const rows = waveEventRows(dbPath);
    assert.strictEqual(rows.length, 1, `idempotency gate leaked a row: ${rows.length}`);
    for (const row of rows) assert.strictEqual(row.kind, "drive.proposal_suggestions");
  });

  it("round 3: dry-run prints the list but never touches the ledger", () => {
    const stdout = runDrive({ dbPath, repo, args: ["--dry-run"] });
    const lines = gapLines(stdout);
    assert.strictEqual(lines.length, 1, `dry-run must print, got:\n${stdout}`);
    assert.match(lines[0], /\[dry-run\]/);
    assert.strictEqual(waveEventRows(dbPath).length, 1, "dry-run wrote a row");
  });

  it("round 4: a cleared gap set writes no synthetic empty-gaps row", () => {
    writeFileSync(
      path.join(repo, "product-blueprints", "remaining.yaml"),
      "uses:\n  domains:\n    - gamma\n    - delta\n",
    );
    const stdout = runDrive({ dbPath, repo });
    assert.deepStrictEqual(gapLines(stdout), [], `no gaps left, expected silence, got:\n${stdout}`);
    assert.strictEqual(waveEventRows(dbPath).length, 1, "a cleared list must not append a row");
  });

  it("round 5: a changed list emits exactly one more event", () => {
    writeFileSync(
      path.join(repo, "web", "public", "domains.json"),
      JSON.stringify({ domains: [{ id: "alpha" }, { id: "beta" }, { id: "gamma" }, { id: "delta" }, { id: "epsilon" }] }),
    );
    const stdout = runDrive({ dbPath, repo });
    assert.match(gapLines(stdout).join("\n"), /blueprint gaps → epsilon/, `expected the new gap, got:\n${stdout}`);
    const rows = waveEventRows(dbPath);
    assert.strictEqual(rows.length, 2, `expected a second row, got ${rows.length}`);
    assert.deepStrictEqual(rows[1].detail.gaps, ["epsilon"]);
    for (const row of rows) assert.strictEqual(row.kind, "drive.proposal_suggestions");
  });

  it("round 6: the next identical round stays silent — the baseline is the NEWEST row", () => {
    const stdout = runDrive({ dbPath, repo });
    assert.deepStrictEqual(gapLines(stdout), [], `repeat of the new list must be silent, got:\n${stdout}`);
    assert.strictEqual(waveEventRows(dbPath).length, 2, "prev-row read did not use the newest row (ORDER BY id DESC)");
  });

  // review 2.1 round 5 nice-to-have 1: `--dry-run --json` is how the dispatch
  // round reads this plan, and the human gap line used to be appended AFTER the
  // JSON document — JSON.parse(stdout) failed. The line now rides stderr in json
  // mode; the document stays one parseable object.
  it("round 7: --json keeps stdout one parseable document; the gap line rides stderr", () => {
    const dry = runDriveCapture({ dbPath, repo, args: ["--dry-run", "--json"] });
    let doc;
    assert.doesNotThrow(() => (doc = JSON.parse(dry.stdout)), `--json stdout must parse:\n${dry.stdout}`);
    assert.strictEqual(doc.dryRun, true);
    assert.deepStrictEqual(gapLines(dry.stdout), [], `the gap line must not sit in the JSON document:\n${dry.stdout}`);
    const errLines = gapLines(dry.stderr);
    assert.strictEqual(errLines.length, 1, `dry-run json must still print the list (stderr), got:\n${dry.stderr}`);
    assert.match(errLines[0], /blueprint gaps → epsilon.*\[dry-run\]/);
    assert.strictEqual(waveEventRows(dbPath).length, 2, "dry-run --json wrote a row");

    // The idempotency gate still holds in json mode: an unchanged live round is
    // silent on BOTH streams and writes nothing.
    const live = runDriveCapture({ dbPath, repo, args: ["--json"] });
    assert.doesNotThrow(() => JSON.parse(live.stdout), `live --json stdout must parse:\n${live.stdout}`);
    assert.deepStrictEqual(gapLines(live.stderr), [], `unchanged list must be silent in json mode, got:\n${live.stderr}`);
    assert.strictEqual(waveEventRows(dbPath).length, 2, "json round leaked a row");
  });

  // Two REAL rounds racing the same fresh ledger: both can pass the prev-row
  // read before either INSERT lands (review 2.1 nice-to-have 1's scenario).
  // The write-time guard must collapse that race to exactly one row. The
  // deterministic guard semantics are pinned by the buildSuggestionEventInsert
  // suite below; this case pins that tide-drive.mjs actually USES the guarded
  // INSERT (a plain INSERT left inline would duplicate here).
  it("two rounds racing the same fresh ledger: exactly one event survives", async () => {
    const raceDb = path.join(root, "race.db");
    execFileSync("sqlite3", [raceDb, LEDGER_DDL]);
    const run = () =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [DRIVE, "--limit", "0"], {
          env: { ...process.env, TIDE_DB: raceDb, TIDE_DRIVE_REPO: repo, TIDE_SESSION_MAX_LIVE: "0" },
        });
        let out = "";
        let err = "";
        child.stdout.on("data", (c) => (out += c));
        child.stderr.on("data", (c) => (err += c));
        child.on("error", reject);
        child.on("close", (code) =>
          code === 0 ? resolve(out) : reject(new Error(`drive exited ${code}\n${out}\n${err}`)),
        );
      });
    const [outA, outB] = await Promise.all([run(), run()]);
    const rows = waveEventRows(raceDb);
    assert.strictEqual(
      rows.length,
      1,
      `two racing rounds wrote ${rows.length} rows\n--- A ---\n${outA}\n--- B ---\n${outB}`,
    );
    assert.strictEqual(rows[0].kind, "drive.proposal_suggestions");
    assert.deepStrictEqual(rows[0].detail.gaps, ["epsilon"]);
  });
});

// ── atomic exactly-one write (buildSuggestionEventInsert) ───────────────────
//
// The spawned suite above runs rounds SEQUENTIALLY, so its rounds can never
// expose drive's check-then-write race: each round's read already sees the
// previous INSERT. These cases execute the builder's own statement against a
// scratch ledger — deterministic, no timing: dropping the write-time guard
// makes the "same detail twice" case land 2 rows (red).
describe("buildSuggestionEventInsert (atomic exactly-one write)", () => {
  let root = "";
  let dbPath = "";

  before(() => {
    root = mkdtempSync(path.join(tmpdir(), "bp-gap-insert-"));
    dbPath = path.join(root, "ledger.db");
    execFileSync("sqlite3", [dbPath, LEDGER_DDL]);
  });

  after(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  const detailA = JSON.stringify({ gaps: ["erp"], covered: [], claimed: [] });
  const detailB = JSON.stringify({ gaps: ["facet"], covered: [], claimed: [] });

  it("two racing writers, same detail: the second INSERT is a no-op", () => {
    sqliteOn(dbPath, buildSuggestionEventInsert({ detail: detailA, now: 1 }));
    sqliteOn(dbPath, buildSuggestionEventInsert({ detail: detailA, now: 2 }));
    const rows = waveEventRows(dbPath);
    assert.strictEqual(rows.length, 1, `the write-time guard leaked a duplicate: ${rows.length} rows`);
    assert.deepStrictEqual(rows[0].detail.gaps, ["erp"]);
  });

  it("still writes when the list differs from the NEWEST row (A → B → A)", () => {
    sqliteOn(dbPath, buildSuggestionEventInsert({ detail: detailB, now: 3 }));
    sqliteOn(dbPath, buildSuggestionEventInsert({ detail: detailA, now: 4 }));
    const rows = waveEventRows(dbPath);
    assert.deepStrictEqual(rows.map((r) => r.detail.gaps[0]), ["erp", "facet", "erp"]);
  });

  it("rejects builder misuse loudly instead of writing a broken row", () => {
    assert.throws(() => buildSuggestionEventInsert({ detail: "", now: 1 }), /detail/);
    assert.throws(() => buildSuggestionEventInsert({ detail: detailA, now: Number.NaN }), /now/);
  });
});
