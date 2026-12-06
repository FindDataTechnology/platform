// Prompt-template placeholder gate (fix-cron-prompt-placeholder-validation).
//
// The runtime expands prompt templates strictly: dsh 0.2.2 registers only
// `provider`/`model` as prompt variables, and fleet turns add `fleetContext` /
// `fleetEdgeContext` at the engine's pre-turn seam (cron.js composeFleetPrompt).
// Any other `{{…}}` reaches prompt assembly verbatim and fails the WHOLE turn
// with "malformed prompt variable reference" — deterministically, every fire
// (live: 25 consecutive failures since 2026-11-17 on `{{PACK_ID:…}}`), and the
// failure text then rides hand-off/fanout into downstream prompts.
//
// Zero imports on purpose: server/fleet-template.js runs in the GATEWAY process
// too and must not pull the task-engine module graph along.

export const PROMPT_VARIABLES = ["provider", "model", "fleetContext", "fleetEdgeContext"];

const PLACEHOLDER_RE = /\{\{([^{}]*)\}\}/g;

// Every `{{…}}` whose inner name the runtime does not know, in source order.
export function unknownPromptPlaceholders(prompt) {
  if (typeof prompt !== "string") return [];
  const bad = [];
  for (const m of prompt.matchAll(PLACEHOLDER_RE)) {
    if (!PROMPT_VARIABLES.includes(m[1])) bad.push(m[0]);
  }
  return bad;
}

// Throws naming each unknown placeholder — the write faces map this to a 400.
export function assertPromptPlaceholders(prompt) {
  const bad = unknownPromptPlaceholders(prompt);
  if (!bad.length) return;
  const named = [...new Set(bad)].map((p) => `"${p}"`).join(", ");
  throw new Error(
    `prompt contains unknown placeholder${bad.length > 1 ? "s" : ""} ${named} — the runtime only expands ${PROMPT_VARIABLES.map((v) => `{{${v}}}`).join(", ")}; remove it or escape it literally`,
  );
}

// Literal escape for untrusted text relayed INTO a prompt (upstream failure
// text on hand-off/fanout, inbound webhook bodies): breaks `{{`/`}}` pairing so
// the runtime never sees a variable reference, without dropping the words.
export function escapePromptPlaceholders(text) {
  return typeof text === "string" ? text.replace(/\{\{/g, "{ {").replace(/\}\}/g, "} }") : text;
}
