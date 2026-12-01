# Design

## Context

See `proposal.md` — Why. The platform already proxies memory reads with a person token (`server/routes/memory.js`) and the memory MCP server exposes `memory_read_page` over streamable HTTP. The knowledge store dedupes nothing by source today; this change adds idempotency keyed on a `memory:` resource.

## Decisions

### D1 — Read through MCP with the caller's person token

The platform opens a short-lived MCP client to `${cfg.url}/mcp`, sends `memory_read_page` with the caller's path, and closes it. No new fd-memory REST endpoint and no service token widening: the existing person identity and grants decide what is readable.

Alternative: add a REST `/pages/read` to fd-memory. Rejected for this iteration — it would require a separate fd-memory release for a read the MCP face already offers.

### D2 — Path is the memory-relative path from the panel

The panel's `path` is the wiki-relative page path. The promoted concept's source resource is `memory:<path>`; no project field is stored separately because the path already begins with the project segment.

### D3 — Type maps by memory type

`note` → `Note`; `fact`/`experience`/`reference` → `Reference`; anything else → `Note`. The mapping is one function so the UI and tests agree.

### D4 — Idempotency is source-resource lookup

Before writing, scan concepts for `sources[].resource === memory:<path>`. If found and content is unchanged, return it without touching the file (byte-identical). If content changed, rewrite the same id and refresh `generated.at`.

### D5 — Review entry is by generation actor

Promoted concepts use `generated.by = agent:yongyi-promotion/1` and no `verified`. The existing trust/review rules therefore put them in the queue and review-age debt; no new review state is invented.

### D6 — Errors never invent content

`forbidden_project` and `not_found` both map to a 404 not-found (no existence leak). A memory-service failure is 503. In both cases nothing is written.

## Risks / Trade-offs

- **MCP client per promotion** → a short handshake cost per action; acceptable for a human gesture, and no session state to leak.
- **Promoting a huge page** → `memory_read_page` is byte-bounded; a truncated page would produce a partial concept. The response carries `truncated`; v1 surfaces an error instead of writing a partial page.
- **Dedupe scan is O(bundle)** → bounded by the same walk the lint uses; acceptable at current bundle sizes.
- **Memory path drift** → if a page moves, a second promotion creates a new concept; the old one remains with its source. This is visible, not silent.

## Open Questions

- Whether to expose promotion for shared/deployment scopes later; v1 is owner-only through the person token.
