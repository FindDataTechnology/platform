# Proposal

## Why

`facet-fleet-staffing` 让 owner 能编辑岗位的 parent、增删岗位与边，但它留下的**数据完整性缺口**在 UI 上已可达，会让已建的东西变腐乃至崩：

- **删父岗 → 子岗 parentId 悬空**：`deleteMember` 只级联删边，不重挂子节点。子岗仍指向一个不存在的父——facet 平铺渲染不崩，但数据语义已死，console-view 模型把它带出去，任何树渲染器会丢岗或读坏。
- **父关系可成环**：PATCH 只挡「自己当自己父」，不挡 A→B→A。facet 不渲染树，但 壹座 cockpit（run 域）的 `FleetsPage.walk()` 会**无限递归**——栈溢出、页面崩。一旦这种舰队被镜像到 1座 或任何树渲染器接手，就崩。
- **重复边**：同 (kind, from, to) 加两次 → 两条一模一样的边，结构区噪声。
- **成员 PATCH 无乐观锁**：两个标签页同改一个岗 → 后写覆盖前写（静默）。

这些不是缺功能，是我上一刀让数据可被编坏。**已建的会崩时，再加新面是沙上建塔**——先把完整性补上。

## What Changes

- **删岗重挂子节点**：`deleteMember` 级联删边之外，把「父是被删岗」的子岗 `parentId` 置 null（成根），**不丢岗**。
- **写侧防环**：PATCH/新增设 `parentId` 时，从目标父向上走父链，撞到当前岗（或任何环）即 **400 拒绝**，不写。
- **读侧防环纵深**：壹座 `FleetsPage` 的 org-tree `walk()` 加 visited 守卫——历史遗留环不再让 cockpit 无限递归崩。
- **边去重**：`POST /edges` 若同 (kind, from, to) 已存在，返回既有边（200）而非新增，idempotent。
- **成员 PATCH 乐观锁**：带 `expectUpdatedAt` 时，库里 updatedAt 不符则 409（不带则沿用旧行为，不破坏既有调用）。

## Capabilities

### New Capabilities
（无）

### Modified Capabilities
- `facet-fleet-plane`: 「岗位可编队」补完整性约束——删岗 SHALL 重挂子节点不丢岗、parent 关系 MUST 不成环（写侧拒、读侧不死循环）；「编排边可增删」补一条边 SHALL 去重（同 kind/from/to 幂等）。

## Impact

- **代码**：`facet/fleets-db.js`（`deleteMember` 增重挂子节点；`updateMember`/`createMember` 支持 updatedAt 乐观锁读取；可选纯函数 `wouldCycle(parentChain, target)`）；`facet/fleets-routes.js`（PATCH/POST members 设 parent 前走父链防环；`POST /edges` 去重；PATCH member 读 `expectUpdatedAt` 判 409）；`web/src/pages/FleetsPage.tsx`（`walk()` 加 visited 守卫，3 行）。
- **数据**：无新列；`deleteMember` 的重挂用既有 `parent_id` 更新。
- **不做**（非目标）：不搬运行态（G2）；不改 tree 呈现形态（继续平铺/既有树）；不做结构化编辑器。
- **验收（真数据 + 真浏览器）**：删一个被下属挂着的父岗 → 下属仍在、parentId 变 null（成根）、边按既有规则级联删；设 A 父为 B 且 B 父为 A → 400 拒且库不变；构造历史环送进 1座 cockpit → 不无限递归、可见兜底；同 (kind,from,to) 加两次 → 只一条；带错误 expectUpdatedAt 的 PATCH → 409。