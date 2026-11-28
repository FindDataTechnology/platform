#!/usr/bin/env node
// ── Release gate (harden-desktop-release-lane D2) ───────────────────────────
//
// Runs in the tag release job BEFORE anything is published (lane push, GitHub
// Release, snapshot). Two rules, both learned from the 1.3.29-test incident —
// a pre-release build sat on the lane for three weeks while the site said
// 1.3.27, and every client in reach was offered it:
//
//   1. the tag version must be a formal release (no `-test`/`-beta` suffix)
//   2. it must be strictly greater than what the lane already serves
//
// An unreachable lane is a warning, not a failure: a lane outage must not be
// able to block a first release (and the reconciliation probe reports drift
// separately).

import { compareVersions, parseLatestYml } from "../electron/updater-core.js";

export const PRERELEASE = /[-+]/;

export function gateVerdict({ version, laneVersion }) {
  if (!/^\d+\.\d+\.\d+$/.test(String(version))) {
    return { ok: false, code: "not-formal", reason: `"${version}" is not a formal MAJOR.MINOR.PATCH release${PRERELEASE.test(String(version)) ? " (pre-release markers are banned from the lane)" : ""}` };
  }
  if (!laneVersion) return { ok: true, code: "no-lane", reason: "lane has no readable version — proceeding (reconciliation probe reports drift)" };
  const cmp = compareVersions(version, laneVersion);
  if (cmp <= 0) {
    return { ok: false, code: "not-newer", reason: `${version} is not newer than the lane's ${laneVersion}` };
  }
  return { ok: true, code: "ok", reason: `${version} > lane ${laneVersion}` };
}

async function laneVersionFrom(url, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return { version: null, why: `HTTP ${res.status}` };
    const meta = parseLatestYml(await res.text());
    return meta?.version ? { version: meta.version } : { version: null, why: "no version in latest.yml" };
  } catch (err) {
    return { version: null, why: String(err?.message || err) };
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (name, fallback) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : fallback;
  };
  const version = arg("--version", process.env.GITHUB_REF_NAME?.replace(/^v/, ""));
  const laneUrl = arg("--lane-url", process.env.DESKTOP_LANE_URL || "https://platform.finddatatech.cloud/dl/platform/lane/latest.yml");
  if (!version) {
    console.error("usage: check-release-gate.mjs --version <x.y.z> [--lane-url <latest.yml>]");
    process.exit(2);
  }
  const lane = await laneVersionFrom(laneUrl);
  const verdict = gateVerdict({ version, laneVersion: lane.version });
  const log = verdict.ok ? console.log : console.error;
  log(`[release-gate] ${verdict.code}: ${verdict.reason}`);
  if (!lane.version) log(`[release-gate] WARNING: lane unreadable (${lane.why}) — ${laneUrl}`);
  process.exit(verdict.ok ? 0 : 1);
}

const isDirectRun = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1].startsWith("/") ? process.argv[1] : `${process.cwd()}/${process.argv[1]}`}`).href;
if (isDirectRun) {
  main().catch((err) => {
    console.error(`[release-gate] failed: ${err?.message || err}`);
    process.exit(1);
  });
}
