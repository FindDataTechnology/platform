// CI mirror sync ledger (openspec: none — this is the CI plumbing itself).
//   node --test scripts/test-ci-mirror-sync.mjs
//
// The check that matters and the hook that acts on it. Both are small, and both
// fail in ways that LOOK fine (a gate that never ran reads exactly like a gate
// that passed), so the decision logic is pinned here rather than trusted.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");

test("the checker treats 'cannot tell' as unknown, never as fine", async () => {
  const src = await readFile(path.join(ROOT, "scripts", "check-ci-mirror.mjs"), "utf8");
  // Three distinct exits, and 2 must not collapse into 0.
  assert.match(src, /process\.exit\(state === "ok" \? 0 : state === "behind" \? 1 : 2\)/, "0/1/2 are distinct");
  assert.match(src, /this is NOT "fine" — treat it as unknown/, "the unknown state says so out loud");
  // It must read the snapshot's own baseCommit — not a commit date, not a tag.
  assert.match(src, /BUILD-INFO\.json/, "reads the snapshot manifest");
  assert.match(src, /baseCommit/, "compares the recorded private commit");
});

test("the checker answers against the real repo and reports a number", () => {
  let out = "";
  let code = 0;
  try {
    out = execFileSync("node", [path.join(ROOT, "scripts", "check-ci-mirror.mjs"), "--json"], { encoding: "utf8" });
  } catch (e) {
    code = e.status;
    out = String(e.stdout ?? "");
  }
  const body = JSON.parse(out);
  assert.ok(["ok", "behind", "unknown"].includes(body.state), `unexpected state ${body.state}`);
  assert.equal(code, body.state === "ok" ? 0 : body.state === "behind" ? 1 : 2, "exit code matches the state");
  if (body.state === "behind") {
    assert.ok(body.base && body.head, "a 'behind' verdict names both sides");
  }
});

test("the hook ignores everything that is not a landing on main", async () => {
  const hook = path.join(ROOT, "scripts", "hooks", "post-push-ci-mirror.sh");
  const run = (args) => {
    const r = execFileSync("bash", [hook, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { out: r, code: 0 };
  };
  const ZERO = "0".repeat(40);
  // A feature branch, a delete, and a non-fast-forward landing all no-op.
  assert.equal(run(["refs/heads/feat/x", "abc123", "def456"]).out.trim(), "", "non-main is silent");
  assert.equal(run(["refs/heads/main", ZERO, "def456"]).out.trim(), "", "a delete is silent");
  // (A real landing runs the publisher, which is judged by the checker's own
  // test above; this file must not publish from a unit test.)
});

test("the hook never fails a push", async () => {
  const src = await readFile(path.join(ROOT, "scripts", "hooks", "post-push-ci-mirror.sh"), "utf8");
  assert.match(src, /the push itself SUCCEEDED/, "failures say the push stood");
  // Every failure path must exit 0 — a gate that can fail a landing is worse
  // than a stale mirror.
  const exits = src.match(/^\s*exit (\d)$/gm) ?? [];
  for (const line of exits) {
    assert.match(line, /exit 0/, `non-zero exit found: ${line.trim()}`);
  }
});

test("the hook is opt-in, not auto-installed", async () => {
  const src = await readFile(path.join(ROOT, "scripts", "hooks", "post-push-ci-mirror.sh"), "utf8");
  assert.match(src, /It is deliberately NOT installed automatically/, "the doc says so");
  // And it must refuse to guess the repo root.
  assert.match(src, /git rev-parse --show-toplevel/, "resolves the root itself");
});
