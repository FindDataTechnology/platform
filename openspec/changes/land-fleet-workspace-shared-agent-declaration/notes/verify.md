# verify — land-fleet-workspace-shared-agent-declaration

## CI

```
gh run list --repo FindDataTechnology/platform --commit 668722f85a47a649bbd91daece530c9833723a9b --limit 5 --json headSha,conclusion,status,databaseId
→ []  (no CI run for this commit)
```

No CI run exists for baseline commit `668722f85a47a649bbd91daece530c9833723a9b` nor for branch `drive/land-fleet-wor`. The repo's CI is active (recent runs on `4b23e297` show success), but this commit has not been pushed to a CI-triggering ref.

**Verdict: CI **unknown** (no run triggered). This is a genuine gap — the code change (lib/agent-serving.js) has not been through CI.

## Acceptance (Scenarios)

### Requirement 1: 舰队级共享盘声明在运行域同形可读

**Scenario: 声明落到运行域且读回同形** — PASS
```
test/fleet-workspace-on-run-domain.test.mjs:31-43
```
`fleets.workspace` round-trips: `{root, members}` stored and read back same shape, no `tenant`/`unit` invented.

**Scenario: 从未声明的旧行读回 null** — PASS
```
test/fleet-workspace-on-run-domain.test.mjs:33-34
```
Legacy fleet row returns `workspace === null`, not `{}`.

### Requirement 2: 舰队声明必须被组合环消费为共享盘参数

**Scenario: 舰队声明驱动运行时落盘** — PASS
```
test/fleet-workspace-on-run-domain.test.mjs:99-127
```
Fleet workspace → `composeDescriptor` → `descriptor.workspace.shared.root` = declared root → `materializeAgentHome` dataDir = declared root.

**Scenario: agent 级覆盖胜且留痕** — PASS
```
test/fleet-workspace-on-run-domain.test.mjs:129-141
```
Agent-level declaration wins, `workspaceSource` = "agent".

**Scenario: agent 单独声明照旧生效** — PASS
```
test/fleet-workspace-on-run-domain.test.mjs:227-237
```
Agent-level declaration alone drives the shared disk without fleet declaration.

**Scenario: 未声明不改变行为** — PASS
```
test/fleet-workspace-on-run-domain.test.mjs:144-145
```
No declaration → `descriptor.workspace === undefined`, legacy shape preserved.

### Pure function probe (resolveSharedWorkspace)

```bash
node --input-type=module -e 'import { resolveSharedWorkspace } from "./lib/agent-serving.js"; ...'
fleet-only:    {"shared":{"root":"/srv/shared","tenant":"owner@example.com","unit":"fl-1"},"source":"fleet"}
agent-override: {"shared":{"root":"/agent-only","tenant":"x","unit":"y"},"source":"agent"}
agent-alone:   {"shared":{"root":"/agent-only"},"source":"agent"}
nothing:       null
```

All 4 scenarios match spec: fleet-only → `workspaceSource:"fleet"`, agent override → `"agent"`, agent alone → `"agent"`, nothing → `descriptor.workspace === undefined`.

### Tests

```bash
node --test test/fleet-workspace-on-run-domain.test.mjs
→ 9/9 pass, 0 fail
```

### Openspec

```bash
openspec validate land-fleet-workspace-shared-agent-declaration --strict
→ Change 'land-fleet-workspace-shared-agent-declaration' is valid
```

Delta: 2 Requirements, 6 Scenarios (grep-confirmed).

## Task Status

| Task | Status | Evidence |
|------|--------|----------|
| 1.1 Delta | [x] done | validate --strict pass; 2 req / 6 scenarios |
| 1.2 Archive | [ ] pending | `openspec archive` not yet run (archive round) |
| 1.3 Code alignment | [x] done | 9/9 tests pass; resolveSharedWorkspace probe pass |
| 2.1 Strict validate | [x] done | `Change ... is valid` |
| 2.2 Real-runtime convergence | BLOCKED | No real runner / `/srv/shared` / workspace service in this environment |

## Overall

- **CI**: unknown — no run for this commit (genuine gap, not a failure)
- **Acceptance**: pass (all 6 scenarios judged against real code)
- **Openspec**: pass
- **Code**: resolveSharedWorkspace() pure function + composeDescriptor integration verified
- **Gate exit code**: 2 (unknown) — CI not triggered for this commit

## Notes for steward

- CI must be triggered (push to a CI-triggering ref) before this card can be admitted.
- Task 1.2 (archive delta) is still open — not implementer's job.
- Task 2.2 is BLOCKED(needs-environment); real-runtime convergence verification requires a runner with `/srv/shared` and workspace service.