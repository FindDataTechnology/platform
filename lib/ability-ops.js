// ── Ability op providers + read envelope（us-dashboard-read-honest）──────────
//
// Every read face answers with ONE envelope:
//   { schema:"read-envelope/1", ok:true, data, sources[], sampledAt, reason? }
// `reason` with empty `data` means "honest empty" (not an error); `ok:false`
// means the upstream failed and the client must render an error state, never 0.
//
// Providers are keyed `<ability>/<op>` and return `{ data, sources, sampledAt?, reason? }`
// or `{ empty:true, reason, sources }`. A missing provider is reported as
// `OP_NOT_IMPLEMENTED` (404, ok:false) — a board bound to an unwired op shows an
// error state instead of pretending there is no data.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const READ_ENVELOPE_SCHEMA = "read-envelope/1";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOMAINS_FILE = path.join(ROOT, "facet", "web", "public", "domains.json");
const PACKS_DIR = path.join(ROOT, "packs");

export function readEnvelope({ data, sources = [], sampledAt, reason } = {}) {
  return {
    schema: READ_ENVELOPE_SCHEMA,
    ok: true,
    data: data ?? null,
    sources: Array.isArray(sources) ? sources : [],
    sampledAt: sampledAt || new Date().toISOString(),
    ...(reason ? { reason: String(reason) } : {}),
  };
}

export function readEnvelopeError({ reason, code = "OP_UPSTREAM_ERROR", sources = [], sampledAt } = {}) {
  return {
    schema: READ_ENVELOPE_SCHEMA,
    ok: false,
    data: null,
    reason: String(reason || "unknown error"),
    code,
    sources: Array.isArray(sources) ? sources : [],
    sampledAt: sampledAt || new Date().toISOString(),
  };
}

function readDomainsCatalog() {
  try {
    return JSON.parse(fs.readFileSync(DOMAINS_FILE, "utf8"));
  } catch {
    return null;
  }
}

function readPackRows() {
  let ids = [];
  try {
    ids = fs.readdirSync(PACKS_DIR).sort();
  } catch {
    return null;
  }
  const rows = [];
  for (const packId of ids) {
    const manifestPath = path.join(PACKS_DIR, packId, "manifest.json");
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      const dashboards = Array.isArray(manifest.dashboards) ? manifest.dashboards : [];
      const first = dashboards[0] && typeof dashboards[0] === "object" ? dashboards[0] : null;
      const files = first && first.files && typeof first.files === "object" ? first.files : {};
      const specBacked = typeof files["web/spec.json"] === "string";
      rows.push({
        id: packId,
        name: String(manifest.name ?? packId),
        status: specBacked ? "spec-backed" : first ? "legacy-html" : "no-dashboard",
        dashboards: dashboards.length,
      });
    } catch {
      rows.push({ id: packId, name: packId, status: "unreadable-manifest", dashboards: 0 });
    }
  }
  return rows;
}

/** Built-in providers backed by real local facts (no fabricated numbers). */
export const defaultAbilityOpsProviders = {
  "facet-gateway-operations/gateway.catalog-health": async ({ sampledAt }) => {
    const catalog = readDomainsCatalog();
    if (!catalog) return { ok: false, reason: "domains catalog unreadable" };
    const abilities = Array.isArray(catalog.abilityCatalog) ? catalog.abilityCatalog : [];
    const withInterface = abilities.filter((a) => Array.isArray(a.ops) && a.ops.length > 0).length;
    return {
      data: {
        label: "能力目录",
        value: abilities.length,
        hint: `${withInterface} 条带界面声明 · ${(catalog.domains ?? []).length ?? 0} 领域`,
      },
      sources: [{ id: "domains.json", label: "能力目录声明（facet/web/public/domains.json）" }],
      sampledAt,
    };
  },
  "facet-pack-acceptance/acceptance.checks": async ({ sampledAt }) => {
    const rows = readPackRows();
    if (rows === null) return { ok: false, reason: "packs directory unreadable" };
    if (rows.length === 0) return { empty: true, reason: "no packs declared", sources: [{ id: "packs", label: "packs/*/manifest.json" }], sampledAt };
    return {
      data: rows,
      sources: [{ id: "packs", label: "packs/*/manifest.json" }],
      sampledAt,
    };
  },
  "facet-pack-acceptance/acceptance.verdict": async ({ sampledAt }) => {
    const rows = readPackRows();
    if (rows === null) return { ok: false, reason: "packs directory unreadable" };
    const withBoards = rows.filter((r) => r.dashboards > 0);
    const ok = withBoards.filter((r) => r.status === "spec-backed").length;
    return {
      data: { label: "看板 spec 覆盖", value: `${ok}/${withBoards.length}`, hint: "带看板的 pack 中由 workbench-spec/1 生成的占比" },
      sources: [{ id: "packs", label: "packs/*/manifest.json" }],
      sampledAt,
    };
  },
};
