#!/usr/bin/env node
// ── Stable bootstrap for the local FACET runtime manager ─────────────────────
//
// launchd points at ~/.facet/runtime/bin/facet-runtime.mjs. That path is this
// tiny, rarely-changing bootstrap; the real manager is bin/manager.mjs
// (promoted from a release only after `--help` smoke validation) and the
// previous manager is kept at bin/manager.previous.mjs.
//
// If the current manager exits 2 (manager crash / bad module load; 1 is a
// handled sync failure), the bootstrap tries the previous manager once. This
// keeps a bad release from bricking the self-update loop.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export function validateManager(file, { spawnFn = spawnSync } = {}) {
  if (!file || !fs.existsSync(file)) return { ok: false, reason: "missing" };
  const res = spawnFn(process.execPath, [file, "--help"], { encoding: "utf8", timeout: 8000 });
  if (res?.error) return { ok: false, reason: res.error.message };
  if (res?.status !== 0) {
    return { ok: false, reason: String(res?.stderr || res?.stdout || `exit ${res?.status}`).trim().slice(0, 300) };
  }
  return { ok: true };
}

export function runBootstrap(
  argv = process.argv.slice(2),
  { binDir = path.dirname(fileURLToPath(import.meta.url)), env = process.env, spawnFn = spawnSync, validateFn = validateManager } = {},
) {
  const candidates = [path.join(binDir, "manager.mjs"), path.join(binDir, "manager.previous.mjs")];
  const valid = [];
  for (const file of candidates) {
    const check = validateFn(file);
    if (check.ok) valid.push(file);
  }
  if (!valid.length) {
    console.error(
      `facet-runtime bootstrap: no valid manager in ${binDir} (checked ${candidates.map((f) => path.basename(f)).join(", ")})`,
    );
    return 2;
  }
  for (let i = 0; i < valid.length; i += 1) {
    const file = valid[i];
    const res = spawnFn(process.execPath, [file, ...argv], {
      stdio: "inherit",
      env: {
        ...env,
        FACET_RUNTIME_BOOTSTRAP: "1",
        FACET_RUNTIME_MANAGER_FILE: file,
      },
    });
    if (!res?.error && (res?.status === 0 || res?.status === 1)) return res.status;
    const detail = res?.error?.message || res?.signal || `exit ${res?.status}`;
    console.error(
      `facet-runtime bootstrap: manager ${path.basename(file)} failed (${detail})` +
        `${i + 1 < valid.length ? "; trying previous manager" : ""}`,
    );
  }
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exit(runBootstrap());
}