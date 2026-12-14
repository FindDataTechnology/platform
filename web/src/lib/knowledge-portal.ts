// Pure bits of the knowledge portal, kept out of the component so the rules
// that matter are unit-tested without a React renderer (the house pattern:
// test-knowledge-bulk alongside knowledge-bulk.ts).
//
// Two rules here, both stated in the change/spec rather than invented:
//   · tabFromQuery — the page hosts three sibling surfaces behind one route;
//     the tab must survive refresh and deep links, and a deep link into a
//     specific document wins over a tab.
//   · feedKeyVisible — a feed key is shown exactly once (on the create or
//     rotate response). After that the row only says "issued"; the panel must
//     never render a key it did not just receive.

export type KnowledgeTab = "docs" | "pages" | "portal";

/** Resolve the active tab from the URL. A `?doc=` deep link forces docs; else
 * `?page=` or `?tab=pages` selects pages, `?tab=portal` selects portal, and
 * anything else falls back to docs (the pre-change default). */
export function tabFromQuery(params: {
  doc?: string | null;
  page?: string | null;
  tab?: string | null;
}): KnowledgeTab {
  if (params.doc) return "docs";
  if (params.page || params.tab === "pages") return "pages";
  if (params.tab === "portal") return "portal";
  return "docs";
}

/** The key for a feed row is shown only when it came from the create/rotate
 * response just now — never from a list fetch. `issuedKeyId` is the id the
 * panel currently holds a freshly-minted key for; `key` is that key. */
export function feedKeyVisible(
  row: { id: string },
  issued: { id: string; key: string } | null,
): string | null {
  if (!issued || !issued.key) return null;
  return issued.id === row.id ? issued.key : null;
}
