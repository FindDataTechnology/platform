# Proposal: bind-declared-surfaces-to-owner (paas delta)

## Why

`builtin-surface-graduation` 只规定了「毕业 slug 移出保留面、由 pack 声明驱动」，没规定谁有权声明。实现已经把 `knowledge`/`memory`/`zhiyu` 绑定到自举 packId（`DECLARED_SLUG_OWNERS`），并在 `declaredSurfaces` 中按所有者优先排序、对同 slug 多声明去重；规范落后于实现，冒名声明能否顶住入口没有可校验依据。

## What Changes

- 为 `builtin-surface-graduation` 增加「毕业 slug 所有者绑定」要求：每个毕业 slug 恰好对应一个已装 pack 的 packId；非所有者声明被忽略并点名所有者，所有者卸载后残留声明不得让入口继续挂载。
- 增加「声明间去重」要求：`declaredSurfaces` 以可选的 `ownerOf(slug)` 将所有者声明稳定排前，`mergeSurfaces` 按 container:slug 去重；保留面仍优先，重复声明只留一条并留下冲突记录。

## Capabilities

### Modified Capabilities
- `builtin-surface-graduation`: 增加毕业 slug 所有者绑定与声明间去重两项要求（ADDED Requirements，不改写现有四条要求）。

### New Capabilities
- 无。
