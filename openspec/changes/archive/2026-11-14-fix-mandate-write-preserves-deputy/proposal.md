# fix-mandate-write-preserves-deputy

## Why

在面板上编辑「个人事务域委托状」会让该舰队的**常务岗静默失效**。

复现（干净库，2026-11-13）：

```
① setFleetDelegationPolicy(f1, {enabled:true, deputyMemberId:"m1", routes:{routine-ops:"deputy"}})
   读回 → enabled=true  deputy=m1                        ← 常务岗可用
② setFleetMandatePolicy(f1, {version:2, domains:{ops:{mode:"draft"}}})   ← 只改域，没提 delegation
   读回 → enabled=false deputy=null                      ← 常务岗 403，且没人能裁
```

根因是 v2 写入的**单向镜像**：`legacyOpsBlock()` 把 `enabled` 编码成 `mode`
（`enabled===false → advise`，否则 `draft`），而回写扁平层用的
`legacyFieldsFromOps()` 只按 `OPS_LEGACY_KEYS` 逐字取同名字段——`ops` 块里根本没有
`enabled` 键，于是写回的 blob 顶层没有 `enabled`，`normalizeDelegationPolicy` 落回
DEFAULT（`enabled:false`、`deputyMemberId:null`、`routes` 回到默认）。
`enabled ⇄ mode` 有正向函数 `opsModeForEnabled`，却没有反向。

后果不止丢 authority：`deputyGuard` 读的就是这个扁平视图，所以
**每一次 v2 委托状写入都会把已启用的委托裁决整条关掉**，而症状是「常务岗从不裁决」，
与「模型不干活」无法区分——本轮之前零裁决的排查里，这条足以把方向带偏。

## What Changes

1. `legacyFieldsFromOps()` 补齐反向映射：`mode === 'advise'` → `enabled:false`；
   `draft` / `act-notify` / `act-silent` → `enabled:true`。并保留 ops 块里显式的
   `deputyMemberId` 等字段，使 v2 写入成为**无损往返**。
2. 新增往返不变量测试：扁平启用 + deputy 就位 → 一次 v2 写入 → `enabled` /
   `deputyMemberId` / `routes` 三项都不许变。
3. `routeForItem` 增加 `if (!policy?.enabled) return "owner"`（原先因两视图分叉而无法
   安全加，修好后可加）：让「派给谁」与「谁能裁」同源，消除未启用委托舰队的死项。

## Impact

- Affected specs: `agent-personal-mandate`
- Affected code: `server/routes/fleets-db.js`、`lib/personal-mandate.js`（如需）、
  `scripts/test-personal-mandate-policy.mjs`、`scripts/test-fleet-delegation.mjs`
- 行为变化：编辑个人事务域不再关闭委托裁决；未启用委托的舰队不再产出无人可裁的死项。
- 不回填：线上 9 支舰队的扁平 blob 本来就是对的；本修复只保证**以后**的 v2 写入不破坏它。
