# dispatch-in-flight-gate Specification

## Purpose
TBD - created by archiving change harden-tide-runner-lifecycle. Update Purpose after archive.

## Requirements

### Requirement: REPO_IN_FLIGHT SHALL judge uncommitted files, not merely recency
The in-flight guard MUST refuse only when a workspace has BOTH a recent commit AND uncommitted (dirty) files. A clean tree with only a recent commit MUST pass (a freshly set-up worktree is not an active edit). A stale index that falsely reports dirtiness MUST be treated as "cannot judge" (unknown), never a green pass.

#### Scenario: clean recent-commit tree passes
- **WHEN** a worktree has a commit within 120s but zero uncommitted files
- **THEN** dispatch MUST NOT refuse for in-flight (no --allow-in-flight needed)

#### Scenario: genuinely dirty tree is refused
- **WHEN** a worktree has uncommitted files (real edits in progress)
- **THEN** dispatch MUST refuse unless --allow-in-flight

#### Scenario: stale index false-dirty is unknown, not green
- **WHEN** git status reports uncommitted files but the index is stale (a known stale-checkout artifact)
- **THEN** the guard reports "cannot judge" (unknown), not a pass and not a false refusal
