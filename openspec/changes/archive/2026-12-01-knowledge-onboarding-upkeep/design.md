# Design

## Context

See `proposal.md` — Why. Constraints that shape this iteration:

- The knowledge bundle is per-cell data under `PLATFORM_DATA_DIR/knowledge/`; a hosted cell runs with a per-user writable data dir while `/app` is read-only.
- The existing lint engine is deterministic and already exposes the rules the digest needs; the import CLI is idempotent but currently imports every reachable Markdown file.
- The workspace is React with `@xyflow/react` already installed; the server is a single process with an existing scheduler (`server/cron.js`) and alert webhook convention.
- `index.md` is already reserved by the OKF consumer rules and skipped by the current walker.

## Goals / Non-Goals

- **Goals**: put curated real content into the bundle; make it navigable through a generated map and a graph; make renaming safe; make decay visible weekly without a human opening the health view.
- **Non-goals**: Attested Computation, 永忆 promotion, shared/team bundle topology, export/publish. No new store or index shape.

## Decisions

### D1 — Curation is an explicit source set plus an explicit spec list

The importer accepts a repo root and a configuration of sources: `docs/`, `docs/adr/`, `CONTEXT.md`, and a list of spec capability paths. It refuses to walk `openspec/specs` wholesale by default; a caller who wants more names it. The run reports skipped candidates with reasons.

Alternative: import everything under `docs/` and `openspec/specs`. Rejected — 500+ spec pages would bury the useful material and turn the graph into noise.

### D2 — `index.md` is generated, deterministic, and replaced wholesale

A pure generator groups concepts by space then `type`, emits links to every concept, and writes `index.md` atomically. The output depends only on sorted concept ids/titles/types, so two runs are byte-identical. Authors who need commentary use a non-reserved concept (e.g. `maps/overview`) which can link further. Regeneration overwrites `index.md`.

### D3 — Rename is a store operation with a full link rewrite

`renameConcept(oldId, newId, { keepStub })`:
1. resolves both paths inside the bundle; refuses if the target exists;
2. reads every concept, rewrites Markdown links whose resolved concept id is the old id (preserving text, anchors, and external targets);
3. moves the file, writes the rewritten concepts, and optionally writes a deprecated stub at the old id;
4. rebuilds the index once.

Because all writes are synchronous and serialized in one process, readers never see a half-renamed bundle between tool calls. The old-id stub uses the existing `status: deprecated` + `superseded_by` semantics, so stored references still resolve.

### D4 — Graph view reads the existing link index, with a list fallback

The graph is a projection of `knowledge_links` (or the parsed bundle) into nodes/edges, rendered with `@xyflow/react`. It is read-only; selecting a node calls the existing open path. If the graph component fails or the edge count exceeds a documented bound, the workspace shows the list and an explanation.

### D5 — Digest runs inside the cell, on the existing scheduler, with a run ledger

The digest belongs to the owner's bundle, so it must run where that bundle lives — inside the cell, not on the host. A scheduled task in `server/cron.js` invokes the lint + review-age computation and records a row in a new additive `knowledge_digests` table (`ran_at`, `ok`, `delivered`, `summary_json`). "New since last run" compares against the last `ok=1` row. An overlap guard skips a run while one is in flight.

Delivery uses the existing Mattermost webhook env. Missing config or a failed POST records `delivered=0` and logs a degraded report; the run is never marked delivered without a successful POST.

Alternative: a Kubernetes CronJob on the host. Rejected — host cannot see per-cell bundles, and a cell-local schedule is where the data is.

### D6 — Review-age is a lint-adjacent rule, not a new engine

`knowledge-lint.js` gains a `review-age` computation parameterized by threshold days: an agent-generated concept with no current `human:` verification and `generated.at` older than the threshold is review debt. The digest consumes the lint result and adds the since-last-run diff; the lint CLI keeps its exit-code contract.

### D7 — House types grow by need, not by taxonomy

Add `Runbook` (operational guides) and `Index` (author map pages) to the house set. Imported unknown types stay tolerated. The type field remains open per OKF.

## Risks / Trade-offs

- **Import noise** → curated set + explicit spec list + a report of skipped files; the map and graph make volume visible before it is accepted.
- **Rename corrupts links** → rewrite is derived from the same link resolver the index uses; tests cover anchors, external links, image links, and the old-id stub.
- **Digest double-run or false "new"** → run ledger keyed on last successful run + overlap guard.
- **Cell schedule not running when the cell is dormant** → the digest runs on the next cell activity; the digest reports the last successful time, so a stale schedule is visible rather than hidden.
- **Graph performance** → documented edge bound; fall back to list.
- **Read-only `/app` during import** → the CLI writes only to the configured bundle under the data dir; source docs are read from `/app` without modifying it.

## Migration Plan

1. Add the additive `knowledge_digests` table (no backfill).
2. Ship the importer with curation off by default; run it manually against the chosen repo with an explicit source list.
3. Generate `index.md` and verify lint errors stay at zero.
4. Enable the weekly schedule in the target cell; verify one digest reaches the alert channel.
5. Rollback: disable the schedule and delete `index.md`; imported concepts can be removed with the same source-provenance query. Rename/stub behavior is reversible by renaming back.

## Open Questions

- Where the curated spec list lives (env var vs a small repo file) — both work; the task can start with an explicit CLI argument and add a config file only if dogfood asks for it.
- Whether the graph should include `Source` concepts by default or hide them behind a toggle; decide after the first real bundle is imported.
