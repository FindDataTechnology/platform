# Design

## Context

See `proposal.md` — Why. The bundle, trust tiers, lint, and retrieval are already in production. The platform runs a single Node process per cell; there is no sandboxed code runner, and the canonical data plane is not reachable from the cheap cluster (verified: `fd-daas-mcp` DNS does not resolve from the platform pod). Therefore this change ships the attested-computation substrate with a closed registry and a real local runtime, and defines the `daas` seam without pretending it works.

## Goals / Non-Goals

- **Goals**: a concept can name a sanctioned computation; a run produces a deterministic receipt; a deterministic attester verifies it; the verdict is audited and visible in the workspace and in retrieval.
- **Non-goals**: arbitrary code/SQL execution, third-party signed attesters, and a live daas connector (a follow-up with credentials and network access).

## Decisions

### D1 — Execution is a closed registry, never page code

`knowledge-attest.js` exports a registry:
- `bundle.concept-count` (no params) → total concepts
- `bundle.type-count` (`type: string`) → count of that type
- `bundle.trust-count` (`trust: enum`) → count at that tier
- `bundle.link-count` (no params) → resolved link count

Each entry declares parameter types. Unknown ids and invalid parameters are rejected before execution. Pages cannot provide SQL, shell, URLs, or JavaScript.

### D2 — Receipts and digests are canonical

A receipt is `{ computation, inputs, result, computed_at }`. The digest is SHA-256 over a canonical JSON form with sorted keys and normalized input order. `computed_at` is part of the receipt but NOT part of the digest, so two runs over an unchanged bundle share a digest.

### D3 — The attester recomputes deterministically

Attestation re-runs the same registry entry with the same normalized inputs and compares digests. No LLM, no sampling. Mismatch is `failed` with a reason; registry/validation errors are `invalid`. A run that cannot execute (`runtime_unavailable`) is neither attested nor failed — it is `unavailable`.

### D4 — Audit ledger is additive

Migration adds `knowledge_attestations(id, concept_id, computation, digest, verdict, reason, computed_at)`. Each run appends a row; the latest by `computed_at` drives the read model. No existing table changes.

### D5 — `daas` is a recognized, unconfigured runtime

`runtime: daas` runs through a connector interface that returns `runtime_unavailable` unless `KNOWLEDGE_DAAS_ENDPOINT` is set and a connector exists. This change does not implement the connector; the seam is explicit so the UI can say why.

### D6 — Retrieval annotates computation hits

`searchConcepts` decorates an `Attested Computation` hit with `attested: <verdict>` and `computedAt` from the latest audit row. Ranking is unchanged; the annotation is advisory like trust.

### D7 — Lint

- `Attested Computation` without `runtime` → error.
- Unknown runtime → warning (it can be a future runtime).
- Unknown computation id → warning.
- Value pages linking to a missing computation → existing unresolved-link warning.

### D8 — Workspace

A computation card appears for `Attested Computation` pages: runtime, computation id, parameter inputs generated from the registry schema, a run button, and the result/verdict/computed time. It fetches the latest audit on open.

## Risks / Trade-offs

- **Toy built-in runtime** → the bundle-stats computations are real but not business data; the value of this change is the mechanism and the daas seam, explicitly stated.
- **Attester equals executor** → recompute in the same process is a consistency check, not an independent witness. A future signed/external attester is the stronger form; the receipt shape is ready for it.
- **Recompute cost** → bundle computations are O(bundle size); bounded by the same walk the importer/lint already does.
- **Verdict staleness** → a page edit after a run does not change the computation receipt; the UI shows `computed_at` so a stale attestation is visible.

## Migration Plan

1. Add the additive `knowledge_attestations` table (no backfill).
2. Ship registry/runtime/lint/UI; computation pages become runnable.
3. Rollback: remove the routes/UI usage; the table is additive and can be dropped.

## Open Questions

- The exact `daas` connector shape (HTTP MCP vs SQL) depends on which endpoint/credentials are approved; the seam is deliberately minimal.
- Whether receipts should be retained forever or pruned; v1 keeps all (small rows).
