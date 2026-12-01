# Tasks

## 1. Seed

- [ ] 1.1 Add `knowledge-seed.config.json` (sources, spec list, MOC domains) and a seed script that reads it; verify a missing config fails before any write.
- [ ] 1.2 Run the seed into a copy and verify: ≥50 concepts, ≥100 resolved links, `index.md` covers all, second run zero imports and byte-identical files.
- [ ] 1.3 Add the curated MOC concepts and verify their links open member concepts, with `type: MOC` and provenance.

## 2. Evaluation

- [ ] 2.1 Add `knowledge-eval.fixtures.json` with ≥20 questions and expected ids; verify every expected id exists and an invalid id fails loudly.
- [ ] 2.2 Implement the harness (recall@5, citation hit, trust mix, expansion share, structural recall) over the bundle + rebuilt index; verify two runs produce identical reports.
- [ ] 2.3 Commit `docs/knowledge-baseline.md` with corpus size, question count, metrics, and the exact command; verify rerunning reproduces it.

## 3. Production seed and acceptance

- [ ] 3.1 Seed the production bundle (documented command) and verify counts/links/MOC coverage in the cell.
- [ ] 3.2 Run the harness on a production snapshot and record the report (may differ from the local baseline; both are honest).
- [ ] 3.3 If the baseline reveals a concrete retrieval failure, file it as a follow-up change rather than silently tuning priors.

## Workflow follow-up

- Archive after production verification.
- Next changes already scaffolded: `knowledge-daas-attested`, `knowledge-sharing-acl-public`, `knowledge-authoring-ops`.
