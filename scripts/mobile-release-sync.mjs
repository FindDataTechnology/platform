#!/usr/bin/env node
// ── Mobile release sync (add-mobile-distribution D2; per-ABI as of
//    slim-and-automate-android-release 2.1) ─────────────────────────────────
//
// The manual fallback of the app release chain. The automatic path is:
// tag build → per-ABI APKs on the GitHub Release + a bundle image on the
// private image registry →
// the download host's timer runs scripts/mobile-dl-apply.mjs, which copies the
// APKs and only then advances the manifest.
//
// This script is what an operator runs when that lane is down, or before the
// host timer is installed. It lands the SAME entry shape: buildEntry /
// mergeManifest are imported from mobile-dl-apply.mjs instead of reimplemented,
// so a manual run and an automatic run cannot drift (spec: 手工兜底与自动路径
// 同 sha256、同 URL 口径).
//
//   node scripts/mobile-release-sync.mjs app-v0.3.0 [--beta] [--dry-run]
//        [--skip-rsync] [--strict-all]
//
// app-v0.3.0 / v0.3.0 / 0.3.0 all resolve to the release tag app-v0.3.0 —
// mobile tags are `app-v*`; a bare `v*` is the desktop lane and must not be
// mistaken for one (2026-11-29 built an installer nobody asked for).
//
// The manifest is written ONLY after every url it publishes answers 200 — a
// dead link there is indistinguishable from "no update" (fail-closed).
//
// Env: DL_HOST (ssh host), DL_ROOT (default D:/fd-installers/dl on the Windows
//      laptop; POSIX roots still work for legacy hosts),
//      DL_BASE (public https base),
//      GH_REPO (default FindDataTechnology/platform).
// Run from an operator machine holding gh + ssh — never CI.

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import { isWindowsDlRoot, winUpload, winReadFile } from "./lib/dl-win.mjs";
import {
  APP_DIR_NAME,
  MANIFEST_NAME,
  abiOf,
  assertFormalVersion,
  buildEntry,
  compareSemver,
  mergeManifest,
} from "./mobile-dl-apply.mjs";

export { APP_DIR_NAME, MANIFEST_NAME, abiOf, assertFormalVersion, buildEntry, compareSemver, mergeManifest };

