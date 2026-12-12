// Shared selection validation for the run-domain client.
//
// Pure validation of anchored selections (plannotator model) before folding
// them into a decision note. Moved out of the run-domain client so there is
// exactly one copy (unify-facet-run-domain-clients): both the client and the
// routing plane import this, none of them inline it.

export function validateSelections(selections, { maxBytes = 2000 } = {}) {
  if (selections === undefined || selections === null) return { ok: true, selections: [] };
  if (!Array.isArray(selections)) return { ok: false, error: "selections must be an array" };
  const out = [];
  let bytes = 0;
  for (const s of selections) {
    if (!s || typeof s !== "object") return { ok: false, error: "each selection must be an object" };
    const quote = typeof s.quote === "string" ? s.quote.trim() : "";
    if (!quote) return { ok: false, error: "a selection needs the quoted text — 原文已变更" };
    const comment = typeof s.comment === "string" ? s.comment.trim() : "";
    const item = { quote: quote.slice(0, 200), comment: comment.slice(0, 300) };
    bytes += item.quote.length + item.comment.length;
    if (bytes > maxBytes) return { ok: false, error: "selections exceed the size cap — trim the batch", cap: maxBytes };
    out.push(item);
  }
  return { ok: true, selections: out };
}