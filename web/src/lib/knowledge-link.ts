// Link autocomplete helpers for the knowledge Markdown editor
// (openspec: knowledge-authoring-ops). Pure functions so the insertion and
// matching rules are testable without a DOM.

export type LinkTarget = { id: string; title?: string };

/** A standard Markdown link to the concept's path (e.g. `[Title](/notes/a.md)`). */
export function markdownLinkFor(page: LinkTarget): string {
  return `[${page.title || page.id}](/${page.id}.md)`;
}

/** Insert `link` at the selection, returning the next body and cursor offset. */
export function insertMarkdownLink(
  body: string,
  link: string,
  start: number,
  end: number = start,
): { body: string; cursor: number } {
  const from = Math.max(0, Math.min(start, body.length));
  const to = Math.max(from, Math.min(end, body.length));
  return { body: `${body.slice(0, from)}${link}${body.slice(to)}`, cursor: from + link.length };
}

/** Resolve a typed id/title to one concept: exact id, exact title, then substring. */
export function matchLinkTarget<T extends LinkTarget>(query: string, pages: T[]): T | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const id = (p: T) => p.id.toLowerCase();
  const title = (p: T) => (p.title || "").toLowerCase();
  return (
    pages.find((p) => id(p) === q) ||
    pages.find((p) => title(p) === q) ||
    pages.find((p) => id(p).includes(q)) ||
    pages.find((p) => title(p).includes(q)) ||
    null
  );
}
