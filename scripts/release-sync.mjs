#!/usr/bin/env node
// release-sync — the add-desktop-release one-shot publish chain (design D2).
//
//   node scripts/release-sync.mjs v1.3.0 [--beta=windows] [--dl-live] [--dry-run] [--prune] [--skip-rsync]
//
// Steps (each fails loudly at the offending step; nothing is committed before
// the snapshot passes the site's own validation rules):
//   1. gh api  → the GitHub Release + its assets for <tag>
//   2. map     → download-center snapshot entry (asset-name mapping, design D3:
//                macos links the arm64 dmg + the Release page; windows links
//                the exe directly; x64 dmg is synced to dl but not linked)
//   3. write   → merge into fd-official-web src/data/desktop-releases.json
//                (newest-first, same-version replace = re-runnable), commit,
//                push both remotes (the site rolls on the image line)
//   4. rsync   → download assets to a local cache, rsync to the dl host under
//                /platform/<version>/; then publish the UPDATE LANE at
//                /platform/lane/ (latest*.yml + channel.json, installers
//                hard-linked in under the names the ymls declare) and read it
//                back over HTTPS the way a client would;
//                --prune keeps the newest 2 version dirs (never lane/)
//
// Env: FD_WEB_DIR (default ~/finddata/fd-official-web), DL_HOST, DL_ROOT
// (default D:/fd-installers/dl on the Windows laptop; a POSIX root like /srv/dl
// still works for legacy hosts), GH_REPO (default FindDataTechnology/platform).
// Run from a dev machine holding gh + gitee + ssh credentials — never CI.

import { execFileSync, spawnSync } from "node:child_process";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";
import { generateLatestYml } from "../electron/updater-core.js";
import { isWindowsDlRoot, winUpload, winHardlink, winListDir, winRemoveDirs, winVersionListing } from "./lib/dl-win.mjs";

// ── Snapshot rules (mirror of fd-official-web src/lib/desktop-releases.ts ──
// the cross-repo contract; both sides change together, see
// openspec/changes/add-desktop-release/notes/desktop-releases-snapshot-contract.md)

const DESKTOP_PLATFORMS = ["macos", "windows", "linux"];
const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HTTPS = /^https:\/\//;

export function validateSnapshot(snap) {
  if (!snap || typeof snap !== "object") throw new Error("snapshot must be an object");
  if (typeof snap.schema !== "number") throw new Error('missing numeric "schema" field');
  if (!Array.isArray(snap.releases)) throw new Error('"releases" must be an array');
  snap.releases.forEach((release, i) => {
    const at = `releases[${i}]`;
    if (typeof release.version !== "string" || !release.version) {
      throw new Error(`${at} is missing required field "version"`);
    }
    if (!SEMVER.test(release.version)) {
      throw new Error(`${at} has a non-semantic "version" "${release.version}" — use MAJOR.MINOR.PATCH`);
    }
    if (typeof release.released_at !== "string" || !DATE.test(release.released_at)) {
      throw new Error(`release "${release.version}" has an invalid "released_at" — use YYYY-MM-DD`);
    }
    if (!release.platforms || typeof release.platforms !== "object") {
      throw new Error(`release "${release.version}" is missing required field "platforms"`);
    }
    for (const [key, p] of Object.entries(release.platforms)) {
      if (!DESKTOP_PLATFORMS.includes(key)) {
        throw new Error(`release "${release.version}" holds unknown platform key "${key}"`);
      }
      if (typeof p.beta !== "boolean") {
        throw new Error(`release "${release.version}" platform "${key}" has an invalid "beta"`);
      }
      for (const field of ["official_url", "github_url"]) {
        if (p[field] != null && !HTTPS.test(p[field] ?? "")) {
          throw new Error(`release "${release.version}" platform "${key}" has a malformed "${field}"`);
        }
      }
      if (!HTTPS.test(p.official_url ?? "") && !HTTPS.test(p.github_url ?? "")) {
        throw new Error(`release "${release.version}" platform "${key}" carries neither an official_url nor a github_url`);
      }
    }
  });
  return snap;
}

