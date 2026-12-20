// CLI: archive one cell's cold data to RustFS, verify it landed, optionally prune.
// Same shape as scripts/knowledge-backup.mjs: one run = archive + verify; prune
// only on a verified archive and only with CELL_COLD_RETENTION_DAYS > 0.
//
//   node opt/platform/cell-cold-data-cli.mjs --cell <cellId> [--cells-root /data/cells]
//        [--days 14] [--prune] [--force] [--json]
//
// Exit codes: 0 archived+verified (or nothing cold to do), 1 offsite failed /
// verification failed, 2 unconfigured target (explicit local-only no-op).

import fs from "node:fs";
import path from "node:path";
import { isEntrypoint } from "../../scripts/lib/entrypoint.mjs";
import {
  archiveCellColdData,
  classifyDiskPressure,
  coldTarget,
  pruneLocal,
  retentionDays,
  shouldArchiveOnPressure,
  targetConfigured,
} from "./cell-cold-data.js";

function parseArgs(argv) {
  const out = { cellsRoot: process.env.CELL_DATA_ROOT || "/data/cells", days: retentionDays(), prune: false, force: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--cell") out.cellId = argv[++i];
    else if (a === "--cells-root") out.cellsRoot = path.resolve(argv[++i]);
    else if (a === "--days") out.days = Number(argv[++i]);
    else if (a === "--prune") out.prune = true;
    else if (a === "--force") out.force = true;
    else if (a === "--json") out.json = true;
  }
  return out;
}

/** Every cell dir under the root (hex-id dirs only; db files and layout.json are not cells). */
export function cellIdsUnder(cellsRoot) {
  let entries;
  try {
    entries = fs.readdirSync(cellsRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && /^[0-9a-f]{16}$/.test(e.name))
    .map((e) => e.name)
    .sort();
}

const CELL_ID = /^[0-9a-f]{16}$/;

export async function runOnce({ cellsRoot, cellId = null, days = retentionDays(), prune = false, force = false, nowMs = Date.now() } = {}) {
  // `--cell ../../facet` used to path.join() straight out of cellsRoot — with
  // the symlinked-area bug that was a second out-of-tree deletion path.
  if (cellId !== null && !CELL_ID.test(String(cellId))) return { ok: false, reason: "invalid_cell_id", cells: [] };
  // `--days abc` used to become NaN → cutoff -Infinity → a silent "all local".
  if (!Number.isFinite(days) || days < 0) return { ok: false, reason: "invalid_days", cells: [] };
  const target = coldTarget();
  if (!targetConfigured(target)) return { ok: false, reason: "offsite_unconfigured", cells: [] };
  const pressure = classifyDiskPressure({ rootPath: cellsRoot });
  if (!shouldArchiveOnPressure(pressure, { force })) {
    return { ok: true, reason: "no_pressure", pressure, cells: [] };
  }
  const cells = cellId ? [cellId] : cellIdsUnder(cellsRoot);
  const results = [];
  for (const id of cells) {
    const archive = await archiveCellColdData({
      cellId: id,
      cellRoot: path.join(cellsRoot, id),
      target,
      nowMs,
      days,
    });
    const pruned = prune && archive.ok && archive.verified ? pruneLocal({ archiveResult: archive, days }) : null;
    results.push({ cellId: id, archive: sanitize(archive), prune: pruned });
  }
  const failed = results.filter((r) => !r.archive.ok && r.archive.reason !== "no_cold_files" && r.archive.reason !== "offsite_unconfigured");
  return { ok: failed.length === 0, pressure, cells: results };
}

function sanitize(archive) {
  // Strip the per-file selection (absolute paths, thousands of entries) and
  // the cell root from CLI output.
  const { selection: _s, cellRoot: _r, ...rest } = archive ?? {};
  return rest;
}

if (isEntrypoint(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const out = await runOnce(args).catch((err) => ({ ok: false, reason: "error", error: String(err?.message ?? err) }));
  if (args.json) console.log(JSON.stringify(out, null, 2));
  else {
    console.log(`[cell-cold-data] ok=${out.ok} reason=${out.reason ?? "-"} cells=${out.cells?.length ?? 0}`);
    for (const c of out.cells ?? []) {
      const a = c.archive;
      console.log(`  ${c.cellId}: ${a.ok ? `archived ${a.files} file(s) → ${a.key}` : `skip/fail: ${a.reason}`}${c.prune ? ` | pruned ${c.prune.deleted} (${c.prune.reason ?? "ok"})` : ""}`);
    }
  }
  process.exit(out.reason === "offsite_unconfigured" ? 2 : out.ok ? 0 : 1);
}