export function sha256Of(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** `app-v0.3.0`, `v0.3.0`, `0.3.0` → `0.3.0`; anything else is a usage error. */
export function versionFromTag(input) {
  const raw = String(input ?? "").trim();
  const m = /^(?:app-)?v?(\d+\.\d+\.\d+)$/.exec(raw);
  if (!m) throw new Error(`"${raw}" is not app-v<MAJOR.MINOR.PATCH> (v<ver> and <ver> are accepted aliases)`);
  return m[1];
}

export function releaseTagFor(version) {
  return `app-v${version}`;
}

/**
 * Every .apk on the Release, resolved to its ABI. abiOf() refuses the x86 test
 * lane and a universal package — a release carrying either is a broken build,
 * not something to publish (spec: 测试 ABI 不进公开清单).
 */
export function pickApkAssets(assets, version) {
  const apks = (assets ?? []).filter((a) => /\.apk$/i.test(a.name));
  if (!apks.length) throw new Error(`release ${releaseTagFor(version)} carries no .apk asset`);
  return apks.map((asset) => {
    const abi = abiOf(asset.name);
    if (abi === "test") throw new Error(`${asset.name} is a TEST-lane package (x86/x86_64) — never published`);
    if (!abi) throw new Error(`${asset.name} has no ABI suffix (a universal package is the pre-split shape) — never published`);
    return { abi, asset };
  });
}

/** The urls a manifest entry promises, new `artifacts[]` shape first, then flat. */
export function manifestUrls(release) {
  const artifacts = Array.isArray(release?.artifacts) ? release.artifacts : [];
  if (artifacts.length) return artifacts.map((a) => a.url).filter(Boolean);
  return typeof release?.url === "string" ? [release.url] : [];
}

// Every url in the manifest must answer 200. Legacy flat entries (0.2.0) are
// still checked through their single `url`, so an old release does not become
// an invisible dead link just because it predates artifacts[].
export function deadLinks(manifest, check) {
  const dead = [];
  for (const release of manifest?.releases ?? []) {
    for (const url of manifestUrls(release)) if (!check(url)) dead.push(url);
  }
  return dead;
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: "utf8", ...opts });
  if (res.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed:\n${res.stderr || res.stdout}`);
  return res.stdout;
}

const USAGE = "usage: mobile-release-sync.mjs app-v<semver> [--beta] [--dry-run] [--skip-rsync] [--strict-all]";

async function main() {
  const tag = process.argv[2];
  if (!tag || tag.startsWith("--")) {
    console.error(USAGE);
    process.exit(2);
  }
  const flags = new Set(process.argv.slice(3).filter((a) => a.startsWith("--")));
  const version = versionFromTag(tag);
  assertFormalVersion(version);
  const releaseTag = releaseTagFor(version);

  const repo = process.env.GH_REPO || "FindDataTechnology/platform";
  const dlHost = process.env.DL_HOST;
  const dlRoot = process.env.DL_ROOT || "D:/fd-installers/dl";
  const dlBase = process.env.DL_BASE || "https://platform.finddatatech.cloud/dl";

  const release = JSON.parse(run("gh", ["api", `repos/${repo}/releases/tags/${releaseTag}`]));
  const picked = pickApkAssets(release.assets, version);
  console.log(`[1/4] ${releaseTag}: ${picked.map((p) => `${p.abi}=${p.asset.name}`).join(", ")}`);

  const cacheDir = path.join(homedir(), ".cache", "fd-mobile-release", version);
  mkdirSync(cacheDir, { recursive: true });
  const apks = [];
  for (const { asset } of picked) {
    const file = path.join(cacheDir, asset.name);
    if (existsSync(file) && statSync(file).size !== asset.size) rmSync(file, { force: true });
    if (!existsSync(file)) {
      console.log(`      downloading ${asset.name} …`);
      execFileSync("gh", ["release", "download", releaseTag, "--repo", repo, "--pattern", asset.name, "--dir", cacheDir], {
        stdio: "inherit",
      });
    }
    const size = statSync(file).size;
    if (size !== asset.size) throw new Error(`${asset.name} is ${size} bytes, release says ${asset.size} — refusing to publish a truncated APK`);
    apks.push({ name: asset.name, size, sha256: sha256Of(file) });
  }

  const entry = buildEntry({
    version,
    apks,
    base: dlBase,
    releasedAt: (release.published_at || "").slice(0, 10) || new Date().toISOString().slice(0, 10),
  });
  if (flags.has("--beta")) entry.prerelease = true;
  console.log(`[2/4] ${entry.artifacts.map((a) => `${a.abi} ${a.sha256.slice(0, 16)}…`).join(", ")}`);

  if (flags.has("--dry-run")) {
    console.log(JSON.stringify(mergeManifest(null, entry), null, 2));
    console.log("[dry-run] stopping before upload/manifest write");
    return;
  }
  if (flags.has("--skip-rsync")) {
    console.log("[3/4] skipped (--skip-rsync)");
    return;
  }
  if (!dlHost) throw new Error("DL_HOST is not set — set it or pass --skip-rsync");

  const win = isWindowsDlRoot(dlRoot);
  const versionDir = `${dlRoot}/${APP_DIR_NAME}/${version}`;
  const dest = `${dlHost}:${versionDir}/`;
  const apkFiles = picked.map((p) => path.join(cacheDir, p.asset.name));
  if (win) {
    winUpload(dlHost, apkFiles, versionDir);
    console.log(`[3/4] uploaded ${picked.length} APK(s) → ${dest}`);
  } else {
    run("rsync", ["-c", "--progress", ...apkFiles, dest]);
    console.log(`[3/4] rsynced ${picked.length} APK(s) → ${dest}`);
  }

  // Read the live manifest back so a re-run merges instead of overwriting.
  let existing = { schema: 1, releases: [] };
  try {
    const manifestPath = `${dlRoot}/${APP_DIR_NAME}/${MANIFEST_NAME}`;
    const raw = win
      ? winReadFile(dlHost, manifestPath)
      : run("ssh", [dlHost, `cat ${manifestPath} 2>/dev/null || echo '{"schema":1,"releases":[]}'`]);
    if (String(raw).trim()) existing = JSON.parse(raw);
  } catch {
    /* first publish */
  }
  const next = mergeManifest(existing, entry);

  // Fail closed: verify every url this write would publish BEFORE the manifest
  // moves. A static host can answer a moment after rsync, hence the retries.
  // Ask for one byte (Range: bytes=0-0) instead of downloading the whole APK:
  // a full GET of a ~56 MB APK over a slow uplink times out even when the URL
  // is healthy, which kept the manifest stuck behind a 30s timeout. Hosts that
  // ignore Range answer 200; hosts that honor it answer 206.
  const urlAnswers = (url) => {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const res = spawnSync("curl", ["-sS", "--max-time", "30", "-r", "0-0", "-o", "/dev/null", "-w", "%{http_code}", url], {
        encoding: "utf8",
      });
      const code = res.stdout.trim();
      if (res.status === 0 && (code === "200" || code === "206")) return true;
      if (attempt < 3) spawnSync("sleep", ["5"]);
    }
    return false;
  };
  const gate = flags.has("--strict-all") ? next : { releases: [entry] };
  const dead = deadLinks(gate, urlAnswers);
  if (dead.length) throw new Error(`manifest would list unreachable artifact(s) — NOT advanced: ${dead.join(", ")}`);

  const manifestFile = path.join(cacheDir, MANIFEST_NAME);
  writeFileSync(manifestFile, `${JSON.stringify(next, null, 2)}\n`);
  if (win) {
    winUpload(dlHost, [manifestFile], `${dlRoot}/${APP_DIR_NAME}`);
  } else {
    run("rsync", ["-c", manifestFile, `${dlHost}:${dlRoot}/${APP_DIR_NAME}/`]);
  }
  console.log(`[4/4] manifest now lists ${next.releases.map((r) => r.version).join(", ")}`);
  console.log(`      all ${entry.artifacts.length} url(s) this entry publishes answer 200`);
}

const isDirectRun = isEntrypoint(import.meta.url);
if (isDirectRun) {
  main().catch((err) => {
    console.error(`mobile-release-sync failed: ${err.message}`);
    process.exit(1);
  });
}
