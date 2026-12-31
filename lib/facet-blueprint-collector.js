// ── Facet → Blueprint progress collector (L4 outcome) ───────────────────────
//
// Aggregates the `kpis` of every product blueprint board (verified / blocked /
// ready / draft story counts). The board is built from local
// product-blueprints/*.yaml plus ledger gates; when the ledger or a YAML file
// cannot be read the collector fails (status=error) instead of reporting zeros.

import { getOntologyMetric } from "./facet-metric-ontology.js";

export const BLUEPRINT_METRIC_IDS = Object.freeze([
  "blueprint.stories_total",
  "blueprint.stories_verified",
  "blueprint.stories_verified_rate",
  "blueprint.stories_blocked",
  "blueprint.stories_ready",
  "blueprint.stories_draft",
]);

async function defaultBuildBoard({ root = null, env = process.env } = {}) {
  const mod = await import("../scripts/tide-blueprint.mjs");
  const effectiveRoot = root || env?.FACET_WORKSPACE_ROOT || env?.TIDE_WORKSPACE_ROOT || undefined;
  return mod.buildBoard({ root: effectiveRoot, federate: false });
}

function metricOf(id, value) {
  const ont = getOntologyMetric(id);
  return {
    value,
    unit: ont?.unit ?? "n",
    direction: ont?.direction ?? "info",
    label: ont?.label ?? id,
  };
}

/** Aggregate all blueprint boards' kpis into six `blueprint.*` metrics. */
export function mapBlueprintProgress(board) {
  const boards = Array.isArray(board?.boards) ? board.boards : [];
  if (boards.length === 0) throw new Error("blueprint board 无蓝图（product-blueprints/*.yaml 为空或不可读）");
  if (!board.gateSource || String(board.gateSource).startsWith("unavailable")) {
    throw new Error(`blueprint 台账不可用（${board.gateSource ?? "unknown"}）——不写假 0`);
  }
  const broken = boards.filter((b) => b?.parseError);
  if (broken.length > 0) {
    const names = broken.slice(0, 3).map((b) => b.sourceFile ?? b.product?.id ?? "?").join(", ");
    throw new Error(`blueprint YAML 解析失败: ${names}${broken.length > 3 ? ` 等 ${broken.length} 个` : ""}`);
  }
  const sums = { total: 0, verified: 0, blocked: 0, ready: 0, draft: 0 };
  for (const b of boards) {
    const k = b?.kpis ?? {};
    for (const key of Object.keys(sums)) sums[key] += Number.isFinite(Number(k[key])) ? Number(k[key]) : 0;
  }
  const rate = sums.total > 0 ? Math.round((sums.verified / sums.total) * 1000) / 1000 : null;
  return {
    "blueprint.stories_total": metricOf("blueprint.stories_total", sums.total),
    "blueprint.stories_verified": metricOf("blueprint.stories_verified", sums.verified),
    "blueprint.stories_verified_rate": metricOf("blueprint.stories_verified_rate", rate),
    "blueprint.stories_blocked": metricOf("blueprint.stories_blocked", sums.blocked),
    "blueprint.stories_ready": metricOf("blueprint.stories_ready", sums.ready),
    "blueprint.stories_draft": metricOf("blueprint.stories_draft", sums.draft),
  };
}

/**
 * @param {{root?: string|null, env?: NodeJS.ProcessEnv, buildBoard?: Function}} [opts]
 *   `buildBoard` is injectable in tests; default builds the real board.
 */
export function blueprintProgressCollector({ root = null, env = process.env, buildBoard = null } = {}) {
  return {
    id: "blueprint-progress",
    layer: "L4-outcome",
    title: "产品蓝图 story 验证进度",
    description: "汇总 product-blueprints/*.yaml 的 board KPI；台账不可用或 YAML 解析失败时 status=error，不写 0",
    async collect() {
      const board = await (buildBoard ?? defaultBuildBoard)({ root, env });
      return { metrics: mapBlueprintProgress(board) };
    },
  };
}