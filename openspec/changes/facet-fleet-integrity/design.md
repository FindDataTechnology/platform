# Design

## Context

- 现状（`facet-fleet-staffing` 已上产）：facet 可增删岗、设 parent、增删 handoff/dispatch 边。`deleteMember` 只 `DELETE FROM fleet_edges WHERE from_ref/to_ref = id`，**不重挂子岗**。PATCH/POST member 的 parentId 只挡 `pid === member.id`（self），**不挡 A→B→A 环**。`POST /edges` 不查重。`updateMember` 无乐观锁。
- 树渲染：facet `#/fleets` + `ConsoleBody.TeamBlock` 是**平铺**（`data.members` 直列表，无树 walk）——所以 facet 自己不因环崩。但 **壹座 `FleetsPage`** 有 `walk(parentId)` 递归（`walk(m.id, depth+1)`，无 visited）——环 → 无限递归。facet 的 console-view 模型携带 parentId，若被 1座 或任何树渲染器消费即触发。
- facet 与 壹座 同镜像（`web/src/pages/FleetsPage.tsx` 是共享平台文件）。

## Goals / Non-Goals

**Goals:**
- 删岗不丢子岗（重挂为根）。
- parent 不成环（写侧拒 + 读侧防）。
- 边去重。
- 成员并发改有乐观锁。

**Non-Goals:**
- 不改树的呈现形态；不搬运行态；不做编辑器。

## Decisions

### D1. 删岗重挂子节点（db 层事务内）

`deleteMember(id)` 事务内增一步：`UPDATE fleet_members SET parent_id = NULL WHERE fleet_id = ? AND parent_id = ?`（把以它为父的子岗置根），再删边、删本行。子岗成根、不丢。备选（否决）：级联删子树——会丢主人的岗，违背"不丢工作"。

### D2. 写侧防环：纯函数拼父链

新增纯函数 `parentChainHasCycle({ members, memberId, proposedParentId })`：从 `proposedParentId` 沿 parentId 向上走（用 members 索引），若遇到 `memberId` 或走回已访问节点 → 成环返回 true。路由 PATCH/POST 设 parent 前调用，true → 400「会形成父子环」。纯函数、无 db、单测。

防的环：`A.parent=B`，再 `B.parent=A` → 设 B.parent=A 时链 A→(B)… 撞到 B 自己被设 → 拒。

### D3. 读侧防环纵深：`walk()` 加 visited

`web/src/pages/FleetsPage.tsx` 的 `walk` 加 `visited: Set`，进节点前查重——历史遗留环（写侧上线前造的）不再无限递归。3 行、不改变正常树的行为（正常树 visited 永不命中）。

### D4. 边去重：同 (kind,from,to) 幂等

`POST /edges` 先查 `listEdges` 里是否已有同 kind+from+to；有则 `200 { edge: 既有 }`，无则 `201 { edge: 新 }`。不做唯一索引（历史可能有重复行，加唯一索引会迁移失败）——逻辑去重即可。

### D5. 乐观锁：可选 expectUpdatedAt

`updateMember` 读行时已有 `updated_at`。PATCH member 若 body 带 `expectUpdatedAt`：库中 `updated_at !== expectUpdatedAt` → 409（携当前 updatedAt 供前端重取）。不带 → 沿用旧行为（不破坏既有调用者/测试）。前端成员编辑打开时记 `updatedAt`，保存带上。

## Risks / Trade-offs

- [D1 让子岗成根可能不是 owner 预期仍挂某父] → 成根是安全默认（不丢、不悬空）；owner 可再重设父。
- [D4 逻辑去重非唯一约束，历史重复行仍在] → 可接受：只保证不再新增；不主动清历史（清历史需人工判断是否真重复）。
- [D5 前端要传令牌，漏传则无锁] → 令牌可选，不传不破坏；逐步接线。单租户场景双标签是边缘，作为加固而非硬门。
- [改 壹座 共享文件 FleetsPage] → 仅 walk 加 visited 守卫，3 行、纯防御、不改正常路径；已获 owner 同意。

## Migration Plan

- 无新列。D3 是前端逻辑。历史悬空/环的存量数据不主动洗（下一个删除/编辑动作会自然修正该节点）；如需批量修可后续加脚本。
- 回滚：D1/D2/D4/D5 均为行为增强，去掉即回旧行为。

## Open Questions

- 无。