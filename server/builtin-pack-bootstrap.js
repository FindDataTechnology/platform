// Boot-time refresh of the bundle's built-in entry packs.
//
// Why this exists (openspec refresh-builtin-pack-manifests-on-boot): the
// bootstrap loop installed `knowledge` / `memory` / `zhiyu` **once** and then
// skipped any pack already in `installed_packs`, so a new image whose
// `packs/<id>/manifest.json` declared a new surface never reached the nav — the
// installed row kept the manifest of whichever image first booted. The nav reads
// straight from `installed_packs` (packages/core/src/lib/surfaces.ts), so a stale
// row is a permanently missing entry, repairable only by a factory reset.
//
// What replaces it: install when absent, otherwise compare the disk manifest with
// the stored one (stable, key-sorted serialisation — plain JSON.stringify would
// report a change on key reorder and rewrite the row on every boot) and upsert
// only on a real difference.
//
// Two invariants the old loop got right and this one keeps:
//   * an uninstall tombstone (`bootstrap.removed.<packId>`) wins over everything,
//     including a pending refresh — an uninstall must not be undone by a reboot.
//     It is checked FIRST here; the old loop checked it after the installed-row
//     skip, which was equivalent only because a removed pack has no installed row.
//   * the row's provenance (`source`) and install `report` belong to the row, not
//     to the bundle: a refresh carries `existing.source` / `existing.report`
//     forward instead of stamping a fresh value over them. A first install is
//     stamped `builtin` (separate-builtin-from-offline-import-provenance), so a
//     platform pack is distinguishable from an offline `bundle` import.
// Scope is deliberately fixed: the three bundle ids only, never market/offline
// packs, and never a row another path installed (`source` outside bundle|builtin
// means "not ours to rewrite").
import { readFileSync } from "node:fs";
import path from "node:path";
import { warnIfZero } from "../lib/zero-output-warn.js";
import {
  DASHBOARD_STORE_SUBDIR,
  dashboardDisclosure,
  dashboardRootFor,
  materializePackDashboards,
  planPackDashboards,
  removeDashboardAssets,
} from "../lib/pack-dashboard-spec.js";
import { storeDir } from "../paths.js";

export const BUILTIN_PACK_IDS = ["knowledge", "memory", "zhiyu", "ciyuan"];

// Provenance values that mean "this row came from the image": `builtin` (image
// bootstrap) and legacy `bundle` parents. Anything else is another path's row.
const BUNDLE_SOURCES = new Set(["bundle", "builtin"]);

/** Key-sorted JSON, recursively: same content in any key order serialises the same. */
export function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}

/**
 * Install-or-refresh the built-in packs from the image.
 *
 * @param {object} opts
 * @param {object} opts.db            db module (getPreference/getInstalledPack/upsertInstalledPack)
 * @param {string} opts.appDir        directory holding `packs/<packId>/manifest.json`
 * @param {string[]} [opts.packIds]   defaults to BUILTIN_PACK_IDS
 * @param {Function} [opts.log]       warn sink (default console.warn)
 * @returns {{installed: string[], refreshed: string[], skipped: [string, string][]}}
 */
function hasDashboardDeclaration(manifest) {
  return Boolean(
    (manifest?.dashboard && typeof manifest.dashboard === "object") ||
    (Array.isArray(manifest?.dashboards) && manifest.dashboards.length > 0),
  );
}

/**
 * Land a builtin pack's dashboard assets from its manifest and return the
 * report slice recorded on the installed row (matching installPack's shape).
 * Boot refresh writes installed_packs directly, so without this step a new
 * image manifest with dashboards[] would list a board in /api/dashboards that
 * 404s when the workbench embeds it.
 */
