// Pure trigger-token helpers for the generic composer.
//
// The host's composer keeps plain text; `/` and `@` (or any single-character
// trigger) are recognised at the caret and completed in place. Everything in
// this file is DOM-free so the rules can be shared by React, tests and any
// other surface.

import type { ComposerMenuItem, ComposerMenuSection, ComposerMenuSource, ComposerTriggerToken } from "./types.js";

/** Word-start boundary for a trigger token: start of text, whitespace or an opening bracket. */
function isBoundaryChar(ch: string | undefined): boolean {
  return ch === undefined || /\s/.test(ch) || ch === "(" || ch === "[" || ch === "{" || ch === "（";
}

/**
 * Locate the trigger token at `caret`. A token begins at `start` (the trigger
 * character) and ends at `end` (the next whitespace or end of text). `query`
 * is the text typeahead between the trigger and the caret.
 */
export function findTriggerToken(
  text: string,
  caret: number,
  triggers: readonly string[],
): ComposerTriggerToken | null {
  if (!text || triggers.length === 0) return null;
  const pos = Math.max(0, Math.min(Number.isFinite(caret) ? Math.floor(caret) : text.length, text.length));
  if (pos <= 0) return null;

  let start = pos;
  while (start > 0 && !isBoundaryChar(text[start - 1])) start -= 1;
  if (start === pos) return null;

  const trigger = text[start];
  if (!triggers.includes(trigger)) return null;

  let end = pos;
  while (end < text.length && !/\s/.test(text[end])) end += 1;

  const query = text.slice(start + 1, pos);
  if (/[\r\n]/.test(query)) return null;
  return { trigger, query, start, end };
}

/** Default case-insensitive substring matcher. */
export function matchesMenuQuery(item: ComposerMenuItem, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const haystack = [
    item.title,
    item.label ?? "",
    item.description ?? "",
    ...(item.keywords ?? []),
  ]
    .join("\n")
    .toLowerCase();
  return haystack.includes(needle);
}

/** Relevance score so name-prefix matches rank above description-only hits. */
export function scoreMenuQuery(item: ComposerMenuItem, query: string): number {
  const needle = query.trim().toLowerCase();
  if (!needle) return 0;
  const strip = (value: string) => {
    const lower = value.toLowerCase();
    return item.trigger && lower.startsWith(item.trigger.toLowerCase())
      ? lower.slice(item.trigger.length)
      : lower;
  };
  let score = 0;
  for (const raw of [item.title, item.label ?? ""]) {
    if (!raw) continue;
    const name = strip(raw).trim();
    if (!name) continue;
    if (name === needle) score = Math.max(score, 4);
    else if (name.startsWith(needle)) score = Math.max(score, 3);
    else if (name.includes(needle)) score = Math.max(score, 2);
  }
  if (score < 2 && (item.keywords ?? []).some((keyword) => keyword.toLowerCase().includes(needle))) {
    score = Math.max(score, 1.5);
  }
  if (score === 0 && (item.description ?? "").toLowerCase().includes(needle)) score = 1;
  return score;
}

/** Filter one source's items with its matcher, rank by relevance and cap each section. */
export function filterMenuItems(
  items: readonly ComposerMenuItem[],
  query: string,
  source?: Pick<ComposerMenuSource, "filter" | "maxPerSection">,
): ComposerMenuItem[] {
  const matcher = source?.filter ?? matchesMenuQuery;
  const limit = Math.max(1, source?.maxPerSection ?? 8);
  const ranked = items
    .map((item, index) => ({ item, index, score: scoreMenuQuery(item, query) }))
    .filter((entry) => matcher(entry.item, query))
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const counts = new Map<string, number>();
  const picked: ComposerMenuItem[] = [];
  for (const { item } of ranked) {
    const section = item.section ?? "";
    const count = counts.get(section) ?? 0;
    if (count >= limit) continue;
    counts.set(section, count + 1);
    picked.push(item);
  }
  return picked;
}

/** Group filtered items by section, preserving first-seen order. */
export function buildMenuSections(items: readonly ComposerMenuItem[], defaultLabel = "Suggestions"): ComposerMenuSection[] {
  const order: string[] = [];
  const grouped = new Map<string, ComposerMenuItem[]>();
  for (const item of items) {
    const label = item.section || defaultLabel;
    let bucket = grouped.get(label);
    if (!bucket) {
      bucket = [];
      grouped.set(label, bucket);
      order.push(label);
    }
    bucket.push(item);
  }
  return order.map((label) => ({ label, items: grouped.get(label) ?? [] }));
}

/**
 * Replace the trigger token with `insertText` and place the caret after it.
 * A single trailing space is appended unless the inserted text already ends
 * in whitespace or `trailingSpace` is false.
 */
export function applyCompletion(
  text: string,
  token: Pick<ComposerTriggerToken, "start" | "end">,
  insertText: string,
  trailingSpace = true,
): { text: string; caret: number } {
  const nextChar = text[token.end];
  const needsSpace = trailingSpace
    && insertText.length > 0
    && !/\s$/.test(insertText)
    && !(nextChar && /\s/.test(nextChar));
  const suffix = needsSpace ? " " : "";
  const replacement = `${insertText}${suffix}`;
  const nextText = `${text.slice(0, token.start)}${replacement}${text.slice(token.end)}`;
  return { text: nextText, caret: token.start + replacement.length };
}

/** Wrap-around highlight movement for a list of `length` items. */
export function moveHighlight(current: number, length: number, delta: number): number {
  if (length <= 0) return 0;
  const value = Number.isFinite(current) ? Math.floor(current) : 0;
  return ((value + delta) % length + length) % length;
}

/** Clamp an index into `[0, max(0, length - 1)]`. */
export function clampHighlight(current: number, length: number): number {
  if (length <= 0) return 0;
  const value = Number.isFinite(current) ? Math.floor(current) : 0;
  return Math.max(0, Math.min(length - 1, value));
}