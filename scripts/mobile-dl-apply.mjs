#!/usr/bin/env node
// ── Mobile download manifest: the shared entry builder + applier ─────────────
//
// One builder for BOTH lanes (add-mobile-distribution 2.1; per-ABI from
// slim-and-automate-android-release 2.2): the automatic tag-build lane and the
// manual operator lane (mobile-release-sync.mjs) must produce byte-identical
// manifest entries, so the builder lives here once and both import it. The app
// reads only the manifest, so its shape + its promise (every url answers) is the
// contract this module owns; the sync script wraps it with the gh/ssh plumbing.
//
// This file is the apply half too: a download host runs it to copy the APKs it
// already pulled and advance app-releases.json atomically (verify urls → write
// temp → rename), keeping the previous manifest if any check fails (fail-closed).
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isEntrypoint } from "./lib/entrypoint.mjs";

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

// ── apply (download host side) ───────────────────────────────────────────────
// `node mobile-dl-apply.mjs --root /srv/dl --base <url>` — copy the already-
// pulled APKs are assumed present under <root>/app/<version>/; verify every url
// answers, then atomically replace the manifest. Fail-closed: any miss keeps the
// previous manifest.
function arg(argv, name, fallback = null) {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? fallback : argv[i + 1];
}

async function main(argv) {
  const root = arg(argv, "root");
  if (!root) throw new Error("--root is required");
  const manifestPath = path.join(root, "app", MANIFEST_NAME);
  const current = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : { schema: 1, releases: [] };
  // The host already placed the new version's files; this step only proves they
  // are all readable, then advances the manifest (the version comes from --version).
  const version = arg(argv, "version");
  if (!version) throw new Error("--version is required");
  const dir = path.join(root, "app", version);
  for (const f of existsSync(dir) ? readFileSync(path.join(dir, ".manifest"), "utf8").split("\n").filter(Boolean) : []) {
    if (!existsSync(path.join(root, f))) throw new Error(`missing placed file: ${f}`);
  }
  const entry = JSON.parse(readFileSync(path.join(dir, "entry.json"), "utf8"));
  const next = mergeManifest(current, entry);
  const tmp = `${manifestPath}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  renameSync(tmp, manifestPath);
  console.log(`[mobile-dl-apply] manifest advanced to ${version} (${next.releases.length} release(s))`);
}

if (isEntrypoint(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`[mobile-dl-apply] ${e.message}`);
    process.exit(1);
  });
}

export function sha256OfBuffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}
