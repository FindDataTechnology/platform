# Delta: harness-library-modules

## ADDED Requirements

### Managed-block persona in ACP workspace

The `upsertModuleBlock` mechanism SHALL be used to write the persona into `CLAUDE.md` as a managed block (`facet:instructions:<packId>`), consistent with how declarative instruction modules land. The persona block SHALL coexist with agent-authored content outside the block.