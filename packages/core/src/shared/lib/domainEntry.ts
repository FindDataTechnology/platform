// Domain entry handoff parsing (`?domain=&prompt=&autosend=`). Pure so the
// unit lane can pin the contract without a browser.
export interface DomainEntry {
  domain: string | null;
  prompt: string | null;
  autosend: boolean;
  /** Host-page context from a trial handoff (`ctx=`), shown and clearable. */
  context: string | null;
}

export function parseDomainEntry(search: string): DomainEntry {
  const p = new URLSearchParams(search.startsWith("?") ? search : `?${search}`);
  const domain = (p.get("domain") || "").trim();
  const prompt = p.get("prompt");
  const ctx = (p.get("ctx") || "").trim();
  return {
    domain: domain || null,
    prompt: prompt && prompt.trim() ? prompt : null,
    autosend: p.get("autosend") === "1",
    context: ctx || null,
  };
}
