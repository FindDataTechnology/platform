// ── test-findings-suggestions: findings merge into the proposal channel ───────
//
// ACCEPTANCE: node --test scripts/test-findings-suggestions.mjs (rc=0)
//
// Covers the drive/consumer scenarios of
// openspec/changes/add-findings-capture-loop/specs/tide-findings-loop/spec.md:
//   · open findings merge into `drive.proposal_suggestions` (fingerprint +
//     severity present, gaps preserved)
//   · unchanged gaps AND findings → no new event (idempotent)
//   · a consumed fingerprint never reappears in the next suggestion event
//   · `--dry-run` prints and writes nothing
//   · 25 findings → 20 newest, blocker → should-fix → nit
//   · degraded probes keep the previous data instead of silently clearing it
//   · `tide findings list/consume` exit codes 0/1/2 over the real CLI
//   · `tide drive --json` carries suggestions.findings
//
// NOT mock-only: every write goes through a REAL sqlite ledger file and the
// production `sqlite3 -json` path, and the CLI verbs run as real child
// processes (`node scripts/tide.mjs …`, `node scripts/tide-drive.mjs …`).
// Only the blueprint gap scan is injected for the pure merge cases (it reads
// the repo's catalog and is covered by test-blueprint-gap-scan.mjs); the final
// integration case runs the real gap scan over a fixture repo too.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  FINDINGS_CONSUMED_KIND,
  IMPROVEMENT_FINDINGS_KIND,
  PROPOSAL_SUGGESTIONS_KIND,
  SUGGESTIONS_LIMIT,
  collectOpenFindings,
  emitProposalSuggestions,
  latestCapturesByChange,
  planSuggestionsMerge,
  realSqlRows,
  realSqlWrite,
} from "./tide-drive.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXED_NOW = 1797143000000;

const hasSqlite3 = spawnSync("sqlite3", ["-version"], { encoding: "utf8" }).status === 0;
const SQLITE_SKIP = hasSqlite3 ? false : "sqlite3 CLI unavailable — these cases need a real sqlite ledger";

const DDL = `
CREATE TABLE task_ledger (
  task_id TEXT PRIMARY KEY,
  change_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  kind TEXT,
  needs TEXT,
  updated_at INTEGER
);
CREATE TABLE task_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  at INTEGER NOT NULL
);
CREATE TABLE wave_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wave_id TEXT NOT NULL,
  change_id TEXT NOT NULL,
  verdict TEXT NOT NULL,
  reasons TEXT NOT NULL DEFAULT '[]',
  round INTEGER NOT NULL DEFAULT 1,
  at INTEGER NOT NULL,
  task_id TEXT
);
CREATE TABLE wave_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wave_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  at INTEGER NOT NULL
);
CREATE TABLE session_budget (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT,
  agent TEXT,
  opened_at INTEGER,
  closed_at INTEGER
);
`;

