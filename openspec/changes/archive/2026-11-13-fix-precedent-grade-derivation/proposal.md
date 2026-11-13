# fix-precedent-grade-derivation

## Why

判例（precedent）是委托裁决的「主人口径」来源。规格要求：「主人过往裁决 SHALL 可被 deputy
作为判例读取」，且等级只认 `owner-authored` / `owner-approved` 两级可引用。

实测（2026-11-13，用户本人 cell）：`decision_items` 全库 **346 条的 `precedent_grade`
一律是 `deputy-ruled`**，包括两条主人亲裁的（`resolution.by = aloadtree@gmail.com`、
note 写「Owner 批准」）。`precedent_candidates` 表 0 行。因此常务岗每一轮的 evidence
都只能写「无同类判例」——它永远学不到主人的口径，8 条实测裁决里 8 条都是这样。

根因是**又一处「字段只在服务端校验里存在、没人产出」**：实时路径
`classifyProvenance({ resolvedBy:'owner', sourceKind, amended })` 要求调用方声明
`sourceKind`，而 `web/src/pages/FleetsPage.tsx` 两处拍板 fetch 只发 `{choice, note}`，
`web/src` 全目录零引用 `sourceKind`。`sourceKind` 缺失 ⇒ 一律落 `deputy-ruled` ⇒
判例车道结构性空转。

## What Changes

1. **服务端从自己已有的事实推导等级**，不再把不变式挂在「客户端记得发一个字段」上。
   `lib/precedent-grade.js` 新增纯函数 `deriveOwnerGrade({ recommendation, resolution })`：
   - 该项**没有推荐值** → 主人只能自己判断 → `owner-authored`
   - 主人选择**与推荐不同**（含 reject：选择了不采纳推荐）→ `owner-authored`
   - 主人选择**恰好等于推荐** → 这是规格定义的「主人原样发出了代理的稿」→ `owner-approved`（可引用）
2. 实时路径改为：调用方**显式声明** `sourceKind` 时仍按 `classifyProvenance`（覆盖优先，
   与既有纪律一致）；**未声明**时用 `deriveOwnerGrade` 推导。存量回填规则
   `classifyLegacyDecision` 不动（那是历史行，保守是对的，且被测试钉着）。
3. 不加前端字段。前端不需要知道这个概念——判据在服务端可算。

## Impact

- Affected specs: `agent-fleet-decision-delegate`（裁决携带身份与依据）
- Affected code: `lib/precedent-grade.js`、`server/routes/fleets.js`、`lib/precedent-grade.test.js`、
  `scripts/test-fleet-delegation.mjs`
- 行为变化：主人此后每一次裁决都产出可引用判例（`owner-authored` 或 `owner-approved`），
  常务岗的 evidence 能引到具体判例；`deputy-ruled` 仍只来自代理自裁。
- 不回填历史：346 条存量行的等级不改（保守侧，且改历史等级＝伪造出处）。
