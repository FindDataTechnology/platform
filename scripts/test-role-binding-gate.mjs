// Role-binding gate: a change dispatch MUST carry the implementer role pack,
// or run packless only by explicit `--no-role`. This is the mechanism fix for
// the 2026-12-11 mistake: a raw `--harness doubao` lane wrote code with none of
// the implementer's persona/scope-lock/commit discipline, because pack binding
// was optional-and-silent.
//
// We assert three behaviors via the real CLI in --dry-run (no dispatch):
//   1. no --pack, no --no-role  → role auto-binds to tide-coding-roles/tide-implementer
//   2. --no-role                → role=NONE + an explicit warning on stderr
//   3. role default points at a pack that EXISTS on this authoring machine
//
// Run: node --test scripts/test-role-binding-gate.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "tide-run-backlog.mjs");
const REPO = path.resolve(path.dirname(SCRIPT), "..");
const ROLE_PACK = path.join(REPO, "..", "fleet-packs", "tide", "tide-coding-roles");

// A tiny git repo with one openspec change so the dispatcher reaches the
// dry-run plan (which is where the role line prints and nothing is dispatched).
function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "role-gate-"));
  const change = path.join(dir, "openspec", "changes", "demo-change");
  mkdirSync(change, { recursive: true });
  writeFileSync(path.join(change, "tasks.md"), "# Tasks\n\n- [ ] 1.1 do a thing\n");
  const g = (args) => execFileSync("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { encoding: "utf8" });
  g(["init", "-q"]); g(["add", "openspec"]); g(["commit", "-qm", "base"]);
  return dir;
}

function dryRun(dir, extra = []) {
  return spawnSync(process.execPath, [
    SCRIPT, "--changes", "demo-change", "--repo", dir, "--cwd", dir,
    "--harness", "doubao", "--limit", "1", "--db", path.join(dir, "t.db"),
    "--allow-in-flight", "--dry-run", ...extra,
  ], { encoding: "utf8", timeout: 60_000, env: { ...process.env } });
}

test("default: a change dispatch auto-binds the implementer role (no --pack needed)", () => {
  if (!existsSync(ROLE_PACK)) return; // authoring-machine only; CI has no fleet-packs
  const dir = fixture();
  try {
    const r = dryRun(dir);
    assert.match(r.stdout, /role=tide-coding-roles\/tide-implementer/, r.stdout + r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--no-role: the packless path is explicit and warns", () => {
  const dir = fixture();
  try {
    const r = dryRun(dir, ["--no-role"]);
    assert.match(r.stdout, /role=NONE \(packless A\/B\)/, r.stdout);
    assert.match(r.stderr, /--no-role — running the DELIBERATE packless A\/B path/, r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the default role pack path is the six-role pack (exists on the authoring machine)", () => {
  if (!existsSync(ROLE_PACK)) return;
  assert.ok(existsSync(path.join(ROLE_PACK, "manifest.json")), "role pack has a manifest");
});
