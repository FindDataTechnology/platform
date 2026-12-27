#!/usr/bin/env node
// ── Stable FACET service launcher ────────────────────────────────────────────
//
// launchd must never point at a developer/feature worktree. Every local FACET
// service (broker, capability tick, steward, goal watch) launches through this
// wrapper instead. It resolves `$FACET_RUNTIME_DIR/current` on every start,
// injects the active release's identity/path env, and execs the requested
// entrypoint from that immutable release directory.
//
// Usage:
//   facet-service.mjs <path-inside-release> [args...]
//
// Example (broker):
//   /opt/homebrew/bin/node ~/.facet/runtime/bin/facet-service.mjs facet/index.js

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const RELEASE_META_FILE = ".facet-release.json";

export function defaultRuntimeDir(env = process.env) {
  return path.resolve(env.FACET_RUNTIME_DIR || path.join(os.homedir(), ".facet", "runtime"));
}

export function resolveActiveRelease(runtimeDir) {
  const current = path.join(runtimeDir, "current");
  const real = fs.realpathSync(current);
  const stat = fs.statSync(real);
  if (!stat.isDirectory()) throw new Error(`active release is not a directory: ${real}`);
  return { currentPath: current, releaseDir: real };
}

export function readReleaseMeta(releaseDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(releaseDir, RELEASE_META_FILE), "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function resolveWebAsset(releaseDir) {
  try {
    const html = fs.readFileSync(path.join(releaseDir, "facet", "web", "dist", "index.html"), "utf8");
    const assets = [...html.matchAll(/(?:src|href)\s*=\s*["']\/?((?:assets\/)?[^"']+\.js)["']/g)].map(
      (m) => m[1],
    );
    return assets.find((asset) => /(?:^|\/)index-[^/]+\.js$/.test(asset)) || assets[0] || null;
  } catch {
    return null;
  }
}

export function buildServiceEnv({ baseEnv = process.env, runtimeDir, releaseDir, meta = {} }) {
  const env = {
    ...baseEnv,
    FACET_RUNTIME_DIR: runtimeDir,
    FACET_RELEASE_DIR: releaseDir,
    FACET_WEB_DIST: path.join(releaseDir, "facet", "web", "dist"),
    FACET_PACKS_DIR: path.join(releaseDir, "packs"),
    FACET_PROFILES_DIR: path.join(releaseDir, "capability-profiles"),
  };
  const sha = meta.sha || meta.buildSha || null;
  const builtAt = meta.builtAt || null;
  const webAsset = meta.webAsset || resolveWebAsset(releaseDir);
  if (sha) env.FACET_BUILD_SHA = sha;
  if (builtAt) env.FACET_BUILD_AT = builtAt;
  if (webAsset) env.FACET_WEB_ASSET = webAsset;
  return env;
}

export function resolveInterpreter(entryPath) {
  return entryPath.endsWith(".sh") ? "/bin/bash" : process.execPath;
}

export function resolveEntryPath(releaseDir, entry) {
  if (!entry || path.isAbsolute(entry) || entry.split(/[\\/]/).includes("..")) {
    throw new Error(`facet-service: entry must be a relative path inside the release: ${entry || "(missing)"}`);
  }
  const resolved = path.resolve(releaseDir, entry);
  const root = path.resolve(releaseDir) + path.sep;
  if (!resolved.startsWith(root)) {
    throw new Error(`facet-service: entry escapes release directory: ${entry}`);
  }
  if (!fs.existsSync(resolved)) {
    throw new Error(`facet-service: entry not found in active release: ${resolved}`);
  }
  return resolved;
}

export function main(argv = process.argv.slice(2), { env = process.env } = {}) {
  const [entry, ...args] = argv;
  if (!entry || entry === "--help" || entry === "-h") {
    console.error("usage: facet-service.mjs <path-inside-release> [args...]");
    return 2;
  }
  const runtimeDir = defaultRuntimeDir(env);
  const { releaseDir } = resolveActiveRelease(runtimeDir);
  const entryPath = resolveEntryPath(releaseDir, entry);
  const meta = readReleaseMeta(releaseDir);
  const childEnv = buildServiceEnv({ baseEnv: env, runtimeDir, releaseDir, meta });
  const child = spawn(resolveInterpreter(entryPath), [entryPath, ...args], {
    cwd: releaseDir,
    env: childEnv,
    stdio: "inherit",
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      try {
        child.kill(signal);
      } catch {
        // child already gone
      }
    });
  }
  child.on("error", (err) => {
    console.error(`facet-service: failed to start ${entryPath}: ${err.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => {
    if (signal) process.exit(0);
    process.exit(code ?? 1);
  });
  return null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const code = main();
  if (typeof code === "number") process.exit(code);
}