// ── Asset mapping (design D3) ────────────────────────────────────────────────

// release: the gh api release object (tag_name, html_url, published_at, assets[]).
// opts.beta: Set of platform keys flagged beta; opts.dlLive: fill official_url;
// opts.dlBase: e.g. https://dl.finddatatech.cloud.
export function mapAssetsToEntry(release, opts = {}) {
  const beta = opts.beta ?? new Set();
  const version = release.tag_name.replace(/^v/, "");
  if (!SEMVER.test(version)) throw new Error(`tag "${release.tag_name}" is not a v<semver> tag`);
  const asset = (name) => release.assets.find((a) => a.name === name);
  // NSIS names the exe with dots on this electron-builder version
  // (Platform.Setup.1.3.0.exe); older docs say spaces. Accept both.
  const exeAsset = asset(`Platform Setup ${version}.exe`) ?? asset(`Platform.Setup.${version}.exe`);
  const arm64 = asset(`Platform-${version}-arm64.dmg`);
  // Linux is OPTIONAL: releases cut before the AppImage target existed have no
  // .AppImage, and demanding one would fail a re-run of an older tag. Its
  // absence simply leaves the platform out of the snapshot entry.
  // electron-builder names the AppImage with the DEBIAN arch (x86_64), not the
  // Node arch (x64) — unlike the dmg, which uses arm64/x64. Match the real name
  // or Linux silently drops out of the snapshot (2026-11-29: it did).
  const appImage =
    asset(`Platform-${version}-x86_64.AppImage`) ?? asset(`Platform-${version}-x64.AppImage`);
  const missing = [
    [!arm64, `Platform-${version}-arm64.dmg`],
    [!exeAsset, `Platform Setup ${version}.exe (or Platform.Setup.${version}.exe)`],
  ]
    .filter(([m]) => m)
    .map(([, n]) => n);
  if (missing.length) throw new Error(`release ${release.tag_name} is missing assets: ${missing.join(", ")}`);
  const dl = (name) => (opts.dlLive ? `${opts.dlBase}/platform/${version}/${encodeURIComponent(name)}` : null);
  return {
    version,
    released_at: (release.published_at || "").slice(0, 10),
    platforms: {
      // macos: the arm64 dmg is the direct artifact; the Release page is the
      // GitHub source (x64 users pick -x64.dmg there).
      macos: { beta: beta.has("macos"), filename: arm64.name, official_url: dl(arm64.name), github_url: release.html_url },
      windows: { beta: beta.has("windows"), filename: exeAsset.name, official_url: dl(exeAsset.name), github_url: exeAsset.browser_download_url },
      ...(appImage
        ? { linux: { beta: beta.has("linux"), filename: appImage.name, official_url: dl(appImage.name), github_url: appImage.browser_download_url } }
        : {}),
    },
    // x64 dmg rides along to the dl host (not linked — page visitors get it
    // from the Release page), so official_url stays constructible later.
    _syncOnlyAssets: release.assets.filter((a) => a.name === `Platform-${version}-x64.dmg`).map((a) => a.name),
  };
}

// ── Lane publishing (harden-desktop-release-lane D1) ────────────────────────
//
// The update lane is served from the SAME public static download host
// (/dl/platform/lane/) instead of the tailnet-only RustFS: external clients
// could never reach the internal RustFS host, so every public install was silently
// un-updatable. electron-updater resolves its file URLs relative to the feed
// URL, so the installers must sit beside the yml — they are hard-linked from
// the version dir (same filesystem, no second copy of 300MB artifacts).
//
// Naming trap (harden-desktop-lane-relay): the yml url is electron-builder's
// original name, which may contain SPACES ("Platform Setup 1.3.28.exe"), while
// the GitHub asset (and therefore the version dir) uses dots. The lane file
// must be named as the YML says, or every update 404s.

export const LANE_DIR = "lane";
export const LANE_YML = /^latest(-mac|-linux)?\.yml$/;

