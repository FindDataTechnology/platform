// All production configureWaveLedgerDb sites converge on ONE path.
//
// Split-brain history (2026-12-11): four writers kept private fleets.db files —
// board dispatch, fleet routes, the 壹座 server and a stale dev fallback — while
// every reader used ~/.facet/tide.db. A wave started on one host was invisible
// to the others. Since the ledger is process-global and last-write-wins, mount
// ORDER decided behavior. This test makes order irrelevant: every production
// site now resolves tideDbPath(), and this file pins that.
//
// Run: node --test test/facet-ledger-convergence.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const strip = (rel) =>
  readFileSync(path.join(REPO, rel), "utf8")
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join("\n");

test("every facet-side configure site passes tideDbPath(), never a fleets.db path", () => {
  for (const rel of ["facet/index.js", "facet/board-dispatch.js", "facet/fleets-routes.js"]) {
    const src = strip(rel);
    assert.match(src, /configureWaveLedgerDb\(\s*(ledger\.)?configureWaveLedgerDb\(|configureWaveLedgerDb\(/, `${rel} configures the ledger`);
    // Match to the line end — tideDbPath() itself contains parens.
    const calls = [...src.matchAll(/configureWaveLedgerDb\(([^\n]+)/g)].map((m) => m[1].trim());
    // facet/index.js calls the bare import; the others go through a `ledger.`
    // namespace alias — normalize and require tideDbPath() in every call.
    for (const arg of calls) {
      assert.match(arg, /tideDbPath\(\)/, `${rel}: configureWaveLedgerDb(${arg}) must resolve tideDbPath()`);
    }
  }
});

test("壹座 honours TIDE_DB before its dev fallback", () => {
  const src = strip("server.js");
  const call = /configureWaveLedgerDb\(([\s\S]*?)\);/.exec(src);
  assert.ok(call, "server.js configures the ledger");
  assert.match(call[1], /process\.env\.TIDE_DB/, "TIDE_DB first");
  assert.match(call[1], /storeDir\("data"\)/, "dev fallback retained");
});
