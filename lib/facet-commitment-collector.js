// ── Facet → Tide commitment-chain collector (L3 flow quality) ───────────────
//
// Reads the five fixed commitment-chain metrics through
// `tide commitment metrics --json` (scripts/tide-commitment-metrics.mjs) and
// maps them onto ontology ids `commitment.*`. Missing denominators stay null
// (never invented as zero), matching the script's own contract.

import { execFileSync } from "node:child_process";
import { getOntologyMetric } from "./facet-metric-ontology.js";

export const COMMITMENT_METRIC_IDS = Object.freeze([
  "commitment.declared_coverage",
  "commitment.chain_completeness",
  "commitment.evidence_reproducibility",
  "commitment.decision_coverage",
  "commitment.hard_gate_blocks",
]);

function commandOf(env) {
  const custom = String(env?.FACET_COMMITMENT_METRICS_CMD ?? "").trim();
  if (custom) {
    const parts = custom.split(/\s+/).filter(Boolean);
    return { cmd: parts[0], args: [...parts.slice(1), "commitment", "metrics", "--json"] };
  }
  return { cmd: "tide", args: ["commitment", "metrics", "--json"] };
}

function parseMetricsJson(text) {
  const s = String(text ?? "");
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("tide commitment metrics --json 输出不含 JSON 对象");
  let parsed;
  try {
    parsed = JSON.parse(s.slice(start, end + 1));
  } catch (e) {
    throw new Error(`tide commitment metrics --json 输出不是合法 JSON：${e?.message ?? e}`);
  }
  if (!parsed || typeof parsed !== "object" || !parsed.metrics || typeof parsed.metrics !== "object") {
    throw new Error("tide commitment metrics --json 输出缺少 metrics");
  }
  return parsed;
}

/** Convert a commitment-metrics payload into the 5 `commitment.*` Facet metrics. */
export function mapCommitmentMetrics(payload) {
  const source = payload?.metrics ?? null;
  if (!source || typeof source !== "object" || Object.keys(source).length === 0) {
    throw new Error("tide commitment metrics 无指标（metrics 为空）");
  }
  const metrics = {};
  for (const id of COMMITMENT_METRIC_IDS) {
    const ont = getOntologyMetric(id);
    const raw = source[id.slice("commitment.".length)];
    const value0 = raw && typeof raw === "object" ? raw.value : raw;
    let value = null;
    if (value0 !== null && value0 !== undefined && value0 !== "") {
      const n = Number(value0);
      if (Number.isFinite(n)) value = n;
    }
    metrics[id] = {
      value,
      unit: ont?.unit ?? "n",
      direction: ont?.direction ?? "info",
      label: ont?.label ?? id,
    };
  }
  return metrics;
}

/**
 * @param {{run?: (cmd: string, args: string[]) => string, env?: NodeJS.ProcessEnv}} [opts]
 *   `run` returns stdout text (injectable in tests); default executes the CLI.
 */
export function commitmentCollector({ run, env = process.env } = {}) {
  const exec = run ?? ((cmd, args) => execFileSync(cmd, args, { env, encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "pipe"] }));
  return {
    id: "tide-commitment",
    layer: "L3-tide-flow-quality",
    title: "Tide 承诺链指标（commitment exporter）",
    description: "经 tide commitment metrics --json 读取 5 项承诺链指标；无分母时保留 null，不写 0",
    collect() {
      const { cmd, args } = commandOf(env);
      let stdout;
      try {
        stdout = exec(cmd, args);
      } catch (e) {
        const detail = e?.stderr ? `；stderr: ${String(e.stderr).slice(0, 200)}` : "";
        throw new Error(`tide commitment metrics 不可用（${cmd} ${args.join(" ")}）：${e?.message ?? e}${detail}`);
      }
      return { metrics: mapCommitmentMetrics(parseMetricsJson(stdout)) };
    },
  };
}