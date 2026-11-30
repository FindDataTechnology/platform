# Tasks

## 1. db 层：删岗重挂 + 成员更新时刻

- [x] 1.1 `facet/fleets-db.js` `deleteMember` 事务内增：`UPDATE fleet_members SET parent_id = NULL WHERE fleet_id = ? AND parent_id = ?`（子岗成根）再删边删行；返回 `childrenReparented` 计数。单测。
- [x] 1.2 `updateMember` 暴露当前 `updatedAt`（toMember 已可，确认；若未带则补）；PATCH 路由用它对 `expectUpdatedAt`。

## 2. 纯函数：防环

- [x] 2.1 `facet/fleets-db.js` 新增纯函数 `parentChainHasCycle({ members, memberId, proposedParentId })`：从 proposedParentId 沿 parentId 上溯，遇 memberId 或已访问即 true。单测：A→B→A 环真、正常链假、self 真、父不存在假。

## 3. 路由：防环 / 去重 / 乐观锁

- [x] 3.1 PATCH member 设 parent 前调 `parentChainHasCycle`，true → 400「会形成父子环」；新增岗(POST) 设 parent 同样防（新岗无环风险但保持口径一致，可跳过若无意义）。
- [x] 3.2 `POST /edges` 去重：同 kind+from+to 已存在 → 200 返回既有 edge；否则 201 新增。
- [x] 3.3 PATCH member 若带 `expectUpdatedAt` 且库中不符 → 409（附当前 updatedAt）。
- [x] 3.4 单测：设环 400 且库不变；重复边只一条；错误 expectUpdatedAt 409、正确放行。

## 4. 共享树：walk 防环纵深

- [x] 4.1 `web/src/pages/FleetsPage.tsx` 的 `walk` 加 visited Set 守卫（进节点前查重，已在则跳过，不无限递归）。单测/断言：构造 A↔B 环的 members 输入 org-tree 构建，结果有限且两岗可见。

## 5. 验收（真数据 + 真浏览器）

- [ ] 5.1 真机：删一个被下属挂着的父岗 → 下属仍在、成根（parentId 空）、引用边被删。
- [ ] 5.2 真机：A 设父 B（B 父 A）→ 400 拒且不写、库无环。
- [ ] 5.3 真机：同 (kind,from,to) 加两次 → 只一条。
- [ ] 5.4 真机：带错 updatedAt 改岗 → 409；带对 → 成功。
- [ ] 5.5 负例：历史含环舰队送进树渲染 → 不无限递归（有限可见）。

## Workflow follow-up

- 归档：`openspec archive facet-fleet-integrity`（先 sync delta 到 `openspec/specs/facet-fleet-plane`）。