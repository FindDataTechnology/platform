#!/usr/bin/env node
// ── Mobile download manifest: the shared entry builder + host applier ────────
//
// One builder for BOTH lanes (add-mobile-distribution 2.1; per-ABI from
// slim-and-automate-android-release 2.2): the automatic tag-build lane and the
// manual operator lane (mobile-release-sync.mjs) must produce byte-identical
// manifest entries, so the builder lives here once and both import it. The app
// reads only the manifest, so its shape + its promise (every url answers) is the
// contract this module owns; the sync script wraps it with the gh/ssh plumbing.
//
// This file is also copied verbatim into the host bundle image as
// /bundle/apply.mjs (next to /bundle/entry.json and /bundle/apks/), so it must
// stay SELF-CONTAINED: no relative imports beyond Node built-ins.
//
// Modes:
//   --emit-entry ...   build entry.json from the APK directory (tag-build lane)
//   --root DIR [...]   copy bundled APKs, prove every URL answers 200, then
//                      atomically advance app-releases.json (fail-closed)
//   --root DIR --dry-run   print the merged manifest without copying/writing/net
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const APP_DIR_NAME = "app";
export const MANIFEST_NAME = "app-releases.json";

// The two formal ABIs a release ships. x86/x86_64 are the e2e/emulator lane and
// never reach the public manifest (a 124MB all-ABI package is the regression
// this split exists to prevent).
const FORMAL_ABIS = Object.freeze(["arm64-v8a", "armeabi-v7a"]);
const TEST_ABI = /x86(_64)?$/;

/** `0.3.0` is formal; `0.3.0-beta` and `0.3` are not. */
export function assertFormalVersion(version) {
  if (/-/.test(String(version))) throw new Error(`pre-releases must not reach the manifest: ${version}`);
  if (!/^\d+\.\d+\.\d+$/.test(String(version))) throw new Error(`not a formal version: ${version}`);
}

/** ABI suffix of an APK filename, or null when there is none (pre-split shape). */
export function abiOf(name) {
  const base = String(name).replace(/\.apk$/i, "");
  const m = /-([a-z0-9_]+-?[a-z0-9_]*|[a-z0-9_]+)$/.exec(base);
  for (const abi of FORMAL_ABIS) if (base.endsWith(`-${abi}`)) return abi;
  if (TEST_ABI.test(base)) return "test";
  void m;
  return null;
}

