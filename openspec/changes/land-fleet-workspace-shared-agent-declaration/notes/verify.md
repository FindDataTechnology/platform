# land-fleet-workspace-shared-agent-declaration — Verify

变更: land-fleet-workspace-shared-agent-declaration
基线: aee6e719f3adbc34a358ab47c8a53548e5f45b3b
分支: drive/land-fleet-wor
验证角色: tide-verifier
日期: 2026-12-15

## CI

命令: `gh run list --repo FindDataTechnology/platform --commit aee6e719f3adbc34a358ab47c8a53548e5f45b3b --limit 5 --json headSha,conclusion,status,databaseId`

输出: `[]`

结论: 结构性 no-run（公开仓无 run 对应此 commit）。基线 commit 是内部整合分支的 merge commit，未推公开仓。ci=unknown。

## Acceptance per Scenario

### 1. 声明落到运行域且读回同形

命令: `node --test test/fleet-workspace-on-run-domain.test.mjs`

输出: 9/9 pass
- `fleets.workspace round-trips; legacy NULL row reads null` — createFleet 写 `{root, members}`，getFleet 读回同形
- `provisioning lands the template's workspace on the fleet row` — 模板声明 → fleet row workspace

证据: test/fleet-workspace-on-run-domain.test.mjs:31-43, 63-97

### 2. 从未声明的旧行读回 null

命令: `node --test test/fleet-workspace-on-run-domain.test.mjs`（同上行 1）

输出: `assert.equal(db.getFleet("f_old").workspace, null)` — PASS

证据: test/fleet-workspace-on-run-domain.test.mjs:33-34

### 3. 舰队声明驱动运行时落盘

命令: `node --test test/fleet-workspace-on-run-domain.test.mjs`

输出: `convergence: fleet workspace → descriptor → materialized dataDir is the declared root` — PASS
- descriptor.workspace.shared.root = "/srv/shared"
- materialized dataDir = "/srv/shared"

证据: test/fleet-workspace-on-run-domain.test.mjs:99-127

### 4. agent 级覆盖胜且留痕

命令: `node --test test/fleet-workspace-on-run-domain.test.mjs`（同上，line 129-141）
+ 纯函数探针: `node --input-type=module -e '...'`

探针输出:
```
agent-override: {"shared":{"root":"/srv/agent"},"source":"agent"}
```

descriptor: `workspace.shared.root = "/srv/agent"`, `workspaceSource = "agent"`

证据: test/fleet-workspace-on-run-domain.test.mjs:130-141, lib/agent-serving.js:446-483

### 5. agent 单独声明照旧生效

命令: `node --test test/fleet-workspace-on-run-domain.test.mjs`（line 227-237）

输出: `agent-level declaration alone still drives the disk` — PASS
- solo.workspace.shared.root = "/srv/solo", workspaceSource = "agent"

探针: `node --input-type=module -e '...'` → `agent-alone: {"shared":{"root":"/srv/solo"},"source":"agent"}`

证据: test/fleet-workspace-on-run-domain.test.mjs:227-237

### 6. 未声明不改变行为

命令: `node --test test/fleet-workspace-on-run-domain.test.mjs`（line 144-145）

输出: `none.workspace === undefined` — PASS

探针: `node --input-type=module -e '...'` → `none: null`

证据: test/fleet-workspace-on-run-domain.test.mjs:144-145

## 额外验证

- `openspec validate land-fleet-workspace-shared-agent-declaration --strict` → `Change 'land-fleet-workspace-shared-agent-declaration' is valid` (RC=0)
- `fleet-workspace-roundtrip.test.mjs` → 4/4 pass
- `facet-fleet-from-cast.test.mjs` → 46/46 pass
- `fleet-turn-shared-workspace.test.mjs` → 12/12 pass
- `hosted-workspace.test.mjs` → 10/10 pass
- `agent-runner/test/shared-claim-lifecycle.test.mjs` → 1/1 skipped (fd_workspace_mcp not importable)

## 交付状态

- 实现已在基线 aee6e719f（lib/agent-serving.js 的 resolveSharedWorkspace、workspaceSource 契约名、composeDescriptor 的 sharedWorkspace 分支均已生效）
- 交付提交 df40d3fca 仅含 verify notes（工作树干净，代码 0-diff vs 基线）
- 与基线唯一 diff: 2 个 notes/verify-*.md 文件

## 结论

- Acceptance: 6/6 Scenario 真判点绿
- CI: 结构性 no-run（基线 commit 未推公开仓）
- strict: PASS

CI 结构性 no-run 导致 gate exit 2（unknown），不升级 pass。

verdict: blocked(ci-not-run)