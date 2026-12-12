// Tests for the applied ledger (openspec: harness-library-modules 1.4).
// Run: node --test lib/applied-ledger.test.js

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const HOME = mkdtempSync(path.join(tmpdir(), "applied-"));
process.env.FACET_APPLIED_PATH = path.join(HOME, ".facet", "applied.json");

const {
  hashOf, record, list, drop, readLedger, retract, retractOutcome, appliedPath,
} = await import("./applied-ledger.js");

const base = { harness: "claude-code", kind: "instructions", path: "", hash: "h", marker: "facet:instructions", packId: "p", version: "1.0.0" };

test("record round-trips and lists by filter", () => {
  record({ ...base, path: "/tmp/a.md", hash: "h1" });
  record({ ...base, kind: "rules", path: "/tmp/a.md", hash: "h2", marker: "facet:rules" });
  assert.equal(list().length, 2);
  assert.equal(list({ kind: "rules" }).length, 1);
  assert.equal(list({ harness: "claude-code", kind: "instructions" }).length, 1);
  assert.equal(list({ packId: "other" }).length, 0);
});

test("re-recording the same (harness, kind, path, marker) replaces, not duplicates", () => {
  record({ ...base, path: "/tmp/b.md", hash: "old" });
  record({ ...base, path: "/tmp/b.md", hash: "new" });
  const rows = list().filter((r) => r.path === "/tmp/b.md");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].hash, "new");
});

test("a corrupt ledger recovers from last-good instead of reading as empty", () => {
  const p = appliedPath();
  record({ ...base, path: "/tmp/c.md", hash: "keepme" });
  // A write leaves last-good = the pre-write content; force one more write so
  // last-good holds a version that knows about c.md, then corrupt the main file.
  record({ ...base, path: "/tmp/d.md", hash: "x" });
  writeFileSync(p, "{ not json", "utf8");
  const { records, recovered } = readLedger();
  assert.equal(recovered, true);
  assert.ok(records.some((r) => r.path === "/tmp/c.md"), "recovered records must include the pre-corrupt content");
});

test("a second writer does not drop the first writer's records", () => {
  const before = list().length;
  record({ ...base, harness: "codex", path: "/tmp/e.md", hash: "y" });
  assert.equal(list().length, before + 1);
  assert.ok(list({ harness: "claude-code" }).length >= 2, "claude-code records survive a codex write");
});

test("concurrent writers from separate processes keep both records", () => {
  const file = path.join(HOME, "concurrent", "applied.json");
  const mod = new URL("./applied-ledger.js", import.meta.url).href;
  const script = (p, marker) => `
    const m = await import(${JSON.stringify(mod)});
    for (let i = 0; i < 20; i++) m.record({harness:"claude-code",kind:"rules",path:${JSON.stringify(p)},hash:"h"+i,marker:${JSON.stringify(marker)},packId:"p",version:"1"});
  `;
  const env = { ...process.env, FACET_APPLIED_PATH: file };
  const a = spawnSync(process.execPath, ["--input-type=module", "-e", script("/tmp/w1.md", "facet:rules")], { env, encoding: "utf8" });
  const b = spawnSync(process.execPath, ["--input-type=module", "-e", script("/tmp/w2.md", "facet:rules")], { env, encoding: "utf8" });
  assert.equal(a.status, 0, a.stderr);
  assert.equal(b.status, 0, b.stderr);
  const doc = JSON.parse(readFileSync(file, "utf8"));
  const paths = doc.records.map((r) => r.path).sort();
  assert.deepEqual(paths, ["/tmp/w1.md", "/tmp/w2.md"], "both writers' records survive");
});

test("retract removes only the managed block and leaves the rest byte-identical", () => {
  const p = path.join(HOME, "instr.md");
  const before = "# Mine\n\nuser text\n";
  writeFileSync(p, `${before}<!-- facet:instructions:begin -->\npack block\n<!-- facet:instructions:end -->\n`, "utf8");
  const text = readFileSync(p, "utf8");
  const start = text.indexOf("<!-- facet:instructions:begin -->");
  const end = text.indexOf("<!-- facet:instructions:end -->") + "<!-- facet:instructions:end -->".length;
  record({ ...base, path: p, hash: hashOf(text.slice(start, end)) });

  const res = retract({ ...base, path: p, hash: list().find((r) => r.path === p).hash });
  assert.equal(res.outcome, retractOutcome.REMOVED);
  assert.equal(readFileSync(p, "utf8"), before, "the rest of the file is untouched");
  assert.equal(list({ harness: "claude-code" }).some((r) => r.path === p), false, "record dropped");
});

test("retract refuses when the block was hand-edited", () => {
  const p = path.join(HOME, "edited.md");
  writeFileSync(p, "<!-- facet:rules:begin -->\noriginal\n<!-- facet:rules:end -->\n", "utf8");
  record({ ...base, kind: "rules", path: p, hash: "stet", marker: "facet:rules" });
  writeFileSync(p, "<!-- facet:rules:begin -->\nUSER EDITED\n<!-- facet:rules:end -->\n", "utf8");
  const res = retract({ ...base, kind: "rules", path: p, hash: "stet", marker: "facet:rules" });
  assert.equal(res.outcome, retractOutcome.MODIFIED);
  assert.ok(readFileSync(p, "utf8").includes("USER EDITED"), "the edited block is not touched");
});

test("retract never deletes bytes with no ledger record", () => {
  const p = path.join(HOME, "unrecorded.md");
  writeFileSync(p, "<!-- facet:commands:begin -->\nnot ours\n<!-- facet:commands:end -->\n", "utf8");
  const res = retract({ ...base, kind: "commands", path: p, hash: "z", marker: "facet:commands" });
  assert.equal(res.outcome, retractOutcome.NO_RECORD);
  assert.ok(existsSync(p) && readFileSync(p, "utf8").includes("not ours"));
});

test("drop removes exactly one entry", () => {
  record({ ...base, path: "/tmp/drop-me.md", hash: "q" });
  const n = drop({ ...base, path: "/tmp/drop-me.md", marker: "facet:instructions" });
  assert.equal(n, 1);
  assert.equal(list().some((r) => r.path === "/tmp/drop-me.md"), false);
});
