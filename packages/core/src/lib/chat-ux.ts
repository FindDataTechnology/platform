// Pure chat UX utilities — testable with node --test, no platform deps.
// conversation-multi-agent-ux D3/D4

import type { TurnSpeaker, TurnUsageDetail, MentionRef, MentionCandidate } from "../types/ws";

/**
 * Checks if the mention picker should trigger at the given caret position.
 * Triggers only when @ is at word start (preceded by start of string or whitespace).
 * Does NOT trigger on a@b, after /, or mid-word.
 */
export function mentionTriggerAt(text: string, caret: number): boolean {
  if (caret <= 0 || caret > text.length) return false;
  if (text[caret - 1] !== "@") return false;
  // Check preceding character: start of string or whitespace
  if (caret === 1) return true;
  const prev = text[caret - 2] ?? "";
  return /\s/.test(prev);
}

/**
 * Filters mention candidates by a query string (case-insensitive, matches title).
 */
export function filterMentionCandidates(
  candidates: MentionCandidate[],
  query: string
): MentionCandidate[] {
  const q = query.trim().toLowerCase();
  if (!q) return candidates;
  return candidates.filter((c) => c.title.toLowerCase().includes(q));
}

/**
 * Deduplicates mentions by (kind, id) — keeps first occurrence.
 * Returns { unique: MentionRef[], duplicates: MentionRef[] }.
 */
export function dedupeMentions(mentions: MentionRef[]): {
  unique: MentionRef[];
  duplicates: MentionRef[];
} {
  const seen = new Set<string>();
  const unique: MentionRef[] = [];
  const duplicates: MentionRef[] = [];
  for (const m of mentions) {
    const key = `${m.kind}:${m.id}`;
    if (seen.has(key)) {
      duplicates.push(m);
    } else {
      seen.add(key);
      unique.push(m);
    }
  }
  return { unique, duplicates };
}

