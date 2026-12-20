---
story: none
story_exempt_reason: "纯工具/测试基建：机制面变更（详见 proposal）；不改变用户可感知行为"
---

# Proposal: tide-archived-change-readibility — 归档后的两个读面都不认归档

## Why（2026-12-19 实测）

交接文档给「归档」下的收尾断言是两条：**`tide admit` 应报「已归档」**、**`tide reconcile --apply`
会把台账行对齐**。实测两条都不成立，且根因相同——两个读面都只看得到 `paas-tide` 自己的
`openspec/changes`：

1. `tide admit --change memory-longmemeval-retrieval`：该 change 已归档到
   `fd-memory/openspec/changes/archive/2026-12-19-memory-longmemeval-retrieval`，
   admit 仍输出「可合、缺失（无）」（exit 0）。read face 里完全没有归档判定
   （`grep -c findArchivePath scripts/tide.mjs` = 0）。
2. `tide reconcile --apply`：`archived: 0`，永远不写 `task.reconciled`。根因是
   `resolveOpenspecRoots` 只从 `maintenance-roots.txt` 的 `root`/`satellite` 行取
   `<root>/openspec/changes`，而卫星仓的 openspec 根在**仓深度下一层**
   （`~/finddata/fd-memory/openspec`），不在扫描名单里：

   ```
   archive roots: paas-tide | ~/finddata | ~/VAAS      # fd-memory 不在其中
   ```

   于是「归档后把卡转 done」这条闭环对**卫星仓的 change** 整体失效。

现场代价：交接轮次只能靠人手 cancel 掉错路由的 merge 卡、靠人读 git 判断归档是否落地；
台账里 `bl-memory-longmemeval-retrieval--merge` 停在 `running` 十几分钟直到被人工取消。

## What Changes

1. **`tide admit` 加归档判定**：求值前先查归档落点（`archive/YYYY-MM-DD-<changeId>`）。
   命中即输出「已归档」并 **exit 0**（归档是比「可合」更强的终态；不是用法错误，所以不是 2），
   `--json` 仍保持 spec 承诺的键集，用一个新键 `archived` 表达（读面扩键是 spec delta，
   本 change 一并改）。
2. **`resolveOpenspecRoots` 认卫星仓自己的 openspec 根**：除 `<root>/openspec/changes` 外，
   再枚举 `<root>/<repo>/openspec/changes`（工作区一层深度，与 `maintenance-roots.txt`
   的「只枚举一层」约定一致），使卫星仓的归档目录进入 `reconcile` 的判定面。
3. 两条都给负例：未归档 change 的 admit 行为逐字节不变；没有归档目录的仓不产生假 archived。

## 判据（能在真实数据上变红）

- `tide admit --change memory-longmemeval-retrieval` → 输出含「已归档」且 exit 0
  （负例：把它从 archive 移回 active → 恢复「可合」）。
- `tide reconcile --apply` → 对已归档的卫星仓 change 报 `archived: ≥1` 并写 `task.reconciled`
  （负例：空目录 → `archived: 0`、零写入，幂等）。