// The lane serves formal releases only (harden-desktop-release-lane 2.2). A
// pre-release reaching the lane is how a `-test` build was pushed to every
// client for three weeks.
export function assertFormalVersion(version) {
  if (!/^\d+\.\d+\.\d+$/.test(String(version))) {
    throw new Error(`"${version}" is not a formal MAJOR.MINOR.PATCH release — pre-release versions must not reach the lane or the snapshot`);
  }
}

export function laneMetadataNames(assetNames) {
  return assetNames.filter((n) => LANE_YML.test(n));
}

export function parseYmlVersion(text) {
  const m = String(text).match(/^version:\s*(.+)$/m);
  return m ? m[1].trim() : null;
}

export function parseYmlFileUrls(text) {
  const urls = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^\s*(?:-\s*)?url:\s*(.+)$/);
    if (m) urls.push(m[1].trim());
  }
  return urls;
}

// Map a yml url back to the release asset it came from: exact name first, then
// by treating spaces and dots as the same character (the only drift between
// electron-builder's original name and the GitHub asset name). Anything else is
// a defect (a url nobody can serve), so it throws downstream instead of
// publishing a lane that 404s.
export function resolveLaneArtifact(url, assetNames) {
  if (assetNames.includes(url)) return url;
  const canon = (s) => s.replace(/[ .]/g, "_");
  return assetNames.find((n) => canon(n) === canon(url)) ?? null;
}

export function lanePublishPlan({ assetNames, ymlTexts }) {
  const links = [];
  for (const [yml, text] of Object.entries(ymlTexts)) {
    for (const url of parseYmlFileUrls(text)) {
      const asset = resolveLaneArtifact(url, assetNames);
      if (!asset) throw new Error(`${yml} references "${url}", which matches no release asset — lane would 404`);
      links.push({ yml, laneName: url, assetName: asset });
    }
  }
  return links;
}

export function buildChannelJson(entry, tag, at = new Date().toISOString()) {
  return { version: entry.version, tag, released_at: entry.released_at, published_at: at };
}

// Hard-link each lane name to its artifact in the version dir (same filesystem:
// no second copy of a 300MB installer). Names can contain spaces, so every
// argument is single-quoted for the remote shell.
export function laneLinkCommands({ dlRoot, version, links }) {
  const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const lane = `${dlRoot}/platform/${LANE_DIR}`;
  const src = `${dlRoot}/platform/${version}`;
  const pairs = new Set(links.map((l) => `${shq(`${src}/${l.assetName}`)} ${shq(`${lane}/${l.laneName}`)}`));
  return [...pairs].map((pair) => `ln -f ${pair}`);
}

// ── Lane bootstrap/repair from the dl host itself ───────────────────────────
//
// The lane must exist even when no GitHub release is reachable (the 1.3.18+
// tags were cut outside this account, and a repaired lane after disk loss has
// no release to re-pull). In that mode the artifacts already sit on the dl
// host: hash them there, generate the same latest*.yml shape the CI path
// generates (updater-core's generator is the single writer), and publish.
//
// Listing line format (produced by the remote shell):
//   <name>\t<size>\t<base64 sha512>

export function parseDlListing(text) {
  const out = [];
  for (const line of String(text).split("\n")) {
    const [file, size, sha512] = line.split("\t").map((s) => (s ?? "").trim());
    if (!file || !size || !sha512) continue;
    out.push({ file, size: Number(size), sha512 });
  }
  return out;
}

// Group artifacts into the three lane files by extension; anything else on the
// host (notes, blockmaps) is not lane metadata input.
export function laneEntriesByKind(entries) {
  const pick = (re) => entries.filter((e) => re.test(e.file));
  return {
    "latest.yml": pick(/\.exe$/i),
    "latest-mac.yml": pick(/\.dmg$/i),
    "latest-linux.yml": pick(/\.AppImage$/i),
  };
}

export function laneYmlTexts({ version, entries }) {
  const groups = laneEntriesByKind(entries);
  const out = {};
  for (const [name, files] of Object.entries(groups)) {
    if (!files.length) continue;
    out[name] = generateLatestYml({ version, files });
  }
  if (!Object.keys(out).length) {
    throw new Error("no .exe/.dmg/.AppImage in the version dir — nothing to publish to the lane");
  }
  return out;
}

