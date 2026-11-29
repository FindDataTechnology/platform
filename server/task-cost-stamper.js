// ── Background completion-cost stamper (run-card-bridge 3.3) ─────────────────
//
// Stamps each card's completion economics into `task_costs`. Runs on a timer,
// never on the board read path, and makes NO external call.
//
// What it writes (from the card's own execution history, which is objective):
//   input_tokens / output_tokens / cache_read_tokens / cache_write_tokens / total
//   value_usd  — those tokens × a price table (estimate, `basis: price_table`)
//
// What it does NOT write: a settled USD figure. Measured on production
// (2026-11-29), attributing the gateway's `actual_cost` by execution window
// stamped $0.0917 onto a card whose own usage values at $0.0045 — the window
// had swept up every other call the same cell made in those minutes. A 20-50x
// overstatement published as "settled" is worse than no number at all.
//
// A gateway usage row carries no task id, so per-card settlement is not
// recoverable by time alone. Until a per-turn request id can be tied to a card,
// `usd` stays null with a reason. The honest per-card number is the price-table
// value of the card's own tokens.
import * as engine from "../task-engine.js";
import { getTaskFlowDatabase } from "./task-flow-db.js";
import { ratesFor, sumTokenUsage } from "./model-price-table.js";
import { estimateTurnCost } from "./turn-pricing.js";

export const SETTLED_USD_REASON =
  "gateway settlement is per-call, not per-card; no task id on usage rows";

function computedValue(tokens, rates) {
  if (!tokens || !rates) return null;
  const cost = estimateTurnCost(tokens, rates);
  if (!cost) return null;
  return cost.inputUsd + cost.outputUsd + cost.cacheWriteUsd + cost.cacheReadUsd;
}

export function stampTaskCosts({
  tasks = engine.listTasks().filter((t) => t?.flow?.flowId),
  db = getTaskFlowDatabase(),
  env = process.env,
  modelPrices = null,
} = {}) {
  const cards = (tasks ?? []).filter((t) => t?.id);
  if (cards.length === 0) return { stamped: 0 };

  const ratesOf = (model) => (model && modelPrices ? modelPrices[model] ?? null : ratesFor(model, { env }));

  let stamped = 0;
  for (const card of cards) {
    const tokens = sumTokenUsage(card.history);
    if (!tokens) continue; // nothing executed yet — no row, not a zero row

    const model = card.model ?? card.flow?.model ?? env.DEFAULT_MODEL ?? null;
    const valueUsd = computedValue(tokens, ratesOf(model));
    const previous = db.getCost(card.id);
    // Rewriting identical numbers every tick is churn, not freshness.
    if (
      previous &&
      previous.tokensTotal === tokens.total &&
      previous.valueUsd === valueUsd &&
      previous.basis === (valueUsd === null ? "unknown" : "price_table")
    ) {
      continue;
    }

    db.putCost({
      taskId: card.id,
      usd: null,
      valueUsd,
      basis: valueUsd === null ? "unknown" : "price_table",
      source: valueUsd === null ? null : "price_table",
      reason: SETTLED_USD_REASON,
      inputTokens: tokens.input,
      outputTokens: tokens.output,
      cacheReadTokens: tokens.cacheReadTokens,
      cacheWriteTokens: tokens.cacheWriteTokens,
      tokensTotal: tokens.total,
    });
    stamped += 1;
  }
  return { stamped };
}

export function startTaskCostStamper({ intervalMs = 60_000, ...opts } = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      stampTaskCosts(opts);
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