// Domain entry handoff parsing (`?domain=&prompt=&autosend=`). Pure so the
// unit lane can pin the contract without a browser.
export interface DomainEntry {
  domain: string | null;
  prompt: string | null;
  autosend: boolean;
}

export function parseDomainEntry(search: string): DomainEntry {
  const p = new URLSearchParams(search.startsWith("?") ? search : `?${search}`);
  const domain = (p.get("domain") || "").trim();
  const prompt = p.get("prompt");
  return {
    domain: domain || null,
    prompt: prompt && prompt.trim() ? prompt : null,
    autosend: p.get("autosend") === "1",
  };
}
