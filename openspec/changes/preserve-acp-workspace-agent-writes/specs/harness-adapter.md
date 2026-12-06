# Delta: harness-adapter

## MODIFIED Requirements

### ACP workspace materialization SHALL preserve agent-authored content

When materializing an ACP-harness workspace (`materializeAcpWorkspace`), the runner SHALL NOT overwrite or delete files that the agent has authored within the workspace. The workspace is both the platform's materialization surface AND the agent's own session cwd.

- The persona SHALL be written into a managed block (`<!-- facet:instructions:<packId>:begin/end -->`) in `CLAUDE.md`, preserving bytes outside the block.
- Skills SHALL be tracked in a platform-owned manifest (`.facet-skills.json` under `.claude/skills/`); only directories listed there SHALL be deleted on re-materialize. Agent-authored skills SHALL survive restarts.
- One-time migration: a `CLAUDE.md` in old shape (whole file = persona, no marker) SHALL be converted to block form on first materialize.