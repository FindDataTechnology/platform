#!/usr/bin/env node
// Embed the steward duty console source HTML into packs/facet-steward-team/manifest.json.
// A pack's dashboard assets must ride manifest.dashboards[].files (the market
// manifest is the only install channel); this script keeps the readable source
// file and the embedded copy byte-identical.
//
//   node scripts/sync-steward-dashboard.mjs          # update manifest
//   node scripts/sync-steward-dashboard.mjs --check  # exit 1 on drift

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const STEWARD_DASHBOARD_ID = "steward-duty-console";
export const STEWARD_DASHBOARD_ENTRY = "web/index.html";
export const STEWARD_DASHBOARD_SOURCE = "packs/facet-steward-team/dashboard/web/index.html";
export const STEWARD_PACK_MANIFEST = "packs/facet-steward-team/manifest.json";

const manifestPath = path.join(ROOT, STEWARD_PACK_MANIFEST);
const sourcePath = path.join(ROOT, STEWARD_DASHBOARD_SOURCE);
const html = fs.readFileSync(sourcePath, "utf8");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const existing = Array.isArray(manifest.dashboards) ? manifest.dashboards : [];
const other = existing.filter((d) => d?.id !== STEWARD_DASHBOARD_ID);
const entry = {
  id: STEWARD_DASHBOARD_ID,
  entry: STEWARD_DASHBOARD_ENTRY,
  assetsDir: "web/",
  title: "主理人值守台",
  height: 760,
  files: { [STEWARD_DASHBOARD_ENTRY]: html },
};
const current = existing.find((d) => d?.id === STEWARD_DASHBOARD_ID) ?? null;
const upToDate = JSON.stringify(current) === JSON.stringify(entry);

if (process.argv.includes("--check")) {
  if (!upToDate) {
    console.error("[sync-steward-dashboard] manifest dashboard is out of sync with source; run: node scripts/sync-steward-dashboard.mjs");
    process.exit(1);
  }
  console.log("[sync-steward-dashboard] OK — manifest embeds the current dashboard source");
  process.exit(0);
}

if (upToDate) {
  console.log("[sync-steward-dashboard] up to date");
  process.exit(0);
}
manifest.dashboards = [entry, ...other];
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`[sync-steward-dashboard] updated ${STEWARD_PACK_MANIFEST} (${Buffer.byteLength(html, "utf8")} bytes)`);