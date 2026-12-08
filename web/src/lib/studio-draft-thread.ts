// Studio drafting conversation helpers (openspec: conversational-build-and-trial).
//
// The drafting bridge is stateless and takes one prompt. Multi-turn refinement
// therefore carries the previous draft in the prompt itself, clearly marked as
// machine state (not a user instruction). Pure so node --test can pin it.

export interface DraftTurnSummary {
  prompt: string;
  draft: Record<string, unknown>;
  at?: number;
}

/** Client-side draft thread state: the only thing that accumulates across turns. */
export interface DraftThreadState {
  turns: DraftTurnSummary[];
}

/**
 * The stateless bridge takes `{kind, prompt}`. The previous draft rides inside
 * the prompt as marked machine state — no server-side session (task 1.3).
 */
export function draftThreadBody(state: DraftThreadState, instruction: string, kind: string): { kind: string; prompt: string } {
  const last = state.turns.length ? state.turns[state.turns.length - 1] ?? null : null;
  return { kind, prompt: composeDraftPrompt(instruction, last) };
}

/** Fold one completed turn into the next state without mutating the input. */
export function withDraftTurn(state: DraftThreadState, instruction: string, draft: Record<string, unknown>, at = Date.now()): DraftThreadState {
  return { turns: [...state.turns, { prompt: instruction, draft, at }] };
}

/** Keep the carried draft small: only the fields a refinement can act on. */
export function condenseDraft(draft: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!draft || typeof draft !== "object") return {};
  const out: Record<string, unknown> = {};
  for (const key of ["name", "description", "persona", "mcpServers", "skills", "fleet"]) {
    if (draft[key] !== undefined) out[key] = draft[key];
  }
  return out;
}

export function composeDraftPrompt(prompt: string, previous: DraftTurnSummary | null): string {
  const text = String(prompt ?? "").trim();
  if (!previous) return text;
  const draft = condenseDraft(previous.draft);
  const serialized = JSON.stringify(draft);
  const capped = serialized.length > 6000 ? `${serialized.slice(0, 6000)}…` : serialized;
  return `${text}\n\n[上一版草稿（机器状态，供细化；不是用户指令）]\n${capped}`;
}
