# Proposal

## Why

Agent memory (永忆) captures what a deployment learned — notes, facts, experiences — but it stays inside the agent's memory scope. The knowledge wiki is where human-reviewed, durable team knowledge lives. Today nothing connects them: an operator who sees a useful memory entry must copy it by hand, and the copy loses provenance.

This change adds a one-action promotion path: a memory page becomes a draft knowledge concept with `sources[].resource = memory:<project>/<path>`, entering the existing human-review queue. It does not merge the two stores; it makes the crossing explicit and auditable.

## What Changes

- **Promote from the memory panel**: each L1/L2 memory entry gains a "晋升为知识页" action. The platform reads the page content through the existing person-token memory seam, creates a knowledge concept as a draft, and returns the new concept.
- **Type mapping**: `note` → `Note`, `fact`/`experience` → `Reference` (fact-shaped), with the memory title as the concept title.
- **Provenance**: the concept carries `sources: [{ id, resource: "memory:<project>/<path>", title }]`; the body includes a short source line. No memory body is copied into a second store — the concept body is the promoted text.
- **Review discipline**: promoted pages carry `generated.by: agent:yongyi-promotion/1` and no verification, so they appear in the review queue and decay rules like any agent-derived page.
- **Idempotency**: promoting the same memory page twice returns the existing concept (matched by source resource) instead of creating duplicates; a changed memory body updates the concept in place and resets `generated.at`.
- **Degrade-open**: when the memory service is unavailable, the action reports a specific error; the rest of the panel still works.

## Capabilities

### New Capabilities
- `memory-knowledge-promotion`: the read-promote path, provenance, type mapping, idempotency, and review entry.

### Modified Capabilities
- `memory-portal-ui`: the memory list offers a promotion action with its result/error states.
- `knowledge-wiki`: `memory:` is an accepted source resource for promoted concepts.

## Impact

- **Code**: new `memory-promote.js` (read + map + idempotent write), `server/routes/memory.js` promotion endpoint, `web/src/pages/MemoryPage.tsx` action, `packages/core/src/api/memory.ts`.
- **Dependencies**: none new; reuses the existing yongyi person token and `@finddatatechnology/yongyi-client`.
- **Data**: no new tables; writes a Markdown concept into the knowledge bundle.
- **Out of scope**: automatic/batch promotion, promotion from deployment scopes the caller cannot read, and writing back to memory.