function syncPackDashboardAssets({ packId, manifest, previousManifest = null, baseDir = null }) {
  const plan = planPackDashboards(manifest);
  if (!plan.ok) {
    const detail = (plan.errors ?? []).map((e) => (typeof e === "string" ? e : JSON.stringify(e))).join("; ");
    throw new Error(`invalid dashboard declaration: ${detail || "unknown error"}`);
  }
  if (plan.dashboards.length === 0) {
    if (hasDashboardDeclaration(previousManifest)) {
      removeDashboardAssets(dashboardRootFor(baseDir ?? storeDir(DASHBOARD_STORE_SUBDIR), packId));
    }
    return {};
  }
  const resolvedBaseDir = baseDir ?? storeDir(DASHBOARD_STORE_SUBDIR);
  const landed = materializePackDashboards({ baseDir: resolvedBaseDir, packId, plans: plan.dashboards });
  const report = {};
  const legacy = plan.dashboards.find((p) => p.legacy);
  if (legacy) {
    const l = landed.find((x) => x.id === legacy.id)?.result;
    if (l) report.dashboard = { ...dashboardDisclosure(legacy), hash: l.hash, removed: l.removed };
  }
  if (Array.isArray(manifest.dashboards) && manifest.dashboards.length > 0) {
    report.dashboards = plan.dashboards.map((p) => {
      const l = landed.find((x) => x.id === p.id)?.result;
      return {
        ...dashboardDisclosure(p),
        id: p.id,
        ...(p.legacy ? { legacy: true } : {}),
        ...(l ? { hash: l.hash, removed: l.removed } : {}),
      };
    });
  }
  return report;
}

export function refreshBuiltinPacks({ db, appDir, packIds = BUILTIN_PACK_IDS, log = console.warn, dashboardBaseDir = null }) {
  const out = { installed: [], refreshed: [], skipped: [] };
  for (const packId of packIds) {
    const skip = (reason) => out.skipped.push([packId, reason]);
    try {
      // Tombstone first: an explicit uninstall outlives image upgrades.
      if (db.getPreference(`bootstrap.removed.${packId}`)) {
        skip("tombstone");
        continue;
      }
      const existing = db.getInstalledPack(packId);
      const manifest = JSON.parse(readFileSync(path.join(appDir, "packs", packId, "manifest.json"), "utf8"));
      if (!existing) {
        const dashboardReport = syncPackDashboardAssets({ packId, manifest, baseDir: dashboardBaseDir });
        db.upsertInstalledPack({
          packId,
          name: manifest.name,
          version: 1,
          manifest,
          report: dashboardReport,
          source: "builtin",
        });
        out.installed.push(packId);
        continue;
      }
      // Not installed by the image (market / offline import): its manifest is not ours to rewrite.
      const source = existing.source;
      if (!BUNDLE_SOURCES.has(source)) {
        skip(`foreign-source:${source ?? "unknown"}`);
        continue;
      }
      if (stableStringify(existing.manifest ?? {}) === stableStringify(manifest)) {
        skip("unchanged");
        continue;
      }
      const dashboardReport = syncPackDashboardAssets({
        packId,
        manifest,
        previousManifest: existing.manifest,
        baseDir: dashboardBaseDir,
      });
      db.upsertInstalledPack({
        packId,
        name: manifest.name,
        version: existing.version ?? 1,
        manifest,
        report: { ...(existing.report ?? {}), ...dashboardReport },
        source,
      });
      out.refreshed.push(packId);
    } catch (err) {
      log(`[packs] bootstrap '${packId}' skipped: ${err?.message || err}`);
      skip("error");
    }
  }
  // Aggregate boundary: any error (e.g. unreadable manifest) must surface even
  // when another pack was legitimately skipped (unchanged / tombstone / foreign
  // source). Only an all-legitimate skip set is a legitimate zero-output.
  warnIfZero({
    inCount: packIds.length,
    outCount: out.installed.length + out.refreshed.length,
    label: "builtin-pack bootstrap applied",
    expectedEmpty: out.skipped.every(([, reason]) => reason !== "error"),
    log,
  });
  return out;
}
