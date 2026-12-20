// ── Background completion-cost stamper (run-card-bridge 3.3) ─────────────────
//
// Stamps each card's completion economics into `task_costs`. Runs on a timer,
// never on the board read path.
//
// What it writes:
//   input_tokens / output_tokens / cache_read_tokens / cache_write_tokens / total
//   value_usd  — those tokens × a price table (estimate, `basis: price_table`)
//   usd        — the gateway's actual_cost for THIS card, when the lineage key
//                matches (see below)
//
// The lineage key: the dsh cost-attribution plugin stamps every model request
// with `X-Client-Request-ID: <sessionId>-<random>`, and sub2api persists it as
// `usage_logs.request_id = "client:<sessionId>-<random>"`. A card's session id
// contains the card id, so summing the rows that contain that id gives the
// card's own billed amount.
//
// Why not a time window: measured on production (2026-11-29), a card whose own
// usage values at $0.0045 was stamped $0.0917 because the window swept up every
// other call the same cell made in those minutes. Time is correlation, not
// identity. Without a matching row we say so; we never publish a window sum.
import * as engine from "../task-engine.js";
import { getTaskFlowDatabase } from "./task-flow-db.js";
import { ratesFor, sumTokenUsage } from "./model-price-table.js";
import { estimateTurnCost } from "./turn-pricing.js";
import { meteringMode, readUsageWindowCached } from "./sub2api-usage.js";

export const SETTLED_USD_REASON =
  "no metered usage row carries this card's lineage yet";

/** The substring every usage row of this card must contain. */
export function lineageKey(card) {
  return typeof card?.id === "string" && card.id ? card.id : null;
}

function billedUsd(rows, card) {
  const key = lineageKey(card);
  if (!key || !rows?.length) return null;
  let sum = 0;
  let matched = 0;
  for (const row of rows) {
    if (!String(row?.request_id ?? "").includes(key)) continue;
    const cost = Number(row?.actual_cost);
    if (!Number.isFinite(cost)) continue;
    sum += cost;
    matched += 1;
  }
  return matched > 0 ? sum : null;
}

function computedValue(tokens, rates) {
  if (!tokens || !rates) return null;
  const cost = estimateTurnCost(tokens, rates);
  if (!cost) return null;
  const valueUsd = cost.inputUsd + cost.outputUsd + cost.cacheWriteUsd + cost.cacheReadUsd;
  // A component with tokens but no price is NOT a zero: the sum is a partial
  // figure and must not be labelled `price_table` (that would read as complete).
  return { valueUsd, partial: cost.partial, missing: cost.missing, free: cost.free };
}

export async function stampTaskCosts({
  tasks = engine.listTasks().filter((t) => t?.flow?.flowId),
  db = getTaskFlowDatabase(),
  env = process.env,
  modelPrices = null,
  fetchImpl = fetch,
  now = Date.now(),
} = {}) {
  const cards = (tasks ?? []).filter((t) => t?.id);
  if (cards.length === 0) return { stamped: 0, attributed: 0 };

  // One read for every card in this pass, keyed by day span and cached, so the
  // billing plane sees at most one query per TTL regardless of board traffic.
  let rows = [];
  if (meteringMode(env) === "sub2api") {
    const starts = cards.map((c) => Date.parse(c.flow?.stakedAt ?? c.history?.[0]?.time ?? "")).filter(Number.isFinite);
    if (starts.length > 0) {
      try {
        // Short TTL for the stamper specifically: a row is written AFTER the
        // turn ends, so a 5-minute cache would keep serving the pre-write read
        // and report "no lineage" for a card that already has one. One read per
        // tick is the cost of matching within a minute of the turn.
        rows = await readUsageWindowCached({ start: Math.min(...starts), end: now, env, fetchImpl, ttlMs: 60_000, maxWaitMs: 15_000 });
      } catch {
        rows = [];
      }
    }
  }

  const ratesOf = (model) => (model && modelPrices ? modelPrices[model] ?? null : ratesFor(model, { env }));

  let stamped = 0;
  let attributed = 0;
  for (const card of cards) {
    const tokens = sumTokenUsage(card.history);
    if (!tokens) continue;

    const usd = billedUsd(rows, card);
    const previous = db.getCost(card.id);
    // Rows for an old turn can age out of the usage retention window; a figure
    // we already proved must not be downgraded to unknown just because it is
    // no longer re-derivable.
    const settledUsd = usd ?? (previous?.basis === "gateway_actual" ? previous.usd : null);

    const model = card.model ?? card.flow?.model ?? env.DEFAULT_MODEL ?? null;
    const computed = computedValue(tokens, ratesOf(model));
    const valueUsd = computed === null ? null : computed.valueUsd;
    // `partial` means at least one token-bearing component had no price, so the
    // sum must not be presented as a complete price-table figure. `free` is an
    // explicit all-zero price (genuinely free), not a missing one.
    const finalBasis =
      settledUsd !== null
        ? "gateway_actual"
        : computed === null
          ? "unknown"
          : computed.partial
            ? "partial"
            : computed.free
              ? "free"
              : "price_table";

    if (
      previous &&
      previous.tokensTotal === tokens.total &&
      previous.valueUsd === valueUsd &&
      previous.usd === settledUsd &&
      previous.basis === finalBasis
    ) {
      continue; // identical numbers: no churn
    }

    db.putCost({
      taskId: card.id,
      usd: settledUsd,
      valueUsd,
      basis: finalBasis,
      source: settledUsd !== null ? "sub2api" : computed === null ? null : computed.partial ? "partial" : "price_table",
      reason:
        settledUsd !== null
          ? null
          : computed?.partial
            ? `partial: no price for ${computed.missing.join(", ")}`
            : SETTLED_USD_REASON,
      inputTokens: tokens.input,
      outputTokens: tokens.output,
      cacheReadTokens: tokens.cacheReadTokens,
      cacheWriteTokens: tokens.cacheWriteTokens,
      tokensTotal: tokens.total,
    });
    stamped += 1;
    if (settledUsd !== null) attributed += 1;
  }
  return { stamped, attributed };
}

export function startTaskCostStamper({ intervalMs = 60_000, ...opts } = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await stampTaskCosts(opts);
    } catch {
      // A background lane: a failure leaves the previous rows and retries.
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  tick();
  return { stop: () => clearInterval(timer), tick };
}
