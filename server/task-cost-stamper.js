// ── Background completion-cost stamper (run-card-bridge 3.3) ─────────────────
//
// The board must not call the billing plane. This stamper runs on a timer, reads
// usage once for the whole visible span, attributes rows to cards by execution
// window, and writes the result into `task_costs`. The board then reads local
// rows only.
//
// Two values are stored per card:
//   usd       — gateway `actual_cost` (settled truth), or NULL
//   valueUsd  — tokens × price table (an estimate, never called settled)
// Token components (input/output/cache read/cache write) are stored so the
// price-table value is reproducible without re-reading history.
import * as engine from "../task-engine.js";
import { getTaskFlowDatabase } from "./task-flow-db.js";
import { attributeUsage, cardWindow, meteringMode, readUsageWindowCached } from "./sub2api-usage.js";
import { ratesFor, sumTokenUsage } from "./model-price-table.js";
import { estimateTurnCost } from "./turn-pricing.js";

const ACTUAL_REFRESH_MS = 10 * 60_000;

function computedValue(tokens, rates) {
  if (!tokens || !rates) return null;
  const cost = estimateTurnCost(tokens, rates);
  if (!cost) return null;
  return cost.inputUsd + cost.outputUsd + cost.cacheWriteUsd + cost.cacheReadUsd;
}

export async function stampTaskCosts({
  tasks = engine.listTasks().filter((t) => t?.flow?.flowId),
  db = getTaskFlowDatabase(),
  env = process.env,
  fetchImpl = fetch,
  now = Date.now(),
  modelPrices = null,
} = {}) {
  const cards = (tasks ?? []).filter((t) => t?.id && cardWindow(t));
  if (cards.length === 0) return { stamped: 0, mode: meteringMode(env) };

  const windows = cards.map(cardWindow);
  const mode = meteringMode(env);
  const modelFor = (card, got) =>
    card.model ?? card.flow?.model ?? got?.model ?? (mode === "sub2api" ? env.DEFAULT_MODEL : null);
  const ratesOf = (model) => (model && modelPrices ? modelPrices[model] ?? null : ratesFor(model, { env }));

  if (mode !== "sub2api") {
    for (const card of cards) {
      const w = cardWindow(card);
      const tokens = sumTokenUsage(card.history);
      const valueUsd = computedValue(tokens, ratesOf(modelFor(card, null)));
      db.putCost({
        taskId: card.id,
        usd: null,
        valueUsd,
        basis: valueUsd === null ? "unknown" : "price_table",
        reason: "provider not metered by sub2api (BYO token)",
        windowStart: w.start,
        windowEnd: w.end,
        inputTokens: tokens?.input ?? null,
        outputTokens: tokens?.output ?? null,
        cacheReadTokens: tokens?.cacheReadTokens ?? null,
        cacheWriteTokens: tokens?.cacheWriteTokens ?? null,
        tokensTotal: tokens?.total ?? null,
      });
    }
    return { stamped: cards.length, mode };
  }

  const start = Math.min(...windows.map((w) => w.start));
  const end = Math.max(...windows.map((w) => w.end));

  // Background lane: a cold read may wait longer than a board request would.
  let rows = [];
  let failure = null;
  try {
    rows = await readUsageWindowCached({ start, end, env, fetchImpl, maxWaitMs: 15_000 });
  } catch (error) {
    failure = error.message;
  }
  const attributed = attributeUsage(rows, cards);

  let stamped = 0;
  for (const card of cards) {
    const w = cardWindow(card);
    const previous = db.getCost(card.id);
    if (previous?.basis === "gateway_actual" && previous.windowEnd === w.end && now - previous.updatedAt < ACTUAL_REFRESH_MS) {
      continue; // already stamped for this exact window; no churn
    }
    const got = attributed.get(card.id);
    const tokens = sumTokenUsage(card.history);
    const valueUsd = computedValue(tokens, ratesOf(modelFor(card, got)));
    const tokenFields = {
      inputTokens: tokens?.input ?? null,
      outputTokens: tokens?.output ?? null,
      cacheReadTokens: tokens?.cacheReadTokens ?? null,
      cacheWriteTokens: tokens?.cacheWriteTokens ?? null,
      tokensTotal: tokens?.total ?? null,
    };

    if (failure) {
      db.putCost({ taskId: card.id, usd: null, valueUsd, basis: valueUsd === null ? "unknown" : "price_table", reason: `usage read failed: ${failure}`, windowStart: w.start, windowEnd: w.end, ...tokenFields });
    } else if (got?.ambiguous) {
      db.putCost({ taskId: card.id, usd: null, valueUsd, basis: valueUsd === null ? "unknown" : "price_table", reason: "usage window overlaps multiple cards", windowStart: w.start, windowEnd: w.end, ...tokenFields });
    } else if (got) {
      db.putCost({
        taskId: card.id,
        usd: got.usd,
        valueUsd,
        basis: "gateway_actual",
        source: "sub2api",
        windowStart: w.start,
        windowEnd: w.end,
        ...tokenFields,
      });
    } else {
      db.putCost({ taskId: card.id, usd: null, valueUsd, basis: valueUsd === null ? "unknown" : "price_table", reason: "no usage rows in window", windowStart: w.start, windowEnd: w.end, ...tokenFields });
    }
    stamped += 1;
  }
  return { stamped, mode };
}

export function startTaskCostStamper({ intervalMs = 60_000, ...opts } = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await stampTaskCosts(opts);
    } catch {
      // The stamper is a background lane; a failure leaves the previous rows
      // in place and the next tick retries.
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  tick();
  return { stop: () => clearInterval(timer), tick };
}
