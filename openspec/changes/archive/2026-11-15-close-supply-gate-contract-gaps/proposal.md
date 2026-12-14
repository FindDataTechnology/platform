# close-supply-gate-contract-gaps

## Why

`harden-plugin-supply-gates` 归档后，把 `scripts/check-plugin-supply.mjs` 的每条判据对着新契约核了一遍：
**两条判据在规格上没有归宿**，而它们在代码里都是阻断级（exit 1）：

1. **反向那一半**：契约只写了「合成进 profile 却没声明的 bundle SHALL NOT 被烘入」，
   没写「声明了却在模板里合成不到任何一处＝死账」。闸对后者同样判红
   （`bundle '…' is declared in plugin-supply.json but composed nowhere … (dead declaration)`）。
   为什么这半边同样要紧：死账会腐烂成一句「我们已经审过它了」，而它其实一行都没进合成树 ——
   审计记录与产物分叉，之后的每一次「按台账复核」都在复核实不存在的东西。
2. **例外台账**：`dsh-matrix/route-exceptions.json` 的合法性与到期，只在
   `docs/ecosystem-curation.md` §7.2 的散文里，规格里一个字都没有。而闸对
   「条目不合法」与「条目已到期」都判红。运行期 `applyRouteExceptions()` **确实**按
   `expiresAt <= now` 判过期（过期即不授予），所以缺的不是执行，是**出片期把「已经静默失效」
   这件事报出来**：一条到期的例外在运行时等同于不存在，只有出片期报红才有人去重审。

## What Changes

- `plugin-supply-gates` 的「贡献类别必须声明且越界即拒」：补上**双向**——声明与合成必须互相对得上，
  合成无声明是未审、声明无合成是死账，两者都 SHALL 被拒；新增一条场景。
- 同能力「模型路由只能由平台写入」：补上例外台账的形状与生命周期——决策时读取（不烘进常量）、
  四字段（`name`/`reason`/`approvedBy`/`expiresAt`）齐全才算数、不完整或已到期的条目
  SHALL NOT 授予任何例外、出片期 SHALL 报出已到期条目；新增三条场景。
- 代码不改：上述判据均已在 `scripts/check-plugin-supply.mjs` / `lib/llm-route-exclusivity.js` 中实现，
  本变更只把它们纳入契约（不改行为），并在归档任务里复跑证明现状如此。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `plugin-supply-gates`: 两处收紧（声明↔合成的双向一致；例外台账的形状与到期），
  均为把既存实现写进契约，不改变任何运行行为。

## Impact

- 规格：`openspec/specs/plugin-supply-gates/spec.md`（一个 MODIFIED 段落，含 2 条要求）。
- 代码：无改动；`node scripts/check-plugin-supply.mjs` 与
  `node scripts/test-plugin-supply-gates.mjs` 现状即满足（归档前复跑）。
- 行为：对合法供给无影响；对「死账声明」「到期例外」的处置与今天完全一致（仍是出片期拒绝）。