/** semver compare over major.minor.patch only (no pre-release tags land here). */
export function compareSemver(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * One release entry from a version + its per-ABI APKs. Requires BOTH formal
 * ABIs (a formal release is split, never partial); refuses a test-lane or
 * un-suffixed package. The flat `url`/`filename`/`size`/`sha256` fields mirror
 * arm64 (the dominant device) for pre-`artifacts[]` readers.
 */
export function buildEntry({ version, apks, base, releasedAt }) {
  assertFormalVersion(version);
  const byAbi = new Map();
  for (const a of apks ?? []) {
    const abi = abiOf(a.name);
    if (abi === "test") throw new Error(`a TEST-lane package must not be published: ${a.name}`);
    if (!abi) throw new Error(`a package with no ABI suffix must not be published: ${a.name}`);
    byAbi.set(abi, a);
  }
  const missing = FORMAL_ABIS.filter((a) => !byAbi.has(a));
  if (missing.length) throw new Error(`missing ABI(s): ${missing.join(", ")}`);

  const dir = `${String(base).replace(/\/+$/, "")}/app/${version}`;
  // artifacts order: arm64 first (flat fields mirror it), then the rest.
  const ordered = ["arm64-v8a", ...FORMAL_ABIS.filter((a) => a !== "arm64-v8a")];
  const artifacts = ordered.map((abi) => {
    const a = byAbi.get(abi);
    const name = path.basename(a.name);
    return { abi, filename: name, size: a.size, sha256: a.sha256, url: `${dir}/${name}` };
  });
  const lead = artifacts[0];
  return {
    version,
    released_at: releasedAt,
    prerelease: false,
    filename: lead.filename,
    size: lead.size,
    sha256: lead.sha256,
    url: lead.url,
    artifacts,
  };
}

/**
 * Newest-first manifest merge. Same version replaces in place; a pre-release is
 * never published; legacy flat entries are kept untouched (their `url` is not
 * rewritten, they carry no `artifacts[]`).
 */
export function mergeManifest(manifest, entry) {
  if (entry?.prerelease) return manifest ?? { schema: 1, releases: [] };
  const base = manifest && Array.isArray(manifest.releases) ? manifest.releases : [];
  const kept = base.filter((r) => r.version !== entry.version);
  const releases = [...kept, entry].sort((a, b) => compareSemver(b.version, a.version));
  return { schema: manifest?.schema ?? 1, releases };
}

export function sha256OfBuffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function sha256OfFile(file) {
  return sha256OfBuffer(readFileSync(file));
}

/** Artifact URLs whose answer 200 is required before the manifest advances. */
export function entryUrls(entry) {
  if (Array.isArray(entry?.artifacts) && entry.artifacts.length) return entry.artifacts.map((a) => a.url).filter(Boolean);
  return entry?.url ? [entry.url] : [];
}

function assertEntryShape(entry) {
  if (!entry || typeof entry !== "object") throw new Error("entry must be a JSON object");
  assertFormalVersion(entry.version);
  if (entry.prerelease) throw new Error(`pre-releases must not be applied: ${entry.version}`);
  const artifacts = Array.isArray(entry.artifacts) ? entry.artifacts : [];
  if (!artifacts.length) throw new Error(`entry ${entry.version} has no artifacts[]`);
  const seen = new Set();
  for (const a of artifacts) {
    if (!FORMAL_ABIS.includes(a?.abi)) throw new Error(`unexpected artifact ABI: ${a?.abi}`);
    if (seen.has(a.abi)) throw new Error(`duplicate artifact for ${a.abi}`);
    seen.add(a.abi);
    const filename = String(a.filename ?? "");
    if (!filename || path.basename(filename) !== filename || !filename.toLowerCase().endsWith(".apk")) {
      throw new Error(`unsafe artifact filename: ${a.filename}`);
    }
    if (!Number.isInteger(a.size) || a.size <= 0) throw new Error(`invalid size for ${filename}: ${a.size}`);
    if (!/^[0-9a-f]{64}$/i.test(String(a.sha256 ?? ""))) throw new Error(`invalid sha256 for ${filename}`);
    if (!/^https?:\/\//i.test(String(a.url ?? ""))) throw new Error(`invalid url for ${filename}: ${a.url}`);
    if (!String(a.url).endsWith(`/app/${entry.version}/${filename}`)) {
      throw new Error(`url for ${filename} is not under /app/${entry.version}/: ${a.url}`);
    }
  }
  const missing = FORMAL_ABIS.filter((abi) => !seen.has(abi));
  if (missing.length) throw new Error(`missing ABI(s): ${missing.join(", ")}`);
  return artifacts;
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function arg(argv, name, fallback = null) {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const value = argv[i + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`--${name} requires a value`);
  return value;
}

/**
 * Build entry.json from the APK directory. Used by app-build.yml's dl-publish
 * job before the bundle image is assembled; the manual lane calls buildEntry
 * directly with GitHub Release asset metadata.
 */
export function emitEntry({ apkDir, version, base, releasedAt, out }) {
  if (!apkDir) throw new Error("--apk-dir is required");
  if (!version) throw new Error("--version is required");
  if (!base) throw new Error("--base is required");
  if (!out) throw new Error("--out is required");
  assertFormalVersion(version);
  if (!existsSync(apkDir)) throw new Error(`--apk-dir not found: ${apkDir}`);
  const files = readdirSync(apkDir)
    .filter((name) => name.toLowerCase().endsWith(".apk"))
    .sort();
  if (!files.length) throw new Error(`no .apk files in ${apkDir}`);
  const apks = files.map((name) => ({
    name,
    size: statSync(path.join(apkDir, name)).size,
    sha256: sha256OfFile(path.join(apkDir, name)),
  }));
  const entry = buildEntry({ version, apks, base, releasedAt: releasedAt || new Date().toISOString().slice(0, 10) });
  assertEntryShape(entry);
  mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  writeFileSync(out, `${JSON.stringify(entry, null, 2)}\n`, "utf8");
  return entry;
}

function verifyBundledApks(entry, apkDir) {
  const artifacts = assertEntryShape(entry);
  for (const a of artifacts) {
    const file = path.join(apkDir, a.filename);
    if (!existsSync(file)) throw new Error(`missing bundled APK: ${file}`);
    const size = statSync(file).size;
    if (size !== a.size) throw new Error(`${a.filename} is ${size} bytes, entry says ${a.size}`);
    const sha = sha256OfFile(file);
    if (sha !== String(a.sha256).toLowerCase()) throw new Error(`${a.filename} sha256 mismatch (bundle vs entry)`);
  }
  return artifacts;
}

function placeApks(entry, { apkDir, root }) {
  const artifacts = assertEntryShape(entry);
  const versionDir = path.join(root, APP_DIR_NAME, entry.version);
  mkdirSync(versionDir, { recursive: true });
  for (const a of artifacts) {
    const dest = path.join(versionDir, a.filename);
    const bundled = apkDir ? path.join(apkDir, a.filename) : null;
    if (bundled && existsSync(bundled)) {
      if (sha256OfFile(bundled) !== String(a.sha256).toLowerCase()) throw new Error(`bundled APK changed: ${a.filename}`);
      if (!existsSync(dest) || statSync(dest).size !== a.size || sha256OfFile(dest) !== String(a.sha256).toLowerCase()) {
        copyFileSync(bundled, dest);
      }
    }
    if (!existsSync(dest)) throw new Error(`missing placed APK: ${dest}`);
    if (statSync(dest).size !== a.size) throw new Error(`placed APK size mismatch: ${dest}`);
    if (sha256OfFile(dest) !== String(a.sha256).toLowerCase()) throw new Error(`placed APK sha256 mismatch: ${dest}`);
  }
  return artifacts;
}

async function defaultUrlCheck(url, { fetchImpl = globalThis.fetch, attempts = 3, delayMs = 3000 } = {}) {
  if (typeof fetchImpl !== "function") throw new Error("global fetch is unavailable; cannot verify artifact urls");
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const res = await fetchImpl(url, {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(20000),
      });
      if (res.status === 200) {
        try {
          await res.body?.cancel?.();
        } catch {
          // body already consumed/closed — status is what we needed
        }
        return true;
      }
      try {
        await res.body?.cancel?.();
      } catch {
        // ignore
      }
    } catch {
      // retry below
    }
    if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return false;
}

/**
 * Apply one entry to a download root. Dry-run reads/merges only; a real run
 * copies the bundled APKs, requires every URL to answer 200, and only then
 * atomically replaces app-releases.json. A failed check leaves the previous
 * manifest untouched.
 */
export async function applyBundle({ root, entry, apkDir = null, dryRun = false, urlCheck = null }) {
  if (!root) throw new Error("--root is required");
  assertEntryShape(entry);
  if (apkDir && existsSync(apkDir)) verifyBundledApks(entry, apkDir);
  const manifestPath = path.join(root, APP_DIR_NAME, MANIFEST_NAME);
  const current = existsSync(manifestPath) ? readJson(manifestPath) : { schema: 1, releases: [] };
  if (current && !Array.isArray(current.releases)) throw new Error(`existing manifest is not { releases: [] }: ${manifestPath}`);
  const next = mergeManifest(current, entry);
  if (dryRun) return { manifest: next, placed: [], verified: 0 };

  const placed = placeApks(entry, { apkDir, root });
  const check = urlCheck || defaultUrlCheck;
  const dead = [];
  const urls = entryUrls(entry);
  for (const url of urls) {
    if (!(await check(url))) dead.push(url);
  }
  if (dead.length) {
    throw new Error(`manifest would list unreachable artifact(s) — NOT advanced: ${dead.join(", ")}`);
  }

  mkdirSync(path.dirname(manifestPath), { recursive: true });
  const tmp = `${manifestPath}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  renameSync(tmp, manifestPath);
  return { manifest: next, placed: placed.map((a) => path.join(root, APP_DIR_NAME, entry.version, a.filename)), verified: urls.length };
}

const USAGE = `usage:
  mobile-dl-apply.mjs --emit-entry --apk-dir DIR --version X.Y.Z --base URL [--released-at YYYY-MM-DD] --out FILE
  mobile-dl-apply.mjs --root DIR [--entry FILE] [--apk-dir DIR] [--version X.Y.Z] [--dry-run]
  mobile-dl-apply.mjs --help

--root reads entry.json + apks/ from the script directory by default (the bundle
image layout), copies the APKs to <root>/app/<version>/, requires every artifact
URL to answer HTTP 200, then atomically replaces <root>/app/app-releases.json.
--dry-run prints the merged manifest and writes/copies/fetches nothing.`;

function usageError(message) {
  const err = new Error(`${message}\n\n${USAGE}`);
  err.showUsage = true;
  return err;
}

export async function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    return 0;
  }
  if (argv.includes("--emit-entry")) {
    const entry = emitEntry({
      apkDir: arg(argv, "apk-dir"),
      version: arg(argv, "version"),
      base: arg(argv, "base"),
      releasedAt: arg(argv, "released-at"),
      out: arg(argv, "out"),
    });
    console.log(`[mobile-dl-apply] wrote entry for ${entry.version} (${entry.artifacts.length} artifacts)`);
    return 0;
  }

  const root = arg(argv, "root");
  if (!root) throw usageError("--root is required (or use --emit-entry)");
  const dryRun = argv.includes("--dry-run");
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const wantVersion = arg(argv, "version");

  let entryPath = arg(argv, "entry");
  if (!entryPath) {
    const bundled = path.join(scriptDir, "entry.json");
    entryPath = existsSync(bundled)
      ? bundled
      : wantVersion
        ? path.join(root, APP_DIR_NAME, wantVersion, "entry.json")
        : bundled;
  }
  if (!existsSync(entryPath)) throw new Error(`entry file not found: ${entryPath}`);
  const entry = readJson(entryPath);
  if (wantVersion && entry.version !== wantVersion) {
    throw new Error(`entry version ${entry.version} does not match --version ${wantVersion}`);
  }

  let apkDir = arg(argv, "apk-dir");
  if (!apkDir) {
    const bundledApks = path.join(scriptDir, "apks");
    if (existsSync(bundledApks)) apkDir = bundledApks;
  }

  const result = await applyBundle({ root, entry, apkDir, dryRun });
  if (dryRun) {
    console.log(JSON.stringify(result.manifest, null, 2));
    console.log(`[mobile-dl-apply] dry-run: would advance ${root} to ${entry.version} (nothing written)`);
    return 0;
  }
  console.log(
    `[mobile-dl-apply] manifest advanced to ${entry.version} (${result.manifest.releases.length} release(s), ${result.verified} url(s) answered 200)`,
  );
  return 0;
}

function isDirectEntry() {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectEntry()) {
  main(process.argv.slice(2)).then(
    (code) => {
      if (code) process.exit(code);
    },
    (err) => {
      console.error(`[mobile-dl-apply] ${err.message}`);
      process.exit(1);
    },
  );
}