// ── Merge (idempotent: same version replaces; array stays newest-first) ─────

export function mergeSnapshot(existing, entry) {
  const { _syncOnlyAssets, ...clean } = entry;
  const releases = (existing?.releases ?? []).filter((r) => r.version !== clean.version);
  releases.push(clean);
  releases.sort((a, b) => compareSemver(b.version, a.version));
  return { schema: 1, releases };
}

export function compareSemver(a, b) {
  const pa = String(a).split(/[-+]/)[0].split(".").map(Number);
  const pb = String(b).split(/[-+]/)[0].split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

// ── Runner ──────────────────────────────────────────────────────────────────

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: "utf8", ...opts });
  if (res.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed:\n${res.stderr || res.stdout}`);
  return res.stdout;
}

// ── Cache-state decision (exported for tests) ───────────────────────────────
//
// A cached release asset is only trusted when its byte size matches the
// GitHub asset exactly. A truncated file (interrupted download, full disk)
// used to be treated as cached and RSYNCED TO THE DL HOST — publishing a
// broken installer to the download center (found live 2026-10-29: a 96MB
// remnant of a 332MB dmg).
export function cacheState(file, expectSize, statFn = defaultStat) {
  let size = null;
  try {
    size = statFn(file);
  } catch {
    return "absent";
  }
  if (expectSize == null) return "unverifiable";
  return size === expectSize ? "ok" : "truncated";
}

function defaultStat(file) {
  return statSync(file).size;
}

// Lane bootstrap/repair: no GitHub release needed, the artifacts are already
// on the dl host. Hash them there, publish the same yml shape, hard-link the
// installers in under the exact names the ymls declare.
async function publishLaneFromDl({ version, dlHost, dlRoot, dlBase, dryRun }) {
  const dir = `${dlRoot}/platform/${version}`;
  const win = isWindowsDlRoot(dlRoot);
  const listing = win
    ? winVersionListing(dlHost, dir)
    : run("ssh", [
        dlHost,
        `cd ${dir} && for f in *; do [ -f "$f" ] || continue; printf '%s\\t%s\\t' "$f" "$(stat -c %s "$f")"; openssl dgst -sha512 -binary "$f" | base64 -w0; printf '\\n'; done`,
      ]);
  const entries = parseDlListing(listing);
  const texts = laneYmlTexts({ version, entries });
  const laneNames = Object.keys(texts);
  for (const [name, text] of Object.entries(texts)) console.log(`[lane] ${name}: ${text.split("\n").find((l) => l.startsWith("version:"))}`);
  const channel = buildChannelJson({ version, released_at: new Date().toISOString().slice(0, 10) }, `v${version}`);
  if (dryRun) {
    console.log(JSON.stringify({ laneNames, channel, texts }, null, 2));
    console.log("[dry-run] stopping before lane write");
    return;
  }

  const cacheDir = path.join(homedir(), ".cache", "fd-release-sync", version, "lane");
  mkdirSync(cacheDir, { recursive: true });
  for (const [name, text] of Object.entries(texts)) writeFileSync(path.join(cacheDir, name), text);
  const channelFile = path.join(cacheDir, "channel.json");
  writeFileSync(channelFile, JSON.stringify(channel, null, 2) + "\n");

  const laneDir = `${dlRoot}/platform/${LANE_DIR}`;
  const laneFiles = [...laneNames.map((n) => path.join(cacheDir, n)), channelFile];
  const laneDest = `${dlHost}:${laneDir}/`;
  if (win) {
    winUpload(dlHost, laneFiles, laneDir);
  } else {
    run("rsync", ["-c", ...laneFiles, laneDest]);
  }
  const links = laneNames.flatMap((n) =>
    parseYmlFileUrls(texts[n]).map((url) => ({ laneName: url, assetName: url })),
  );
  if (win) {
    const pairs = [];
    const seen = new Set();
    for (const l of links) {
      const key = `${l.assetName}\0${l.laneName}`;
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push({ src: `${dlRoot}/platform/${version}/${l.assetName}`, dst: `${laneDir}/${l.laneName}` });
    }
    winHardlink(dlHost, pairs);
    console.log(`[lane] ${laneFiles.length} metadata file(s) → ${laneDest}; ${pairs.length} installer link(s)`);
  } else {
    const linkCmds = laneLinkCommands({ dlRoot, version, links });
    run("ssh", [dlHost, linkCmds.join(" && ")]);
    console.log(`[lane] ${laneNames.length} metadata file(s) + channel.json → ${laneDest}; ${linkCmds.length} installer link(s)`);
  }

  for (const n of laneNames) {
    const url = `${dlBase}/platform/${LANE_DIR}/${n}`;
    const code = run("curl", ["-sS", "-o", "/dev/null", "-w", "%{http_code}", url]).trim();
    if (code !== "200") throw new Error(`lane not publicly readable: ${url} → HTTP ${code}`);
    console.log(`[lane] verified publicly readable: ${url}`);
  }
  const firstArtifact = links[0];
  if (firstArtifact) {
    const url = `${dlBase}/platform/${LANE_DIR}/${encodeURIComponent(firstArtifact.laneName)}`;
    const code = run("curl", ["-sS", "-o", "/dev/null", "-w", "%{http_code}", url]).trim();
    if (code !== "200") throw new Error(`lane installer not reachable: ${url} → HTTP ${code}`);
    console.log(`[lane] verified installer reachable: ${url}`);
  }
}

async function main() {
  const tag = process.argv[2];
  if (!tag || !/^v\d/.test(tag)) {
    console.error("usage: release-sync.mjs v<semver> [--beta=windows[,macos]] [--dl-live] [--dry-run] [--prune] [--skip-rsync] [--lane-from-dl]");
    process.exit(2);
  }
  assertFormalVersion(tag.replace(/^v/, ""));
  const flags = new Set(process.argv.slice(3).filter((a) => a.startsWith("--")).map((a) => a.replace(/=.*/, "")));
  const betaFlag = process.argv.find((a) => a.startsWith("--beta="));
  const beta = new Set(betaFlag ? betaFlag.slice(7).split(",").filter(Boolean) : []);
  const repo = process.env.GH_REPO || "FindDataTechnology/platform";
  const webDir = process.env.FD_WEB_DIR || path.join(homedir(), "finddata", "fd-official-web");
  const dlHost = process.env.DL_HOST;
  const dlRoot = process.env.DL_ROOT || "D:/fd-installers/dl";
  // The dl subdomain has no DNS (dl-host-findings: NAT fleet can't own it);
  // production serves /dl/* from the public platform host.
  const dlBase = process.env.DL_BASE || "https://platform.finddatatech.cloud/dl";

  // Lane bootstrap/repair mode: artifacts already on the dl host, no release.
  if (flags.has("--lane-from-dl")) {
    await publishLaneFromDl({ version: tag.replace(/^v/, ""), dlHost, dlRoot, dlBase, dryRun: flags.has("--dry-run") });
    return;
  }

  // 1. Release + assets via gh api (assets ride on the release object).
  const release = JSON.parse(run("gh", ["api", `repos/${repo}/releases/tags/${tag}`]));
  console.log(`[1/4] ${tag}: ${release.assets.length} assets, published ${release.published_at}`);

  // 2. Map + validate BEFORE any write (a snapshot that would fail the site's
  // build validation never reaches the repo).
  const entry = mapAssetsToEntry(release, { beta, dlLive: flags.has("--dl-live"), dlBase });
  const snapshotPath = path.join(webDir, "src", "data", "desktop-releases.json");
  const existing = JSON.parse(readFileSync(snapshotPath, "utf8"));
  const next = validateSnapshot(mergeSnapshot(existing, entry));
  console.log(`[2/4] snapshot entry v${entry.version} valid (beta: ${[...beta].join(",") || "none"}; official links: ${flags.has("--dl-live") ? "dl" : "github-only transition"})`);
  if (flags.has("--dry-run")) {
    console.log(JSON.stringify(next, null, 2));
    console.log("[dry-run] stopping before write/push/rsync");
    return;
  }

  // 3. Write + commit + push both remotes (the site rolls on the image line).
  writeFileSync(snapshotPath, JSON.stringify(next, null, 2) + "\n");
  const msg = `chore(data): desktop-releases v${entry.version} (release-sync)`;
  run("git", ["-C", webDir, "add", "src/data/desktop-releases.json"]);
  // A second run of the same release has nothing to commit — that is the
  // re-runnable behaviour, not a failure (2026-11-29: it aborted the publish
  // after the snapshot was already written).
  const dirty = spawnSync("git", ["-C", webDir, "diff", "--cached", "--quiet"]).status !== 0;
  if (dirty) run("git", ["-C", webDir, "commit", "-m", msg]);
  // Remote names differ per checkout: the site repo's GitHub remote is
  // `origin` (there is no `gitee` remote at all), so hardcoding `github` made
  // this step die AFTER the snapshot was written but BEFORE the installers
  // were published. Push to whichever remotes actually exist.
  for (const remote of ["origin", "github", "gitee"]) {
    const has = spawnSync("git", ["-C", webDir, "remote"], { encoding: "utf8" });
    if (!String(has.stdout || "").split("\n").map((r) => r.trim()).includes(remote)) continue;
    run("git", ["-C", webDir, "push", remote, "HEAD:main"]);
    console.log(`      pushed snapshot to ${remote}`);
  }
  console.log(`[3/4] ${msg} pushed (github + gitee) — site roll triggered`);

  // 4. Cache assets locally, rsync to the dl host.
  if (flags.has("--skip-rsync")) {
    console.log("[4/4] skipped (--skip-rsync)");
    return;
  }
  if (!dlHost) throw new Error("DL_HOST is not set — set it or pass --skip-rsync");
  const cacheDir = path.join(homedir(), ".cache", "fd-release-sync", entry.version);
  mkdirSync(cacheDir, { recursive: true });
  const assetNames = release.assets.map((a) => a.name);
  const assetSizes = new Map(release.assets.map((a) => [a.name, a.size]));

  const ensureCached = (name) => {
    const file = path.join(cacheDir, name);
    const expectSize = assetSizes.get(name) ?? null;
    const state = cacheState(file, expectSize);
    if (state === "truncated") {
      // A partial download is WORSE than none: rsyncing it would publish a
      // broken installer. Delete and fetch again.
      console.log(`      cached ${name} is truncated (${statSync(file).size} != ${expectSize}) — re-downloading`);
      rmSync(file, { force: true });
    }
    if (!existsSync(file)) {
      console.log(`      downloading ${name} …`);
      execFileSync("gh", ["release", "download", tag, "--repo", repo, "--pattern", name, "--dir", cacheDir], { stdio: "inherit" });
    } else {
      console.log(`      cached ${name}`);
    }
    if (cacheState(file, expectSize) === "truncated") {
      const actual = statSync(file).size;
      throw new Error(
        `${name} failed its size check (${actual} != ${expectSize}) — refusing to publish a truncated artifact`,
      );
    }
  };

  // Phase A: the lane metadata (small) decides which artifacts the lane must
  // expose, so fetch those first and resolve their urls.
  const laneNames = laneMetadataNames(assetNames);
  if (!laneNames.length) {
    throw new Error("release carries no latest*.yml — refusing to publish a lane with no update metadata");
  }
  for (const name of laneNames) ensureCached(name);
  const ymlTexts = Object.fromEntries(laneNames.map((n) => [n, readFileSync(path.join(cacheDir, n), "utf8")]));
  for (const [yml, text] of Object.entries(ymlTexts)) {
    const v = parseYmlVersion(text);
    if (v !== entry.version) throw new Error(`${yml} says version ${v}, tag says ${entry.version} — lane metadata is stale`);
  }
  const links = lanePublishPlan({ assetNames, ymlTexts });
  // Differential updates need <artifact>.blockmap beside the artifact; the yml
  // never names them (electron-updater derives the path), so they are linked
  // explicitly from the same release assets.
  for (const l of links) {
    const bm = `${l.assetName}.blockmap`;
    if (assetNames.includes(bm)) links.push({ yml: l.yml, laneName: bm, assetName: bm });
  }

  // Phase B: every artifact the snapshot links and every artifact the lane
  // serves.
  const wanted = [
    ...new Set([
      entry.platforms.macos.filename,
      entry.platforms.windows.filename,
      ...entry._syncOnlyAssets,
      ...links.map((l) => l.assetName),
    ]),
  ];
  for (const name of wanted) ensureCached(name);

  const win = isWindowsDlRoot(dlRoot);
  const versionDir = `${dlRoot}/platform/${entry.version}`;
  const dest = `${dlHost}:${versionDir}/`;
  const wantedFiles = wanted.map((n) => path.join(cacheDir, n));
  if (win) {
    winUpload(dlHost, wantedFiles, versionDir);
    console.log(`[4/4] uploaded ${wanted.length} artifacts → ${dest}`);
  } else {
    run("rsync", ["-c", "--progress", ...wantedFiles, dest]);
    console.log(`[4/4] rsynced ${wanted.length} artifacts → ${dest}`);
  }

  // Lane: metadata + channel.json land in /platform/lane/, installers are
  // hard-linked in under the name the yml declares (spaces and all).
  const channelFile = path.join(cacheDir, "channel.json");
  writeFileSync(channelFile, JSON.stringify(buildChannelJson(entry, tag), null, 2) + "\n");
  const laneDir = `${dlRoot}/platform/${LANE_DIR}`;
  const laneFiles = [...laneNames.map((n) => path.join(cacheDir, n)), channelFile];
  const laneDest = `${dlHost}:${laneDir}/`;
  if (win) {
    winUpload(dlHost, laneFiles, laneDir);
    const pairs = [];
    const seen = new Set();
    for (const l of links) {
      const key = `${l.assetName}\0${l.laneName}`;
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push({ src: `${versionDir}/${l.assetName}`, dst: `${laneDir}/${l.laneName}` });
    }
    winHardlink(dlHost, pairs);
    console.log(`[lane] ${laneFiles.length} metadata file(s) → ${laneDest}; ${pairs.length} installer link(s)`);
  } else {
    run("rsync", ["-c", ...laneFiles, laneDest]);
    const linkCmds = laneLinkCommands({ dlRoot, version: entry.version, links });
    run("ssh", [dlHost, linkCmds.join(" && ")]);
    console.log(`[lane] ${laneNames.length} metadata file(s) + channel.json → ${laneDest}; ${linkCmds.length} installer link(s)`);
  }

  // The lane is the whole point of this change: read it back the way a client
  // does, from the public host.
  const laneUrl = `${dlBase}/platform/${LANE_DIR}/latest.yml`;
  const code = run("curl", ["-sS", "-o", "/dev/null", "-w", "%{http_code}", laneUrl]).trim();
  if (code !== "200") throw new Error(`lane not publicly readable: ${laneUrl} → HTTP ${code}`);
  console.log(`[lane] verified publicly readable: ${laneUrl}`);

  if (flags.has("--prune")) {
    const platformDir = `${dlRoot}/platform`;
    const dirs = win
      ? winListDir(dlHost, platformDir, { dirsOnly: true })
      : run("ssh", [dlHost, `ls -1 ${platformDir}/`]).trim().split("\n").filter(Boolean);
    const victims = dirs
      .filter((d) => /^\d+\.\d+\.\d+/.test(d)) // never touch lane/ or anything else non-versioned
      .sort((a, b) => compareSemver(b, a))
      .slice(2); // keep the newest 2 versions (spec: retention floor)
    if (victims.length) {
      if (win) winRemoveDirs(dlHost, victims.map((v) => `${platformDir}/${v}`));
      else run("ssh", [dlHost, `rm -rf ${victims.map((v) => `${platformDir}/${v}`).join(" ")}`]);
      console.log(`      pruned old versions: ${victims.join(", ")}`);
    }
  }
}

const isDirectRun = isEntrypoint(import.meta.url);
if (isDirectRun) {
  main().catch((err) => {
    console.error(`release-sync failed: ${err.message}`);
    process.exit(1);
  });
}