// The drive CLI fixture ledger (superset of what main() queries before the
// early return on an empty plan; mirrors test-blueprint-gap-scan.mjs).
const DRIVE_LEDGER_DDL = `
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

const q = (value) => String(value).replace(/'/g, "''");

function sqlite(db, statement) {
  return execFileSync("sqlite3", ["-cmd", ".timeout 5000", db, statement], { encoding: "utf8" });
}

function rows(db, statement) {
  const out = execFileSync("sqlite3", ["-json", "-cmd", ".timeout 5000", db, statement], {
    encoding: "utf8",
  }).trim();
  return out ? JSON.parse(out) : [];
}

function waveEvents(db, kind = null) {
  const where = kind ? `WHERE kind='${kind}'` : "";
  return rows(db, `SELECT wave_id, kind, detail, at FROM wave_events ${where} ORDER BY id`).map((r) => ({
    ...r,
    detail: JSON.parse(r.detail),
  }));
}

function writeInbox(db, changeId, findings, at = FIXED_NOW) {
  const detail = JSON.stringify({ changeId, findings, capturedAt: at });
  sqlite(db, `INSERT INTO wave_events (wave_id, kind, detail, at) VALUES ('drive','${IMPROVEMENT_FINDINGS_KIND}','${q(detail)}',${at})`);
}

function writeConsumed(db, fingerprint, consumedBy = "add-new", at = FIXED_NOW + 1) {
  const detail = JSON.stringify({ fingerprint, consumedBy, at });
  sqlite(db, `INSERT INTO wave_events (wave_id, kind, detail, at) VALUES ('drive','${FINDINGS_CONSUMED_KIND}','${q(detail)}',${at})`);
}

/** Finding shape exactly as `captureFindings` writes it into the inbox. */
function finding({ changeId = "add-x", fingerprint, severity = "should-fix", source = "review", category = "ci", text = null, at = FIXED_NOW } = {}) {
  return {
    fingerprint,
    changeId,
    source,
    severity,
    category,
    text: text ?? `${severity} ${fingerprint} — real reason text`,
    at,
  };
}

function makeFixture(t, { inbox = [], consumed = [], suggestions = [], gaps = [], repoFiles = false } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "tide-findings-suggestions-"));
  const repo = path.join(root, "repo");
  mkdirSync(path.join(repo, "openspec", "changes", "archive"), { recursive: true });
  if (repoFiles) {
    mkdirSync(path.join(repo, "web", "public"), { recursive: true });
    mkdirSync(path.join(repo, "product-blueprints"), { recursive: true });
    mkdirSync(path.join(repo, "scripts"), { recursive: true });
    writeFileSync(
      path.join(repo, "web", "public", "domains.json"),
      JSON.stringify({ domains: [{ id: "alpha" }, { id: "beta" }] }),
    );
    writeFileSync(path.join(repo, "product-blueprints", "alpha.yaml"), "uses:\n  domains:\n    - alpha\n");
    writeFileSync(path.join(repo, "scripts", "tide-inspect.mjs"), 'console.log("healed=0 (findings fixture stub)");\n');
  }
  const db = path.join(root, "tide.db");
  sqlite(db, repoFiles ? DRIVE_LEDGER_DDL : DDL);
  for (const item of inbox) writeInbox(db, item.changeId, item.findings, item.at ?? FIXED_NOW);
  for (const fp of consumed) writeConsumed(db, fp);
  for (const detail of suggestions) {
    sqlite(db, `INSERT INTO wave_events (wave_id, kind, detail, at) VALUES ('drive','${PROPOSAL_SUGGESTIONS_KIND}','${q(JSON.stringify(detail))}',${FIXED_NOW})`);
  }

  const logs = [];
  const warns = [];
  const merge = (overrides = {}) =>
    emitProposalSuggestions({
      repo,
      db,
      dryRun: false,
      gapScan: async () => ({ gaps, covered: [], claimed: [] }),
      sqlRows: realSqlRows,
      sqlWrite: realSqlWrite,
      log: (line) => logs.push(String(line)),
      warn: (line) => warns.push(String(line)),
      now: () => FIXED_NOW,
      ...overrides,
    });

  const cli = (script, args) =>
    spawnSync(process.execPath, [path.join(REPO, "scripts", script), ...args], {
      encoding: "utf8",
      cwd: repo,
      env: {
        ...process.env,
        TIDE_DB: db,
        TIDE_DRIVE_REPO: repo,
        TIDE_SESSION_MAX_LIVE: "0",
        TIDE_INSPECT_MIN_INTERVAL_MS: "999999999",
      },
    });

  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, repo, db, logs, warns, merge, cli };
}

// ── pure merge decision ──────────────────────────────────────────────────────

describe("planSuggestionsMerge (pure, design D5 step 4)", () => {
  it("both gaps and findings unchanged → no write", () => {
    const open = [finding({ fingerprint: "aaaaaaaaaaaa" })];
    const prevDetail = { gaps: ["g1"], covered: [], claimed: [], findings: open };
    const plan = planSuggestionsMerge({ gaps: ["g1"], open, prevDetail });
    assert.equal(plan.changed, false);
    assert.equal(plan.gapsChanged, false);
    assert.equal(plan.findingsChanged, false);
  });

  it("no previous event and nothing to suggest → no write (quiet first round)", () => {
    const plan = planSuggestionsMerge({ gaps: [], open: [], prevDetail: null });
    assert.equal(plan.changed, false);
  });

  it("findings-only change flips the decision (the gap scan is not the only trigger)", () => {
    const plan = planSuggestionsMerge({
      gaps: [],
      open: [finding({ fingerprint: "bbbbbbbbbbbb" })],
      prevDetail: { gaps: [], covered: [], claimed: [], findings: [] },
    });
    assert.equal(plan.changed, true);
    assert.equal(plan.gapsChanged, false);
    assert.equal(plan.findingsChanged, true);
    assert.equal(plan.detail.findings.length, 1, "the new detail carries the finding");
  });

  it("fingerprint comparison ignores order but not membership", () => {
    const a = finding({ fingerprint: "aaaaaaaaaaaa" });
    const b = finding({ fingerprint: "bbbbbbbbbbbb" });
    const same = planSuggestionsMerge({
      open: [b, a],
      prevDetail: { gaps: [], findings: [a, b] },
    });
    assert.equal(same.findingsChanged, false);
    const grown = planSuggestionsMerge({
      open: [a, b, finding({ fingerprint: "cccccccccccc" })],
      prevDetail: { gaps: [], findings: [a, b] },
    });
    assert.equal(grown.findingsChanged, true);
  });

  it("legacy detail without a findings key is read as findings=[] (backward compatible)", () => {
    const plan = planSuggestionsMerge({
      gaps: ["g1"],
      open: [],
      prevDetail: { gaps: ["g1"], covered: [], claimed: [] },
    });
    assert.equal(plan.changed, false, "old {gaps} event reads as zero findings, same gaps");
  });

  it("cleared gaps stay silent (test-blueprint-gap-scan round 4 contract)", () => {
    const plan = planSuggestionsMerge({
      gaps: [],
      open: [],
      prevDetail: { gaps: ["g1"], covered: ["g1"], claimed: [], findings: [] },
    });
    assert.equal(plan.gapsChanged, false);
    assert.equal(plan.changed, false);
  });
});

// ── open set ─────────────────────────────────────────────────────────────────

describe("collectOpenFindings (design D5 steps 1–3)", () => {
  it("latest capture per changeId wins; an older capture for the same change is not resurrected", () => {
    const inboxRows = [
      { detail: JSON.stringify({ changeId: "add-x", findings: [finding({ fingerprint: "oldoldoldold" })], capturedAt: 1 }) },
      { detail: JSON.stringify({ changeId: "add-x", findings: [finding({ fingerprint: "newnewnewnew" })], capturedAt: 2 }) },
    ];
    const open = collectOpenFindings({ inboxRows, consumedRows: [] });
    assert.deepEqual(open.map((f) => f.fingerprint), ["newnewnewnew"]);
  });

  it("consumed fingerprints never enter the open set (negative control)", () => {
    const keep = finding({ fingerprint: "aaaabbbbcccc" });
    const drop = finding({ fingerprint: "ddddeeeeffff" });
    const open = collectOpenFindings({
      inboxRows: [{ detail: JSON.stringify({ changeId: "add-x", findings: [keep, drop] }) }],
      consumedRows: [{ detail: JSON.stringify({ fingerprint: "ddddeeeeffff", consumedBy: "add-y" }) }],
    });
    assert.deepEqual(open.map((f) => f.fingerprint), ["aaaabbbbcccc"]);
  });

  it("25 findings → 20 kept, blocker first, newest first within a grade", () => {
    const findings = [];
    for (let i = 0; i < 5; i++) findings.push(finding({ fingerprint: `b${String(i).padStart(11, "0")}`, severity: "blocker", at: FIXED_NOW + i }));
    for (let i = 0; i < 10; i++) findings.push(finding({ fingerprint: `s${String(i).padStart(11, "0")}`, severity: "should-fix", at: FIXED_NOW + 10 + i }));
    for (let i = 0; i < 10; i++) findings.push(finding({ fingerprint: `n${String(i).padStart(11, "0")}`, severity: "nit", at: FIXED_NOW + 20 + i }));

    const open = collectOpenFindings({ inboxRows: [{ detail: JSON.stringify({ changeId: "add-x", findings }) }] });
    assert.equal(open.length, SUGGESTIONS_LIMIT);
    assert.deepEqual(open.slice(0, 5).map((f) => f.severity), Array(5).fill("blocker"));
    assert.deepEqual(open.slice(5, 15).map((f) => f.severity), Array(10).fill("should-fix"));
    assert.ok(open.slice(15).every((f) => f.severity === "nit"));
    // Newest nits survive: the 5 with the largest `at` (indices 5–9 of that grade).
    const nitAts = open.filter((f) => f.severity === "nit").map((f) => f.at);
    assert.deepEqual(nitAts, [FIXED_NOW + 29, FIXED_NOW + 28, FIXED_NOW + 27, FIXED_NOW + 26, FIXED_NOW + 25]);
  });

  it("malformed detail rows are skipped, never thrown", () => {
    const open = collectOpenFindings({
      inboxRows: [{ detail: "{not json" }, { detail: "[]" }, { detail: JSON.stringify({ changeId: "", findings: [] }) }],
      consumedRows: [{ detail: "oops" }],
    });
    assert.deepEqual(open, []);
    assert.equal(latestCapturesByChange([{ detail: "nope" }]).size, 0);
  });
});

// ── merge write path over a real ledger ─────────────────────────────────────

describe("emitProposalSuggestions: real sqlite ledger", () => {
  const blockFinding = finding({
    changeId: "add-human-tide-board",
    fingerprint: "111122223333",
    severity: "blocker",
    category: "ci",
    text: "BLOCK1 无CI: git ls-remote github refs/heads/drive/add-human-tide 空",
  });
  const nitFinding = finding({
    changeId: "tide-watch-notify",
    fingerprint: "444455556666",
    severity: "nit",
    category: "process",
    text: "NIT 文案",
  });

  it("merges new findings into ONE drive.proposal_suggestions event with the gaps", { skip: SQLITE_SKIP }, async (t) => {
    const fx = makeFixture(t, {
      inbox: [{ changeId: "add-human-tide-board", findings: [blockFinding] }],
      gaps: ["serious-text"],
    });

    const result = await fx.merge();
    assert.equal(result.wrote, true);
    assert.equal(result.changed, true);

    const events = waveEvents(fx.db, PROPOSAL_SUGGESTIONS_KIND);
    assert.equal(events.length, 1, "one writer, one event");
    const detail = events[0].detail;
    assert.deepEqual(detail.gaps, ["serious-text"], "gap scan output preserved");
    assert.equal(detail.findings.length, 1);
    assert.equal(detail.findings[0].fingerprint, blockFinding.fingerprint);
    assert.equal(detail.findings[0].severity, "blocker");
    assert.ok(fx.logs.some((l) => l.includes("proposal findings → 1 open")), JSON.stringify(fx.logs));
    assert.ok(fx.logs.some((l) => l.includes("BLOCK1 无CI")), "human-readable line names the finding");
  });

  it("same gaps + same findings → NO second event (idempotent)", { skip: SQLITE_SKIP }, async (t) => {
    const fx = makeFixture(t, {
      inbox: [{ changeId: "add-human-tide-board", findings: [blockFinding, nitFinding] }],
      gaps: ["serious-text"],
    });

    await fx.merge();
    const second = await fx.merge();
    assert.equal(second.changed, false);
    assert.equal(second.wrote, false);
    assert.equal(waveEvents(fx.db, PROPOSAL_SUGGESTIONS_KIND).length, 1);
  });

  it("a new finding after the first event triggers a second write", { skip: SQLITE_SKIP }, async (t) => {
    const fx = makeFixture(t, {
      inbox: [{ changeId: "add-human-tide-board", findings: [blockFinding] }],
      gaps: [],
    });
    await fx.merge();
    writeInbox(fx.db, "tide-watch-notify", [nitFinding], FIXED_NOW + 10);
    const result = await fx.merge();
    assert.equal(result.wrote, true);
    const events = waveEvents(fx.db, PROPOSAL_SUGGESTIONS_KIND);
    assert.equal(events.length, 2);
    assert.equal(events[1].detail.findings.length, 2);
  });

  it("consumed fingerprint is absent from the next suggestion event (negative control)", { skip: SQLITE_SKIP }, async (t) => {
    const fx = makeFixture(t, {
      inbox: [{ changeId: "add-human-tide-board", findings: [blockFinding, nitFinding] }],
      gaps: [],
    });
    // First round: both open.
    await fx.merge();
    writeConsumed(fx.db, blockFinding.fingerprint, "add-next-change");
    // Second round: the consumed one drops, nit remains → detail changes → write.
    const result = await fx.merge();
    assert.equal(result.wrote, true);
    const events = waveEvents(fx.db, PROPOSAL_SUGGESTIONS_KIND);
    const latest = events[events.length - 1].detail;
    assert.deepEqual(latest.findings.map((f) => f.fingerprint), [nitFinding.fingerprint]);
    assert.ok(!JSON.stringify(latest).includes(blockFinding.fingerprint), "consumed fingerprint nowhere in the new event");
  });

  it("consuming the LAST finding writes a clearing event so the next suggestion drops it", { skip: SQLITE_SKIP }, async (t) => {
    const fx = makeFixture(t, {
      inbox: [{ changeId: "add-human-tide-board", findings: [blockFinding] }],
      gaps: [],
    });
    await fx.merge();
    writeConsumed(fx.db, blockFinding.fingerprint, "add-next-change");
    const result = await fx.merge();
    assert.equal(result.wrote, true);
    const events = waveEvents(fx.db, PROPOSAL_SUGGESTIONS_KIND);
    assert.deepEqual(events.at(-1).detail.findings, []);
    assert.ok(!JSON.stringify(events.at(-1).detail).includes(blockFinding.fingerprint));
  });

  it("dry-run prints the would-be merge and writes NOTHING", { skip: SQLITE_SKIP }, async (t) => {
    const fx = makeFixture(t, {
      inbox: [{ changeId: "add-human-tide-board", findings: [blockFinding] }],
      gaps: ["serious-text"],
    });
    const result = await fx.merge({ dryRun: true });
    assert.equal(result.changed, true);
    assert.equal(result.wrote, false);
    assert.equal(waveEvents(fx.db, PROPOSAL_SUGGESTIONS_KIND).length, 0);
    assert.ok(fx.logs.some((l) => l.includes("[dry-run]") && l.includes("blueprint gaps")), JSON.stringify(fx.logs));
    assert.ok(fx.logs.some((l) => l.includes("[dry-run]") && l.includes("proposal findings → 1 open")), JSON.stringify(fx.logs));
  });

  it("a throwing gap scan keeps the previous gaps and still merges findings", { skip: SQLITE_SKIP }, async (t) => {
    const fx = makeFixture(t, {
      inbox: [{ changeId: "add-human-tide-board", findings: [blockFinding] }],
      suggestions: [{ gaps: ["serious-text"], covered: ["a"], claimed: [], findings: [] }],
    });
    const result = await fx.merge({
      gapScan: async () => {
        throw new Error("catalog.json unreachable");
      },
    });
    assert.deepEqual(result.gaps, ["serious-text"], "previous gaps kept, not cleared");
    assert.equal(result.wrote, true);
    const detail = waveEvents(fx.db, PROPOSAL_SUGGESTIONS_KIND).at(-1).detail;
    assert.deepEqual(detail.gaps, ["serious-text"]);
    assert.deepEqual(detail.findings.map((f) => f.fingerprint), [blockFinding.fingerprint]);
    assert.ok(fx.warns.some((w) => w.includes("gap scan failed")), JSON.stringify(fx.warns));
  });

  it("an unreadable previous event suppresses the write instead of duplicating it", { skip: SQLITE_SKIP }, async (t) => {
    const fx = makeFixture(t, {
      inbox: [{ changeId: "add-human-tide-board", findings: [blockFinding] }],
    });
    const badPrev = (db, statement) => {
      if (statement.includes(PROPOSAL_SUGGESTIONS_KIND)) throw new Error("database is locked");
      return realSqlRows(db, statement);
    };
    const result = await fx.merge({ sqlRows: badPrev });
    assert.equal(result.wrote, false);
    assert.equal(waveEvents(fx.db, PROPOSAL_SUGGESTIONS_KIND).length, 0);
    assert.ok(result.degraded.includes("previous-suggestions-unreadable"));
    assert.ok(fx.warns.some((w) => w.includes("skipping this round's write")), JSON.stringify(fx.warns));
  });

  it("an unreadable inbox keeps the previous findings instead of clearing them", { skip: SQLITE_SKIP }, async (t) => {
    const fx = makeFixture(t, {
      suggestions: [{ gaps: [], covered: [], claimed: [], findings: [blockFinding] }],
    });
    const badInbox = (db, statement) => {
      if (statement.includes(IMPROVEMENT_FINDINGS_KIND)) throw new Error("disk I/O error");
      return realSqlRows(db, statement);
    };
    const result = await fx.merge({ sqlRows: badInbox });
    assert.equal(result.wrote, false, "previous findings unchanged → no event");
    assert.deepEqual(result.findings.map((f) => f.fingerprint), [blockFinding.fingerprint]);
    assert.ok(result.degraded.includes("findings-inbox-unreadable"));
  });

  it("cleared gaps write no synthetic empty-gaps event (legacy clearing behaviour preserved)", { skip: SQLITE_SKIP }, async (t) => {
    const fx = makeFixture(t, {
      suggestions: [{ gaps: ["serious-text"], covered: [], claimed: [], findings: [] }],
      gaps: [],
    });
    const result = await fx.merge();
    assert.equal(result.wrote, false);
    assert.equal(waveEvents(fx.db, PROPOSAL_SUGGESTIONS_KIND).length, 1);
  });
});

// ── CLI: tide findings ──────────────────────────────────────────────────────

describe("tide findings CLI (real child process, real ledger)", { skip: SQLITE_SKIP }, () => {
  const alpha = finding({ changeId: "add-alpha", fingerprint: "aaaa11112222", severity: "blocker", category: "ci", text: "BLOCK1 无CI: real" });
  const beta = finding({ changeId: "add-beta", fingerprint: "bbbb33334444", severity: "nit", category: "process", text: "NIT 文案" });

  it("list --json returns the graded open set (blocker first)", (t) => {
    const fx = makeFixture(t, {
      inbox: [
        { changeId: "add-alpha", findings: [alpha] },
        { changeId: "add-beta", findings: [beta] },
      ],
    });
    const res = fx.cli("tide.mjs", ["findings", "list", "--json", "--db", fx.db]);
    assert.equal(res.status, 0, res.stderr);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.count, 2);
    assert.deepEqual(parsed.findings.map((f) => f.fingerprint), ["aaaa11112222", "bbbb33334444"]);
    assert.equal(parsed.findings[0].severity, "blocker");
  });

  it("list (human) names each finding and the open count", (t) => {
    const fx = makeFixture(t, { inbox: [{ changeId: "add-alpha", findings: [alpha] }] });
    const res = fx.cli("tide.mjs", ["findings", "list", "--db", fx.db]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /aaaa11112222/);
    assert.match(res.stdout, /1 open finding\(s\)/);
  });

  it("consume unknown fingerprint → rc 2 and NO event written", (t) => {
    const fx = makeFixture(t, { inbox: [{ changeId: "add-alpha", findings: [alpha] }] });
    const res = fx.cli("tide.mjs", ["findings", "consume", "deadbeef", "--change", "foo", "--db", fx.db]);
    assert.equal(res.status, 2, res.stderr);
    assert.match(res.stderr, /未知指纹/);
    assert.equal(waveEvents(fx.db, FINDINGS_CONSUMED_KIND).length, 0);
  });

  it("consume without --change → rc 2 (usage) and no write", (t) => {
    const fx = makeFixture(t, { inbox: [{ changeId: "add-alpha", findings: [alpha] }] });
    const res = fx.cli("tide.mjs", ["findings", "consume", alpha.fingerprint, "--db", fx.db]);
    assert.equal(res.status, 2);
    assert.equal(waveEvents(fx.db, FINDINGS_CONSUMED_KIND).length, 0);
  });

  it("consume known → rc 0, one event, list drops it; repeat → rc 1, still one event", (t) => {
    const fx = makeFixture(t, {
      inbox: [
        { changeId: "add-alpha", findings: [alpha] },
        { changeId: "add-beta", findings: [beta] },
      ],
    });
    const first = fx.cli("tide.mjs", ["findings", "consume", alpha.fingerprint, "--change", "add-successor", "--db", fx.db]);
    assert.equal(first.status, 0, first.stderr);

    const consumed = waveEvents(fx.db, FINDINGS_CONSUMED_KIND);
    assert.equal(consumed.length, 1);
    assert.deepEqual(consumed[0].detail, {
      fingerprint: alpha.fingerprint,
      consumedBy: "add-successor",
      at: consumed[0].detail.at,
    });
    assert.ok(Number.isFinite(consumed[0].detail.at), "at is an epoch ms stamp");

    const list = JSON.parse(fx.cli("tide.mjs", ["findings", "list", "--json", "--db", fx.db]).stdout);
    assert.deepEqual(list.findings.map((f) => f.fingerprint), [beta.fingerprint]);

    const again = fx.cli("tide.mjs", ["findings", "consume", alpha.fingerprint, "--change", "add-other", "--db", fx.db]);
    assert.equal(again.status, 1, again.stderr);
    assert.match(again.stderr, /已被消费过/);
    assert.equal(waveEvents(fx.db, FINDINGS_CONSUMED_KIND).length, 1, "idempotent: rows do not grow");
  });

  it("unknown subcommand → rc 2 with usage", (t) => {
    const fx = makeFixture(t, {});
    const res = fx.cli("tide.mjs", ["findings", "explode", "--db", fx.db]);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /list 与 consume/);
  });
});

// ── CLI: tide drive --json carries the merged findings ─────────────────────

describe("tide drive CLI (real child process, real gap scan fixture)", { skip: SQLITE_SKIP }, () => {
  const blocker = finding({ changeId: "add-human-tide-board", fingerprint: "999988887777", severity: "blocker", text: "MUST1 验证链未到真判定环" });

  it("--dry-run --json includes suggestions.findings and writes no event", (t) => {
    const fx = makeFixture(t, {
      repoFiles: true,
      inbox: [{ changeId: "add-human-tide-board", findings: [blocker] }],
    });

    const res = fx.cli("tide-drive.mjs", ["--dry-run", "--json", "--limit", "0"]);
    assert.equal(res.status, 0, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`);

    let parsed;
    assert.doesNotThrow(() => { parsed = JSON.parse(res.stdout); }, `stdout was not one JSON document:\n${res.stdout}\n${res.stderr}`);
    assert.deepEqual(parsed.planned, []);
    assert.ok(Array.isArray(parsed.suggestions.findings), "suggestions.findings present");
    assert.equal(parsed.suggestions.findings.length, 1);
    assert.equal(parsed.suggestions.findings[0].fingerprint, "999988887777");
    assert.equal(parsed.suggestions.findings[0].severity, "blocker");
    assert.deepEqual(parsed.suggestions.gaps, ["beta"], "real gap scan output carried alongside findings");
    assert.equal(waveEvents(fx.db, PROPOSAL_SUGGESTIONS_KIND).length, 0, "dry-run must not write");
  });

  it("live round writes ONE event with gaps+findings, next identical round is silent", (t) => {
    const fx = makeFixture(t, {
      repoFiles: true,
      inbox: [{ changeId: "add-human-tide-board", findings: [blocker] }],
    });

    const first = fx.cli("tide-drive.mjs", ["--limit", "0"]);
    assert.equal(first.status, 0, `stdout:\n${first.stdout}\nstderr:\n${first.stderr}`);
    assert.match(first.stdout, /blueprint gaps → beta/);
    assert.match(first.stdout, /proposal findings → 1 open/);
    assert.match(first.stdout, /MUST1 验证链未到真判定环/);

    const events = waveEvents(fx.db, PROPOSAL_SUGGESTIONS_KIND);
    assert.equal(events.length, 1);
    assert.strictEqual(events[0].kind, "drive.proposal_suggestions");
    assert.deepEqual(events[0].detail.gaps, ["beta"]);
    assert.equal(events[0].detail.findings.length, 1);
    assert.strictEqual(events[0].detail.findings[0].fingerprint, "999988887777");
    assert.strictEqual(events[0].detail.findings[0].severity, "blocker");

    const second = fx.cli("tide-drive.mjs", ["--limit", "0"]);
    assert.equal(second.status, 0, second.stderr);
    assert.doesNotMatch(second.stdout, /blueprint gaps/);
    assert.doesNotMatch(second.stdout, /proposal findings/);
    assert.equal(waveEvents(fx.db, PROPOSAL_SUGGESTIONS_KIND).length, 1, "idempotent: no second event");

    // Consume the finding through the real CLI; the next drive round writes a
    // fresh event whose detail.findings drops the consumed fingerprint.
    const consume = fx.cli("tide.mjs", ["findings", "consume", "999988887777", "--change", "add-successor", "--db", fx.db]);
    assert.equal(consume.status, 0, consume.stderr);
    const third = fx.cli("tide-drive.mjs", ["--limit", "0"]);
    assert.equal(third.status, 0, third.stderr);
    const after = waveEvents(fx.db, PROPOSAL_SUGGESTIONS_KIND);
    assert.equal(after.length, 2, "consuming the finding changes the detail → one new event");
    assert.deepEqual(after[1].detail.findings, []);
  });
});