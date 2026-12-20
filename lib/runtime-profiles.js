// ── Runtime profile tier table loader (openspec: runtime-profile-tier) ────────
//
// One row per named runtime tier (lib/runtime-profiles.json). The table is the
// single source for the four reduction knobs (composition / toolFace /
// mcpStartup / subagents); materialization, the publish gate and the read face
// all read it through these helpers rather than re-declaring constants.
//
// Same shape discipline as lib/harness-catalog.js: plain ESM read + parse at
// import time (no JSON import attributes at every call site), pure functions,
// `validateTierTable` returns a problem list instead of throwing.

import { readFileSync } from "node:fs";

export const RUNTIME_PROFILES_PATH = new URL("./runtime-profiles.json", import.meta.url);
export const RUNTIME_PROFILE_TABLE = JSON.parse(readFileSync(RUNTIME_PROFILES_PATH, "utf8"));
export const TIERS = Array.isArray(RUNTIME_PROFILE_TABLE.tiers) ? RUNTIME_PROFILE_TABLE.tiers : [];

// The four reduction knobs a tier can declare. The harness-side subset lives
// in lib/harness-catalog.json `execute.runtimeKnobs`; this is the closed knob
// vocabulary both tables share.
export const RUNTIME_KNOBS = Object.freeze(["composition", "toolFace", "mcpStartup", "subagents"]);

export const COMPOSITION_MODES = Object.freeze(RUNTIME_PROFILE_TABLE.compositionModes ?? ["standard", "minimal"]);
export const TOOL_FACES = Object.freeze(RUNTIME_PROFILE_TABLE.toolFaces ?? ["full", "chat"]);
export const MCP_STARTUPS = Object.freeze(RUNTIME_PROFILE_TABLE.mcpStartups ?? ["all", "core"]);
export const MAX_SUBAGENT_SLOTS = Number(RUNTIME_PROFILE_TABLE.maxSubagentSlots) || 8;

const BY_ID = new Map(TIERS.map((t) => [t.id, t]));

/** Canonical tier id lookup; unknown / absent → null (no silent fallback here). */
export function getTier(id) {
  const key = String(id ?? "");
  return BY_ID.has(key) ? BY_ID.get(key) : null;
}

/** Declared tier ids, in table order. */
export function tierIds() {
  return TIERS.map((t) => t.id);
}

/** True when the name is a registered tier. */
export function isKnownTier(id) {
  return BY_ID.has(String(id ?? ""));
}

/**
 * Normalize the `subagents` field of one tier. v1 accepts an integer
 * shorthand (`subagents: N` = default persona, parent model) or the object
 * `{ max, models }`; `models: []` means "follow the parent model".
 * Returns `{ max: number, models: string[] }` or null when the tier is unknown.
 */
export function resolveSubagents(tier) {
  const t = typeof tier === "string" ? getTier(tier) : tier;
  if (!t) return null;
  const raw = t.subagents;
  if (typeof raw === "number" && Number.isSafeInteger(raw)) {
    return { max: raw, models: [] };
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return { max: Number(raw.max) || 0, models: Array.isArray(raw.models) ? raw.models.filter((m) => typeof m === "string" && m) : [] };
  }
  return { max: 0, models: [] };
}

/** The standard tier's subagent slot — the upstream default this change preserves byte-identically. */
export function standardSubagentSlots() {
  const std = BY_ID.get("standard");
  return std ? resolveSubagents(std)?.max ?? 0 : 0;
}

/**
 * Validate the tier table without throwing; returns a list of problems.
 * Pure: pass an in-memory draft to validate a candidate table before persisting.
 */
export function validateTierTable(table = RUNTIME_PROFILE_TABLE) {
  const errors = [];
  const tiers = Array.isArray(table?.tiers) ? table.tiers : null;
  if (!tiers) {
    errors.push("runtime-profiles table has no `tiers` array");
    return errors;
  }
  const seenIds = new Set();
  let hasStandard = false;
  for (const tier of tiers) {
    if (!tier || typeof tier !== "object" || Array.isArray(tier)) {
      errors.push("a tier entry must be an object");
      continue;
    }
    const id = typeof tier.id === "string" && tier.id.trim() ? tier.id : null;
    if (!id) {
      errors.push("a tier has no non-empty `id`");
      continue;
    }
    if (seenIds.has(id)) errors.push(`duplicate tier id '${id}'`);
    seenIds.add(id);
    if (id === "standard") hasStandard = true;

    if (typeof tier.name !== "string" || !tier.name.trim()) errors.push(`'${id}'.name must be a non-empty string`);
    if (typeof tier.description !== "string" || !tier.description.trim()) errors.push(`'${id}'.description must be a non-empty string`);
    if (!COMPOSITION_MODES.includes(tier.composition)) {
      errors.push(`'${id}'.composition must be one of ${COMPOSITION_MODES.join("|")} (got ${JSON.stringify(tier.composition)})`);
    }
    if (!TOOL_FACES.includes(tier.toolFace)) {
      errors.push(`'${id}'.toolFace must be one of ${TOOL_FACES.join("|")} (got ${JSON.stringify(tier.toolFace)})`);
    }
    if (!MCP_STARTUPS.includes(tier.mcpStartup)) {
      errors.push(`'${id}'.mcpStartup must be one of ${MCP_STARTUPS.join("|")} (got ${JSON.stringify(tier.mcpStartup)})`);
    }

    const sub = tier.subagents;
    const subIsObject = sub && typeof sub === "object" && !Array.isArray(sub);
    const subMax = subIsObject ? sub.max : typeof sub === "number" ? sub : undefined;
    if (subMax === undefined || !Number.isSafeInteger(subMax) || subMax < 0 || subMax > MAX_SUBAGENT_SLOTS) {
      errors.push(`'${id}'.subagents.max must be a safe integer in 0..${MAX_SUBAGENT_SLOTS} (got ${JSON.stringify(subMax)})`);
    }
    const subModels = subIsObject ? sub.models : undefined;
    if (subModels !== undefined) {
      if (!Array.isArray(subModels) || subModels.some((m) => typeof m !== "string" || !m.trim())) {
        errors.push(`'${id}'.subagents.models must be an array of non-empty model id strings`);
      }
    }

    if (tier.composition === "minimal") {
      const disabled = tier.compositionDisabledRows;
      if (!Array.isArray(disabled) || disabled.length === 0) {
        errors.push(`'${id}'.composition is minimal but declares no ` + "`compositionDisabledRows` disable list");
      } else if (disabled.some((r) => typeof r !== "string" || !r.trim())) {
        errors.push(`'${id}'.compositionDisabledRows entries must be non-empty row id strings`);
      }
    } else if (Array.isArray(tier.compositionDisabledRows) && tier.compositionDisabledRows.length > 0) {
      errors.push(`'${id}'.composition is standard and must not carry a ` + "`compositionDisabledRows` disable list");
    }
  }
  if (!hasStandard) errors.push("the table must declare a `standard` tier");
  return errors;
}
