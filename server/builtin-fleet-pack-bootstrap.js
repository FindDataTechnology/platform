// Boot-time install of the bundle's OWN starter team packs.
//
// Why this is not server/builtin-pack-bootstrap.js: that seam is display-only
// (`knowledge` / `memory` / `zhiyu` declare nav surfaces and upsert one
// `installed_packs` row). A TEAM pack is different — its posts are real
// personas (`manifest.agents`) that must exist in the catalog before
// `POST /api/fleets/from-template` can resolve `pack-preset` targets
// (server/fleet-provisioner.js:39 resolves a preset against the live catalog).
// Landing the row alone therefore produced the worst possible中间态: the pack
// looked installed, the team page opened, and every post came up vacant
// ("degraded") because nothing had been materialized.
//
// So this seam goes through the SAME pipeline a market install uses
// (`installPack` in pack-store.js): agents/skills/rows land exactly as if the
// owner had clicked 安装. Nothing new is invented here; the only addition is
// *when* it runs (boot) and *who* it is attributed to (source "builtin").
//
// Invariants kept from the sibling seam:
//   * an uninstall tombstone (`bootstrap.removed.<packId>`) wins — checked
//     FIRST, so a deliberate uninstall is never undone by the next boot;
//   * a row another path installed (`source` outside bundle|builtin) is not
//     ours to rewrite;
//   * an unchanged manifest is a no-op (key-sorted compare), so boot does not
//     re-materialize the team on every restart;
//   * any failure is logged and skipped — a broken pack must not take down
//     the listen-first server.
import { readFileSync } from "node:fs";
import path from "node:path";
import { stableStringify } from "./builtin-pack-bootstrap.js";
import { warnIfZero } from "../lib/zero-output-warn.js";

/** Team packs that ship inside the image and must be installable out of the box. */
export const BUILTIN_FLEET_PACK_IDS = ["facet-steward-team"];

const BUNDLE_SOURCES = new Set(["bundle", "builtin"]);

/**
 * Install-or-refresh the built-in team packs through the real install chain.
 *
 * @param {object} opts
 * @param {object} opts.db            db module (getPreference/getInstalledPack)
 * @param {string} opts.appDir        directory holding `packs/<packId>/manifest.json`
 * @param {Function} opts.installPack pack-store installPack (injected: keeps this module testable)
 * @param {string[]} [opts.packIds]   defaults to BUILTIN_FLEET_PACK_IDS
 * @param {object} [opts.user]        install attribution (defaults to the machine owner)
 * @param {Function} [opts.log]       warn sink (default console.warn)
 * @returns {Promise<{installed: string[], refreshed: string[], skipped: [string, string][]}>}
 */
export async function ensureBuiltinFleetPacks({
  db,
  appDir,
  installPack,
  packIds = BUILTIN_FLEET_PACK_IDS,
  user = { email: "owner@local", groups: [] },
  log = console.warn,
}) {
  if (typeof installPack !== "function") {
    throw new Error("ensureBuiltinFleetPacks requires installPack (the pack-store install chain)");
  }
  const out = { installed: [], refreshed: [], skipped: [] };
  for (const packId of packIds) {
    const skip = (reason) => out.skipped.push([packId, reason]);
    try {
      // Tombstone first: an explicit uninstall outlives image upgrades.
      if (db.getPreference(`bootstrap.removed.${packId}`)) {
        skip("tombstone");
        continue;
      }
      const manifest = JSON.parse(readFileSync(path.join(appDir, "packs", packId, "manifest.json"), "utf8"));
      const existing = db.getInstalledPack(packId);
      if (existing) {
        const source = existing.source;
        if (!BUNDLE_SOURCES.has(source)) {
          skip(`foreign-source:${source ?? "unknown"}`);
          continue;
        }
        if (stableStringify(existing.manifest ?? {}) === stableStringify(manifest)) {
          skip("unchanged");
          continue;
        }
      }
      await installPack({
        packId,
        version: Number.isInteger(existing?.version) ? existing.version : 1,
        manifest,
        user,
        source: "builtin",
      });
      (existing ? out.refreshed : out.installed).push(packId);
    } catch (err) {
      log(`[packs] builtin team pack '${packId}' skipped: ${err?.message || err}`);
      skip("error");
    }
  }
  if (out.installed.length + out.refreshed.length > 0) {
    log(`[packs] builtin team packs installed=${out.installed.join(",") || "-"} refreshed=${out.refreshed.join(",") || "-"}`);
  }
  // Only an all-legitimate skip set is a legitimate zero-output.
  warnIfZero({
    inCount: packIds.length,
    outCount: out.installed.length + out.refreshed.length,
    label: "builtin team pack bootstrap applied",
    expectedEmpty: out.skipped.every(([, reason]) => reason !== "error"),
    log,
  });
  return out;
}
