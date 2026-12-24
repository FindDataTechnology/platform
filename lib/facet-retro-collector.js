// ── Facet → Tide retro collector (L3 flow quality) ──────────────────────────
//
// Reads the daily session-closing quality report via `tide retro report --json`
// and maps its 12 business metrics onto the ontology ids `retro.*`. When no
// snapshot exists the collector fails (status=error) instead of inventing zeros;
// a metric with no denominator (e.g. gate_pass_code on an infra-red-only day)
// is kept as null so coverage still sees the declaration.

import { execFileSync } from "node:child_process";
import { getOntologyMetric } from "./facet-metric-ontology.js";

export const RETRO_METRIC_IDS = Object.freeze([
  "retro.settled_total",
  "retro.settled_ok",
  "retro.settle_ok_rate",
  "retro.rework_cards",
  "retro.rework_rate",
  "retro.first_pass_cards",
  "retro.first_pass_rate",
  "retro.gate_total",
  "retro.gate_pass",
  "retro.gate_pass_code",
  "retro.closings_total",
  "retro.timeout_events",
]);

function commandOf(env) {
  const custom = String(env?.FACET_RETRO_REPORT_CMD ?? "").trim();
  if (custom) {
    const parts = custom.split(/\s+/).filter(Boolean);
    return { cmd: parts[0], args: [...parts.slice(1), "retro", "report", "--json"] };
  }
  return { cmd: "tide", args: ["retro", "report", "--json"] };
}

function parseReportJson(text) {
  const s = String(text ?? "");
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("tide retro report --json 输出不含 JSON 对象");
  let parsed;
  try {
    parsed = JSON.parse(s.slice(start, end + 1));
  } catch (e) {
    throw new Error(`tide retro report --json 输出不是合法 JSON：${e?.message ?? e}`);
  }
  if (!parsed || typeof parsed !== "object" || !parsed.report || typeof parsed.report !== "object") {
    throw new Error("tide retro report --json 输出缺少 report");
  }
  return parsed;
}

/** Convert a retro report payload into the 12 `retro.*` Facet metrics. */
export function mapRetroMetrics(payload) {
  const source = payload?.report?.metrics ?? payload?.metrics ?? null;
  if (!source || typeof source !== "object" || Object.keys(source).length === 0) {
    throw new Error("tide retro report 无快照指标（metrics 为空）——先运行 tide retro snapshot");
  }
  const metrics = {};
  for (const id of RETRO_METRIC_IDS) {
    const ont = getOntologyMetric(id);
    const raw = source[id.slice("retro.".length)];
    let value = null;
    if (raw !== null && raw !== undefined && raw !== "") {
      const n = Number(raw);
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
export function retroCollector({ run, env = process.env } = {}) {
  const exec = run ?? ((cmd, args) => execFileSync(cmd, args, { env, encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "pipe"] }));
  return {
    id: "tide-retro",
    layer: "L3-tide-flow-quality",
    title: "Tide 会话收尾质量指标（retro exporter）",
    description: "经 tide retro report --json 读取 12 项收尾指标；无快照时 status=error，不写 0",
    collect() {
      const { cmd, args } = commandOf(env);
      let stdout;
      try {
        stdout = exec(cmd, args);
      } catch (e) {
        const detail = e?.stderr ? `；stderr: ${String(e.stderr).slice(0, 200)}` : "";
        throw new Error(`tide retro report 不可用（${cmd} ${args.join(" ")}）：${e?.message ?? e}${detail}`);
      }
      return { metrics: mapRetroMetrics(parseReportJson(stdout)) };
    },
  };
}