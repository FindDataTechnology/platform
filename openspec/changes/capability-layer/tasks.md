# Tasks

## 0. 先量后改（落地前必须完成）

- [x] 0.1 已盘点：`skills` public 155 / group 85 / unlisted 1；`mcp_servers` public 30 / group-restricted 1 / internal 1 / null 1 —— **5 种取值两套词汇**。映射：group→tenant、group-restricted→tenant、unlisted→tenant、internal→private、null→private。group 实际只含 `pack-deployers` / `registry-admins` 两个组
- [x] 0.2 **实测只有 2 处消费**（不是我早先记的 5 处）：`gateway/packs.js:1902` 与 `:3471`，均为纯读、直接返回对象。另有 `lib/team-derivation.js` 只在注释里引用。包装风险低
- [x] 0.3 实测：1488 个 pack 里 82 个 agent 声明了 `resources.skills`，其中**声明包外 skill 的为 0 条** ⇒ 放开子集在现有数据上零行为变化。另用 266 个含 resources 的 pack 版本做了新旧校验器对照：**改动前后同为 230 通过 / 36 失败**（36 个是既有 `board` 格式欠账，与本改动无关），零回归

## 1. Capability 对象与统一推导

- [x] 1.1 `lib/capability-layer.js`：`deriveCapabilities(manifest, { scope, memberRef, agentId })`，三种 scope 返回同一形状
- [x] 1.2 三轴落到每个条目，取值受闭集约束；`normalizeVisibility()` 是两套词汇的唯一归一实现
- [x] 1.3 包装 `derivePillars` 补齐三面，新增 skills 面（含 resolved / unresolved）
- [x] 1.4 单测 9 条：三作用域同形状、三面与 derivePillars 逐字段一致、扩展 lineage、unresolved 原因、指名不存在的角色不回落到全包、可见性归一、opaque 占位、非法 scope

## 2. 放开收窄（pack-agent-scoping）

- [x] 2.1 已改：`resources.skills` 扩展须带 `resources.lineage.skills.<name>`，否则结构化拒绝并点名
- [x] 2.2 `resources.mcpServers` 保持拒绝（实测 server 扩展仍报 `which the pack itself does not declare`）
- [ ] 2.3 `lib/agent-serving.js::roleSkills()`：去掉 `filter(Boolean)`，改为返回 `{ resolved, unresolved }`
- [ ] 2.4 单测：收窄免说明 / 扩展缺 lineage 被拒 / 带 lineage 通过 / server 扩展仍被拒

## 3. 可见性与租赁壳

- [ ] 3.1 `visibility` 缺省为 `private`；既有 `group` 映射到 `tenant`（见 0.1）
- [ ] 3.2 不可见条目投影为 opaque 占位（含「由提供方维护」说明），**不得表现为不存在**
- [ ] 3.3 单测：默认 private 下承租方看到占位；配为 tenant 后可读三轴

## 4. 演化策略

- [ ] 4.1 能力层暴露 `mode`：`manual` / `auto-low-risk` / `agent-decides`，作为声明而非硬编码
- [ ] 4.2 `agent-decides` 下接受 agent 对 `scope=local` 的写入；**拒绝**覆盖 `origin=pack` 的条目
- [ ] 4.3 单测：manual 停在候选态；agent-decides 接受 local 写入；覆盖 pack 条目被拒

## 5. 验收

- [ ] 5.1 5 个既有消费面（市场卡片 / 详情页 / 萬星控制台 / 团队控制台 / 机器面）改为读新推导，输出与改动前逐字节一致
- [ ] 5.2 生产只读比对：同一 pack 在新旧两套推导下，memory/toolkit/dashboard 三段完全一致
- [ ] 5.3 与 `unify-team-structure-ir` 对齐：团队结构消费 `scope=team` 的视图，不另造一份