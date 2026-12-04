# Tasks

## 决策

**同步 spec 到现状（v3 / 七物种），不撤回 `bench-asset`。** 依据：`bench-asset` 是真机在册的独立物种（`/api/bench-assets-catalog` 有独立读面、`/api/supply-catalog/species` 报 `bench-asset`），代码按版本化枚举规则正确 bump 到 v3；最小侵入是把 spec 与蓝图对齐实现，而非为退回六物种改代码。

## 1. 同步 spec 到 v3/七物种

- [x] 1.1 `openspec/specs/supply-catalog/spec.md`：「six species / version 2」requirement 与 scenario 改为 **seven species / version 3**（含 `bench-asset`），保留「版本可分支」语义；明确 `bench-asset` 为独立物种、并把「facade 从不作为独立 `agent` 物种」的既有约束改写为不依赖固定物种数的措辞（原「never as a seventh species」会与 bench-asset 冲突）。
- [x] 1.2 蓝图 `docs/supply-domain-roadmap.md` F0：物种行补注「枚举已版本化为七物种 v3（plugin 第六、bench-asset 第七，不再固定五/六）」；D1 同改。
- [x] 1.3 裁定：`bench-asset` 保留为顶层物种（见上「决策」），不改代码。

## 2. 验收

- [x] 2.1 真机 `GET /api/supply-catalog/species` → `{species:[pack,skill,mcp,facade,data-anchor,bench-asset,plugin], version:3}`；spec 文本与之逐项一致。
- [x] 2.2 文档内不再出现与线上矛盾的确切物种数断言：`grep -E "exactly six|version 2|six species|five material"` 在 spec 中为 0（仅余「plugin 为第六 / bench-asset 为第七」的历史演进叙述）。