/** Compact token abbreviation: 1234 → 1.2k, 1234567 → 1.2M; plain under 1000. */
export function fmtTokens(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/** Format detailed usage for display: in/out/cacheR/cacheW/reasoning/subagent/steps. */
export function fmtUsageDetail(t: (key: string, opts?: Record<string, string | number>) => string, u: TurnUsageDetail): string {
  const parts = [];
  parts.push(t("turn.usageDetail.in", { v: fmtTokens(u.inputTokens) }));
  parts.push(t("turn.usageDetail.out", { v: fmtTokens(u.outputTokens) }));
  if (u.cacheReadTokens !== null) parts.push(t("turn.usageDetail.cacheRead", { v: fmtTokens(u.cacheReadTokens) }));
  if (u.cacheWriteTokens !== null) parts.push(t("turn.usageDetail.cacheWrite", { v: fmtTokens(u.cacheWriteTokens) }));
  if (u.reasoningTokens !== null) parts.push(t("turn.usageDetail.reasoning", { v: fmtTokens(u.reasoningTokens) }));
  if (u.subagentTokens !== null) parts.push(t("turn.usageDetail.subagent", { v: fmtTokens(u.subagentTokens) }));
  if (u.steps > 1) parts.push(t("turn.usageDetail.steps", { v: String(u.steps) }));
  return parts.join(" · ");
}

/** Aggregated conversation usage (D3). */
export interface AggregatedUsage {
  /** Sum of all reported usage (input+output) — unreported turns excluded from denominator. */
  total: { inputTokens: number; outputTokens: number };
  /** Number of turns that have any usage reported. */
  reported: number;
  /** Number of turns with no usage at all. */
  unreported: number;
  /** Per-role breakdown (only turns with usage). */
  byRole: Array<{
    kind: TurnSpeaker["kind"];
    id: string;
    name: string;
    inputTokens: number;
    outputTokens: number;
    turns: number;
  }>;
  /** Per-model breakdown (only turns with usage). */
  byModel: Array<{
    model: string;
    inputTokens: number;
    outputTokens: number;
    turns: number;
  }>;
  /** Per-harness breakdown (only turns with usage). */
  byHarness: Array<{
    harness: string;
    inputTokens: number;
    outputTokens: number;
    turns: number;
  }>;
}

/**
 * Aggregates usage across a conversation's turns.
 * Only turns with `usageDetail` (or legacy `usage`) contribute to totals.
 * Unreported turns are counted separately, not as zeros.
 */
export function aggregateConversationUsage(turns: Array<{
  speaker?: TurnSpeaker;
  usage?: { inputTokens: number; outputTokens: number };
  usageDetail?: TurnUsageDetail;
}>): AggregatedUsage {
  let totalInput = 0;
  let totalOutput = 0;
  let reported = 0;
  let unreported = 0;

  const byRoleMap = new Map<string, { kind: TurnSpeaker["kind"]; id: string; name: string; input: number; output: number; turns: number }>();
  const byModelMap = new Map<string, { input: number; output: number; turns: number }>();
  const byHarnessMap = new Map<string, { input: number; output: number; turns: number }>();

  for (const t of turns) {
    const usage = t.usageDetail ?? t.usage;
    if (!usage) {
      unreported++;
      continue;
    }

    const input = usage.inputTokens ?? 0;
    const output = usage.outputTokens ?? 0;

    if (input === 0 && output === 0) {
      // Treat all-zero as unreported (runtime didn't report)
      unreported++;
      continue;
    }

    totalInput += input;
    totalOutput += output;
    reported++;

    // By role
    if (t.speaker) {
      const key = `${t.speaker.kind}:${t.speaker.id}`;
      const existing = byRoleMap.get(key) ?? {
        kind: t.speaker.kind,
        id: t.speaker.id,
        name: t.speaker.name,
        input: 0,
        output: 0,
        turns: 0,
      };
      existing.input += input;
      existing.output += output;
      existing.turns += 1;
      byRoleMap.set(key, existing);
    }

    // By model (from speaker or usageDetail)
    const model = t.speaker?.model ?? (usage as TurnUsageDetail & { model?: string }).model ?? "unknown";
    const modelEntry = byModelMap.get(model) ?? { input: 0, output: 0, turns: 0 };
    modelEntry.input += input;
    modelEntry.output += output;
    modelEntry.turns += 1;
    byModelMap.set(model, modelEntry);

    // By harness
    const harness = t.speaker?.harness ?? (usage as TurnUsageDetail & { harness?: string }).harness ?? "unknown";
    const harnessEntry = byHarnessMap.get(harness) ?? { input: 0, output: 0, turns: 0 };
    harnessEntry.input += input;
    harnessEntry.output += output;
    harnessEntry.turns += 1;
    byHarnessMap.set(harness, harnessEntry);
  }

  return {
    total: { inputTokens: totalInput, outputTokens: totalOutput },
    reported,
    unreported,
    byRole: Array.from(byRoleMap.values()).map((v) => ({
      kind: v.kind,
      id: v.id,
      name: v.name,
      inputTokens: v.input,
      outputTokens: v.output,
      turns: v.turns,
    })),
    byModel: Array.from(byModelMap.entries()).map(([model, v]) => ({
      model,
      inputTokens: v.input,
      outputTokens: v.output,
      turns: v.turns,
    })),
    byHarness: Array.from(byHarnessMap.entries()).map(([harness, v]) => ({
      harness,
      inputTokens: v.input,
      outputTokens: v.output,
      turns: v.turns,
    })),
  };
}

/** Price table entry (from model-price-table.js pattern). */
export interface PriceEntry {
  model: string;
  provider?: string;
  inputPer1k: number;
  outputPer1k: number;
  cacheReadPer1k?: number;
  cacheWritePer1k?: number;
  reasoningPer1k?: number;
  version: string; // e.g. "2026-12-18"
}

/** Cost estimation result. */
export interface CostEstimate {
  priced: boolean;
  priceVersion?: string;
  breakdown?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    reasoning: number;
    total: number;
  };
}

/**
 * Estimates cost from aggregated usage and a price table.
 * Returns { priced: false } when no matching price entry exists.
 * Usage detail fields that are null are treated as 0 for estimation.
 */
export function estimateCost(
  agg: AggregatedUsage,
  priceTable: PriceEntry[]
): CostEstimate {
  if (priceTable.length === 0) return { priced: false };

  // Use the latest version as the reference
  const sorted = [...priceTable].sort((a, b) => b.version.localeCompare(a.version));
  const priceVersion = sorted[0]?.version ?? "";

  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let reasoning = 0;
  let anyPriced = false;

  for (const byModel of agg.byModel) {
    const price = sorted.find((p) => p.model === byModel.model);
    if (!price) continue; // no price for this model -> skip (not priced)

    anyPriced = true;
    const factor = 1 / 1000; // per 1k tokens
    input += byModel.inputTokens * price.inputPer1k * factor;
    output += byModel.outputTokens * price.outputPer1k * factor;
    // Note: cacheRead/cacheWrite/reasoning not available in byModel breakdown
    // They would need to come from usageDetail per turn. For now, only input/output.
  }

  if (!anyPriced) return { priced: false };

  const total = input + output + cacheRead + cacheWrite + reasoning;
  return {
    priced: true,
    priceVersion,
    breakdown: { input, output, cacheRead, cacheWrite, reasoning, total },
  };
}