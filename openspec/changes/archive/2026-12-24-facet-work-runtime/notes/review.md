verdict: pass

# Review: facet-work-runtime (wave backlog-1798029892475-f9aqht)

- Branch: `drive/facet-work-runtime` @ `6b655bc84c`（实现提交；本轮复核提交仅动 notes / index.d.ts / tasks.md）
- Baseline: `8af586ecb7`（第 4 轮 review 判 fail 的 sha）
- Verdict: **pass**
- 说明：本轮复核由主会话（审核岗）直接执行——第 5 轮派出的 codex-acp reviewer worker 在 8GB 机器上因内存耗尽于 573s 静默死亡，未能产出判词。

## What changed since round 4 (`git diff --stat 8af586ecb7 6b655bc84c`)

- `packages/facet-kernel/src/work.js`（+35）
  - `executeDue` 的 deferred 分支：落库 `leaseHolder: null`、`leaseExpiresAt = max(lease.lease.expiresAt, now + deadline.seconds_max*1000)`（无 deadline 用 `now + taskTtlMs`）——是真实的未来到期时间，不再写 `null`。
  - `update()`：新增 terminal 守卫（`abandoned && nextAt == null` / `not_executed` / `nextAt == null && (committed || predicate_failed)`）——只替换 card / acceptance / cadence，不重写 `nextAt`。
- 验收：`deferred-lease-release.mjs` 改写（合并第 3 轮 #2 与第 4 轮 #1）、新增 `deferred-stuck-recovery.mjs`、新增 `abandoned-update-negative.mjs`；`tasks.yaml` 1.1 acceptance 扩为 7 条。
- `test/facet-work-session-executor.test.mjs`（+67）。
- 本轮（审核岗）补齐 should-fix：#3 `packages/facet-kernel/src/index.d.ts` 增 `createSessionHarnessExecutor` 声明；#4 `tasks.md` 计数改正（36 tests = session-executor 19 + engine 17；含 work-commands 共 49）并记入 rework 状态。

## Round-4 must-fix 复验

### #1 deferred 后永不 complete → 永久 working（已修）
- 代码：`work.js:1313-1328` `recoveryExpiresAt = Math.max(lease.lease.expiresAt, deadlineMs)`，并在 working patch 里写入 `leaseExpiresAt: recoveryExpiresAt`。
- 复验（rc=0）：`node openspec/changes/facet-work-runtime/acceptance/deferred-lease-release.mjs`、`node openspec/changes/facet-work-runtime/acceptance/deferred-stuck-recovery.mjs`（deferred 后不 complete、tick 在 `E+1000` 回收 → `recovered:[{taskId:"d",reason:"worker_lost"}]`、行离开 working、ledger 恰 1 行非 pass；晚到 complete 不翻案不追加 ledger）。

### #2 cancel 后被 update()/updateRecord 复活（已修）
- 代码：`work.js:1452-1463` terminal 守卫。
- 复验（rc=0）：`node openspec/changes/facet-work-runtime/acceptance/abandoned-update-negative.mjs`（内核 `update()` + 真实 `FacetWorkCell.updateRecord` 双侧：`nextAt` 保持 null、tick 不触发、无 ledger）。

## Commands run (real output)

```
$ node --test test/facet-work-session-executor.test.mjs facet/cli/work-commands.test.mjs test/facet-work-engine.test.mjs
ℹ tests 49  ℹ pass 49  ℹ fail 0           # rc=0
（单文件：session-executor 19 · engine 17 · work-commands 13）

$ node openspec/changes/facet-work-runtime/acceptance/cancel-during-tick.mjs        # rc=0, "ok"
$ node openspec/changes/facet-work-runtime/acceptance/stale-working-recovery.mjs    # rc=0, "ok"
$ node openspec/changes/facet-work-runtime/acceptance/deferred-lease-release.mjs    # rc=0, "ok"
$ node openspec/changes/facet-work-runtime/acceptance/deferred-stuck-recovery.mjs   # rc=0, "ok"
$ node openspec/changes/facet-work-runtime/acceptance/abandoned-update-negative.mjs # rc=0, "ok"
$ node -e "import('./packages/facet-kernel/src/work.js').then(...)"                 # rc=0, "ok"

$ openspec validate facet-work-runtime --strict         # Change 'facet-work-runtime' is valid, rc=0
$ node scripts/check-product-blueprint.mjs --strict product-blueprints/facet-core.yaml  # 17 story(ies), version 35, OK, rc=0
$ node scripts/check-product-blueprint.mjs changes --strict                             # strict 通过, rc=0
```

## Residual notes (non-blocking)

- **CI-exact-sha**：本轮同样没有 GitHub Actions run 直接判 `6b655bc84c`——`FindDataTechnology/platform` 是公开仓，pre-push 钩子只放行裁剪过的 main 快照，`ALLOW_PUBLIC_BRANCH_PUSH=1` 未启用以避免泄露。Tide gate 的 `ci` 探针按 main 快照口径 pass。接受以 gitee 分支 + 本地全绿验收作为合并证据，把“Actions 判精确 sha”列为合并后跟踪项。
- **环境**：宿主 load ~18、swap 6.9/8.0G、内存仅剩 ~130MB，单独派出的 reviewer worker 无法存活（第 5 轮 573s 静默死亡）。本轮由主会话直接复核；建议合并后交主理人团队。

## Unblock conditions（round 4）状态

1. deferred 真实到期 + 过期回收 / 晚到 complete 测试 → **已满足**
2. `update()` 终态守卫 + cell/HTTP 负向对照 → **已满足**
3. `index.d.ts` 声明 + package-root 导入钉住 → **已满足**（`test/facet-work-session-executor.test.mjs:16-18` 已从 `../packages/facet-kernel/src/index.js` 导入 `createSessionHarnessExecutor`）
4. 推到 Actions 判本 sha 的仓并附该 run → **未满足（不阻塞，已记录为合并后跟踪项）**
