// ── Price table for completion value (run-card-bridge 3.3) ───────────────────
//
// Two sources, one shape: { input, output, cacheRead, cacheWrite } in USD per
// token.
//   1. a local JSON file (MODEL_PRICE_TABLE) — for BYO / self-hosted models
//   2. the sub2api model-pricing cache (turn-pricing.ts) — authoritative for
//      the metered deployment
// The local file wins for a model it names, so an operator can override a
// gateway price. Missing model / missing rates = null (value unknown).
import { readFileSync } from "node:fs";

import { pricingFor } from "./turn-pricing.js";

let cachedPath = null;
let cachedTable = {};

function localTable(env) {
  const file = env.MODEL_PRICE_TABLE;
  if (!file) return {};
  if (file === cachedPath) return cachedTable;
  try {
    cachedTable = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    cachedTable = {};
  }
  cachedPath = file;
  return cachedTable;
}

export function ratesFor(model, { env = process.env } = {}) {
  if (!model) return null;
  const local = localTable(env)[model];
  if (local) return local;
  return pricingFor(model);
}

const pick = (usage, names) => {
  for (const name of names) {
    const value = usage?.[name];
    if (Number.isFinite(value) && value >= 0) return Math.round(value);
  }
  return 0;
};

// One history row's usage -> the four billable components. Handles the shapes
// the engine and harnesses actually emit (input/inputTokens/prompt,
// output/outputTokens/completion, cacheReadTokens, cacheWriteTokens).
export function normalizeTokenUsage(usage) {
  if (!usage || typeof usage !== "object") return null;
  const input = pick(usage, ["input", "inputTokens", "prompt", "promptTokens", "input_tokens", "prompt_tokens"]);
  const output = pick(usage, ["output", "outputTokens", "completion", "completionTokens", "output_tokens", "completion_tokens"]);
  const cacheRead = pick(usage, ["cacheReadTokens", "cacheRead", "cache_read_tokens", "cache_read"]);
  const cacheWrite = pick(usage, ["cacheWriteTokens", "cacheWrite", "cache_creation_tokens", "cacheCreationTokens", "cache_write_tokens"]);
  if (input + output + cacheRead + cacheWrite === 0) return null;
  return { input, output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite };
}

export function sumTokenUsage(history = []) {
  const total = { input: 0, output: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  let seen = false;
  for (const entry of history ?? []) {
    const row = normalizeTokenUsage(entry?.tokens);
    if (!row) continue;
    seen = true;
    total.input += row.input;
    total.output += row.output;
    total.cacheReadTokens += row.cacheReadTokens;
    total.cacheWriteTokens += row.cacheWriteTokens;
  }
  if (!seen) return null;
  total.total = total.input + total.output + total.cacheReadTokens + total.cacheWriteTokens;
  return total;
}
