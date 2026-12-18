// The prefs pane's POST body (openspec: facet-settings-surface D4).
//
// The card moved from FleetsView verbatim; this module carries the one fix the
// move surfaced. `POST /api/harness-prefs` validates the body and the handler
// merges `{ ...cfg, ...value }` — `validateHarnessPrefs` replaces `limits`
// WHOLESALE. A body rebuilt from only the two inputs the UI shows therefore
// dropped the keys it does not show (perHarnessPerHour, perPack — both read by
// `harnessLimitFor`; a lost ceiling is a lost safety bound). The loaded limits
// ride through untouched; only the displayed fields are authored here.

export interface PrefsDraft {
  priority: string;
  models: string;
  limitsPer: string;
  total: string;
  subagents: string;
}

/** "name: value" lines → object. A malformed line is refused in place, never
 *  silently dropped. Locale-neutral: the format hint lives in the localized
 *  label above, so the message must not carry prose in any single language. */
export function parseKvLines(text: string, what: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean)) {
    const i = line.indexOf(":");
    if (i <= 0) throw new Error(`${what}: "${line}"`);
    out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}

/** The body the pane saves. Limits the UI does not display survive; `total`
 *  and `perHarness` are rebuilt from their inputs (an emptied field removes
 *  that bound — the pane never silently keeps a number the user cleared). */
export function buildPrefsBody(loadedLimits: Record<string, unknown> | undefined, draft: PrefsDraft) {
  const models = parseKvLines(draft.models, "models");
  const per = parseKvLines(draft.limitsPer, "limits");
  const limits: Record<string, unknown> = { ...(loadedLimits ?? {}) };
  delete limits.total;
  delete limits.perHarness;
  if (draft.total.trim()) limits.total = Number(draft.total.trim());
  if (Object.keys(per).length) {
    limits.perHarness = Object.fromEntries(Object.entries(per).map(([k, v]) => [k, Number(v)]));
  }
  return {
    priority: draft.priority
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean),
    models,
    limits,
    subagents: draft.subagents,
  };
}
