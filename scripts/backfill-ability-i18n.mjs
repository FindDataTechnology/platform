#!/usr/bin/env node
// Backfill the display-only `abilities.i18n` projection column from the static
// ability catalog for records published before ability i18n existed.
//
// It does NOT rewrite immutable `ability_versions.manifest` rows or digests:
// the summary table is the read model projected by GET /api/abilities and
// GET /api/abilities/:id, so filling it makes `?locale=` return translations
// without weakening the append-only version history.
//
// Usage:
//   FACET_PG_URI=postgres://... node scripts/backfill-ability-i18n.mjs [--dry-run]
// Env:
//   FACET_PG_URI          PostgreSQL connection string for the facet database
//   ABILITY_CATALOG_FILE  static catalog JSON (default: facet/web/public/domains.json)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const { Client } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const dryRun = process.argv.includes("--dry-run");

const dbUrl = process.env.FACET_PG_URI || process.env.DATABASE_URL || "";
if (!dbUrl) {
  console.error("FACET_PG_URI (or DATABASE_URL) is required");
  process.exit(2);
}

const catalogFile = process.env.ABILITY_CATALOG_FILE
  || path.join(repoRoot, "facet", "web", "public", "domains.json");
if (!fs.existsSync(catalogFile)) {
  console.error(`static catalog not found: ${catalogFile}`);
  process.exit(2);
}

function readCatalog(file) {
  const doc = JSON.parse(fs.readFileSync(file, "utf8"));
  const list = Array.isArray(doc.abilityCatalog)
    ? doc.abilityCatalog
    : Array.isArray(doc.abilities)
      ? doc.abilities
      : [];
  const byId = new Map();
  for (const item of list) {
    const id = String(item?.id ?? "").trim();
    if (id && item?.i18n && typeof item.i18n === "object" && !Array.isArray(item.i18n)) {
      byId.set(id, item.i18n);
    }
  }
  return byId;
}

// Convert static catalog {label,description} overlays into manifest-style
// {name,description} fields accepted by ability-i18n's projection helpers.
function toManifestOverlay(catalogI18n) {
  const out = {};
  for (const [locale, block] of Object.entries(catalogI18n || {})) {
    if (!block || typeof block !== "object" || Array.isArray(block)) continue;
    const name = block.name ?? block.label;
    const description = block.description;
    const normalized = {};
    if (typeof name === "string" && name.trim()) normalized.name = name.trim();
    if (typeof description === "string" && description.trim()) normalized.description = description.trim();
    if (Object.keys(normalized).length > 0) out[locale] = normalized;
  }
  return out;
}

function parseExisting(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

const catalogById = readCatalog(catalogFile);
const client = new Client({ connectionString: dbUrl });
await client.connect();
try {
  const { rows } = await client.query("SELECT id, i18n FROM abilities ORDER BY id");
  const summary = {
    db: catalogFile ? path.basename(catalogFile) : null,
    catalogAbilities: catalogById.size,
    totalRows: rows.length,
    alreadyLocalized: 0,
    updated: 0,
    unmatched: [],
    dryRun,
  };
  const updates = [];
  for (const row of rows) {
    const existing = parseExisting(row.i18n);
    const existingLocales = existing ? Object.keys(existing).length : 0;
    const catalogI18n = catalogById.get(row.id);
    if (!catalogI18n) {
      if (existingLocales === 0) summary.unmatched.push(row.id);
      continue;
    }
    const overlay = toManifestOverlay(catalogI18n);
    const merged = existing && typeof existing === "object" ? { ...existing } : {};
    let added = 0;
    for (const [locale, block] of Object.entries(overlay)) {
      if (!merged[locale] || typeof merged[locale] !== "object" || Object.keys(merged[locale]).length === 0) {
        merged[locale] = block;
        added += 1;
      }
    }
    if (added === 0) {
      summary.alreadyLocalized += 1;
      continue;
    }
    updates.push({ id: row.id, i18n: merged });
  }

  if (!dryRun && updates.length > 0) {
    await client.query("BEGIN");
    try {
      for (const item of updates) {
        await client.query(
          "UPDATE abilities SET i18n = $1 WHERE id = $2",
          [JSON.stringify(item.i18n), item.id],
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    }
  }
  summary.previouslyLocalized = summary.alreadyLocalized;
  summary.updated = updates.length;
  summary.remainingMissing = Math.max(
    0,
    summary.totalRows - summary.alreadyLocalized - updates.length - summary.unmatched.length,
  );
  console.log(JSON.stringify(summary));
} finally {
  await client.end();
}