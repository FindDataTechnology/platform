---
lane: fix
---

# Change: shared-claim-d5-derived-unit

## Why

`agent-runner/test/shared-claim-lifecycle.test.mjs`（shared-agent-workspace D5：cell 停机必须释放认领）按「`fd_workspace_mcp` 是否可 import」决定 skip，本机/CI 都没装这个 Python 服务，于是这条从来没跑过。把真实 `fd-workspace-mcp` 装上（`PYTHONPATH=/Users/chengsishi/finddata/fd-workspace-mcp`）真跑，立刻红在 `200 !== 409`：用例拿描述符里写的 `unit: "u-d5"` 去探测，而 runner 的认领键是 `claimUnitFromDescriptor` → `deriveSharedWorkspaceUnit(root)` 由盘根派生的键（这正是「单一裁决点」那次改造的结论）。也就是说**用例断言的对象不是 runner 真正持有的锁**——不是功能坏，是这条断言随改造一起过期了。

## What Changes

- `agent-runner/test/shared-claim-lifecycle.test.mjs`：outsider 探测的 unit 改为 `deriveSharedWorkspaceUnit(root)`（与 runner 同一派生函数、同一个键），描述符仍保留字面 `u-d5` 以证明「派生键优先于描述符标签」。断言本身未削弱：仍是「spawn 后 409 → stopAll 后 200 → 数据不丢」。

## 判据口径（2026-12-31 实测）

- 修前（真实服务）：`✖ D5 … AssertionError: cell holds the unit after spawn / 200 !== 409`
- 修后：`PYTHONPATH=…/fd-workspace-mcp node --test --test-concurrency=1 agent-runner/test/shared-claim-lifecycle.test.mjs` → `tests 1 / pass 1 / fail 0 / skipped 0`
- 全量回归（PG 两组 URL + 真实 workspace 服务）：`agent-runner/test/*.test.mjs` → `tests 268 / pass 268 / fail 0 / skipped 0`

## 已知遗留

- 该用例仍要求本机有 `fd_workspace_mcp`（Python）与 `python3`；无则 skip。已把「跑 agent-runner 全量必须带 `PYTHONPATH=<fd-workspace-mcp>`」写入本 change 的 tasks 备注，未改 skip 条件本身。
