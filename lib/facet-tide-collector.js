// ── Facet → Tide domain metrics collector (openspec: facet-observability-metrics 2.1) ──
//
// Tide owns its domain metric definitions (tide-eval-baseline). This module is
// the thin Facet-side adapter: it runs `tide metrics show --json` (overridable
// via FACET_TIDE_METRICS_CMD), maps Tide's numbers into Facet's uniform metric
// shape (`tide.<id>`), and lets registry-level isolation mark the collector
// `status="error"` when Tide is unavailable — never pretending zeros.

import { execFileSync } from "node:child_process";

const DIRECTIONS = {
  done_cards: "up",
  sessions_per_done_card: "down",
  median_claim_to_settle_min: "down",
  stale_reap: "down",
  timeout_events: "down",
  forced_redo: "down",
  refusals: "down",
  refusals_max_live: "down",
  sessions: "info",
  queued_cards: "info",
  ready_cards: "info",
  blocked_cards: "info",
  live_sessions: "info",
};

const UNITS = {
  done_cards: "张",
  sessions: "个",
  sessions_per_done_card: "会话/卡",
  median_claim_to_settle_min: "分钟",
  stale_reap: "次",
  timeout_events: "次",
  forced_redo: "次",
  refusals: "条",
  refusals_max_live: "条",
  queued_cards: "张",
  ready_cards: "张",
  blocked_cards: "张",
  live_sessions: "个",
};

function commandOf(env) {
  const custom = String(env?.FACET_TIDE_METRICS_CMD ?? "").trim();
  if (custom) {
    const parts = custom.split(/\s+/).filter(Boolean);
    return { cmd: parts[0], args: [...parts.slice(1), "metrics", "show", "--json"] };
  }
  return { cmd: "tide", args: ["metrics", "show", "--json"] };
}

function parseMetricsJson(text) {
  const s = String(text ?? "");
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("tide metrics show --json 输出不含 JSON 对象");
  let parsed;
  try {
    parsed = JSON.parse(s.slice(start, end + 1));
  } catch (e) {
    throw new Error(`tide metrics show --json 输出不是合法 JSON：${e?.message ?? e}`);
  }
  if (Array.isArray(parsed?.rows)) return { rows: parsed.rows };
  if (parsed?.metrics && typeof parsed.metrics === "object") {
    const rows = Object.entries(parsed.metrics).map(([id, current]) => ({ id, current }));
    return { rows };
  }
  throw new Error("tide metrics show --json 输出缺少 metrics/rows");
}

/** Convert Tide payload into Facet metric map. Non-numeric current → skipped (never 0). */
export function mapTideMetrics(payload) {
  const metrics = {};
  for (const row of payload?.rows ?? []) {
    if (!row || typeof row.id !== "string" || !row.id) continue;
    const raw = row.current ?? row.value;
    if (raw === null || raw === undefined || raw === "") continue;
    const value = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(value)) continue;
    metrics[`tide.${row.id}`] = {
      value,
      unit: row.unit ?? UNITS[row.id] ?? "n",
      direction: row.direction ?? DIRECTIONS[row.id] ?? "info",
      label: row.label ?? `tide ${row.id}`,
    };
  }
  return metrics;
}

/**
 * @param {{run?: (cmd: string, args: string[]) => string, env?: NodeJS.ProcessEnv}} [opts]
 *   `run` returns stdout text (injectable in tests); default executes the CLI.
 */
export function tideCollector({ run, env = process.env } = {}) {
  const exec = run ?? ((cmd, args) => execFileSync(cmd, args, { env, encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "pipe"] }));
  return {
    id: "tide",
    layer: "L2-tide-execution",
    title: "Tide 执行面指标（领域 exporter）",
    description: "经 tide metrics show --json 注入；不可用时 status=error，不写 0",
    collect() {
      const { cmd, args } = commandOf(env);
      let stdout;
      try {
        stdout = exec(cmd, args);
      } catch (e) {
        const detail = e?.stderr ? `；stderr: ${String(e.stderr).slice(0, 200)}` : "";
        throw new Error(`tide metrics 不可用（${cmd} ${args.join(" ")}）：${e?.message ?? e}${detail}`);
      }
      return { metrics: mapTideMetrics(parseMetricsJson(stdout)) };
    },
  };
}