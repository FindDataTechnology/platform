// §8.2: backfill provenance over a REAL-shaped legacy installed.json.
// Two claims, both negative-controlled: an attributable skill dir is recorded
// with `origin: backfilled`; a target whose bytes cannot be told apart is
// reported as unknown, never guessed.
//   node --test scripts/test-applied-ledger-backfill.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmp = mkdtempSync(path.join(tmpdir(), "ledger-backfill-"));
test.after(() => rmSync(tmp, { recursive: true, force: true }));

function seed(home, { installs, skills }) {
  mkdirSync(path.join(home, ".facet"), { recursive: true });
  writeFileSync(path.join(home, ".facet", "installed.json"), JSON.stringify({ installs }));
  const dir = path.join(home, ".claude", "skills");
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(skills)) {
    mkdirSync(path.join(dir, name), { recursive: true });
    writeFileSync(path.join(dir, name, "SKILL.md"), body);
  }
  process.env.FACET_APPLIED_PATH = path.join(home, ".facet", "applied.json");
}

test("one attributable skill dir is backfilled and marked", async () => {
  const home = path.join(tmp, "h1");
  seed(home, {
    installs: [{ packId: "pk1", target: "claude-code", scope: "用户级", project: null, version: 3, name: "n" }],
    skills: { only: "---\nname: only\n---\n" },
  });
  const led = await import("../lib/applied-ledger.js");
  const r = led.backfillFromInstalled({ home });
  assert.equal(r.backfilled.length, 1);
  assert.equal(r.unknown.length, 0);
  const rec = led.list({ packId: "pk1" });
  assert.equal(rec.length, 1);
  assert.equal(rec[0].kind, "skills");
  assert.equal(rec[0].origin, "backfilled");
  assert.equal(rec[0].hash, led.hashTree(path.join(home, ".claude", "skills", "only")));
});

test("several skills present ⇒ unknown, nothing recorded (negative control)", async () => {
  const home = path.join(tmp, "h2");
  seed(home, {
    installs: [{ packId: "pk2", target: "claude-code", scope: "用户级", project: null, version: 1, name: "n" }],
    skills: { a: "a", b: "b" },
  });
  const led = await import("../lib/applied-ledger.js");
  const r = led.backfillFromInstalled({ home });
  assert.equal(r.backfilled.length, 0);
  assert.equal(r.unknown.length, 1);
  assert.match(r.unknown[0].reason, /not ascertainable/);
  assert.equal(led.list({ packId: "pk2" }).length, 0, "no bytes were attributed");
});

test("a target with no resolvable skills dir is reported unknown, not guessed", async () => {
  const home = path.join(tmp, "h3");
  seed(home, {
    installs: [{ packId: "pk3", target: "codex", scope: "用户级", project: null, version: 1, name: "n" }],
    skills: {},
  });
  const led = await import("../lib/applied-ledger.js");
  const r = led.backfillFromInstalled({ home });
  assert.equal(r.backfilled.length, 0);
  assert.match(r.unknown[0].reason, /no attributable bytes/);
});

test("a dangling symlink in the skills dir does not abort the scan", async () => {
  const home = path.join(tmp, "h4");
  seed(home, {
    installs: [{ packId: "pk4", target: "claude-code", scope: "用户级", project: null, version: 1, name: "n" }],
    skills: { real: "r" },
  });
  const { symlinkSync } = await import("node:fs");
  symlinkSync(path.join(tmp, "does-not-exist"), path.join(home, ".claude", "skills", "dangling"));
  const led = await import("../lib/applied-ledger.js");
  const r = led.backfillFromInstalled({ home });
  assert.equal(r.backfilled.length, 1, "the readable one is still found");
});
