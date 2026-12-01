// ── Steward business profile: pure merge core (optimize-steward-default-agent 2.2/2.3) ──
//
// The steward's memory of "your business" is NOT the onboarding intent profile
// (that one is a closed shape and drops unknown fields on read). It is its own
// bounded key/value document, seeded for display from the intent profile's
// roles/note but extended here with goals / constraints / pains / assets that
// the user states in conversation.
//
// Everything here is pure and honest: dedup by normalized text, cap every list
// so a chatty session cannot balloon the store, and never invent a value. The
// route (server/routes/steward.js) owns persistence; this owns the shape.

export const LIST_CAP = 20;
export const ITEM_CAP = 240;

const LIST_FIELDS = ["goals", "constraints", "pains", "assets"];

function norm(s) {
  return String(s ?? "").trim().replace(/\s+/g, " ").slice(0, ITEM_CAP);
}

function mergeList(prev, incoming) {
  const out = [];
  const seen = new Set();
  for (const raw of [...(prev ?? []), ...(incoming ?? [])]) {
    const v = norm(raw);
    if (!v) continue;
    const key = v.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  // Keep the most recent LIST_CAP items (tail), so fresh intent survives a cap.
  return out.slice(-LIST_CAP);
}

// Merge a patch into an existing profile. Arrays are joined + deduped + capped;
// `note` is replaced when provided (it is the "current situation" line). The
// result always carries all list fields. Returns { profile, changed } so the
// caller can report honestly whether anything moved.
export function mergeBusinessProfile(existing = {}, patch = {}) {
  const profile = {
    goals: mergeList(existing.goals, patch.goals),
    constraints: mergeList(existing.constraints, patch.constraints),
    pains: mergeList(existing.pains, patch.pains),
    assets: mergeList(existing.assets, patch.assets),
    note: patch.note != null ? norm(patch.note) : norm(existing.note),
  };
  const changed =
    JSON.stringify(profile) !== JSON.stringify({
      goals: existing.goals ?? [],
      constraints: existing.constraints ?? [],
      pains: existing.pains ?? [],
      assets: existing.assets ?? [],
      note: existing.note ?? "",
    });
  return { profile, changed };
}

// A single line for the steward to state what it currently remembers, marking
// empty fields honestly instead of implying it knows.
export function summarizeProfile(profile = {}) {
  const n = (k) => (Array.isArray(profile[k]) ? profile[k].length : 0);
  const missing = LIST_FIELDS.filter((k) => n(k) === 0);
  return {
    counts: Object.fromEntries(LIST_FIELDS.map((k) => [k, n(k)])),
    missing, // 未采集 — the steward must say so, never invent
    note: typeof profile.note === "string" ? profile.note : "",
  };
}

// Fold the onboarding intent profile AND what the steward remembered in chat
// (steward_remember → business memory) into the coarse shape the weekly sweep's
// market matching consumes. This closes the "越用越熟 → 周扫" loop: remembered
// goals/constraints/pains now feed matching, not just the one-shot questionnaire.
// Pure. Returns { roles, note }.
export function mergeProfileForMatching({ intent = {}, memory = {} } = {}) {
  const arr = (v) => (Array.isArray(v) ? v : []);
  const text = [
    typeof intent.note === "string" ? intent.note : "",
    typeof memory.note === "string" ? memory.note : "",
    ...arr(memory.goals),
    ...arr(memory.constraints),
    ...arr(memory.pains),
  ]
    .map((s) => String(s).trim())
    .filter(Boolean)
    .join(" ");
  return { roles: arr(intent.roles), note: text };
}

