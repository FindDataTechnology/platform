# Design

## Context

动机见 `proposal.md` — Why。这里只记塑造做法的现状与约束（均已按代码核实）：

- **同一批角色有六条来源**，在 `catalog.js` 的 `merged()` 里按 id 合并：
  内置 → registry → 已装包 → 自建预设 → `agents.json` → 云端，后者覆盖前者。
  `getCatalogFor(user)` 再做 `roles` 过滤 + `serialize` 脱敏，喂 `GET /api/catalog` 与 `agents` WS 消息。
- **同一份数据被两个不同用途消费**：
  ①**人看的投影** —— `getCatalogFor()`（目录、选人器 `AssistantPicker`、舰队换防下拉 `useTargets`）；
  ②**派发解析** —— `getChatAgentEntries()`（`server/routes/fleets.js:198` 的 persona 岗位判活、
  `server/cron-runner.js:1186` 的定时任务切换预设）。
  这两者今天共用 `merged()`，**但过滤点必须分开**：在 ① 过滤是产品行为，在 ② 过滤会让已绑岗位
  变成 `Unknown agent preset`（`server/fleet-target-runnable.js:6` 记着 2026-11-14 那 9 条同形态失败）。
- **偏好存储器已就位**：`user_preferences` KV（`db.js:2611` 的 `setPreference`/`getPreference`，
  `null` 即清除），既有先例 `toolScope.fullSurface`（`db.js:2646`）就是「cell 级、全局、纯偏好」。
- **用量行已在写**：`pack_usage_events(ts,user_email,session_id,agent_id,pack_id,outcome,duration_ms)`，
  聚合函数 `packUsageAggregate()` 按 `pack_id` 分组，读面被 ops token 锁（`server/routes/pack-usage.js:23`）。
- **三个动作的写路径都已存在**：`PUT /api/agent/overlay`（含 streaming 守卫）、
  `POST /api/agent/presets`、`/tuning` 路由。
- **角色条目的 id 即 preset id 的来源**：`rosterPresetId()`（小写 + 非字母数字折成 `-`）是 catalog id →
  目录名的唯一映射；名单里的隐藏项按 **catalog id** 存，不按 roster id——catalog id 才是不随折写变的稳定身份。

## Goals / Non-Goals

**Goals:**

- 让「少用/不想用某个角色」有一个**可逆、非破坏性**的表达，且表达只影响人看的门。
- 让主人能在一个清单里读到每个角色的来源与使用事实——不需要先想起它在哪个包里。
- 把已有的三个写路径**收进一个门**，不新增第二套写逻辑。
- 保持 `GET /api/catalog` 的**形状**逐字节不变，只让集合可因本人偏好而缩小。

**Non-Goals:**

- 不做角色级的删除/卸载（包仍是唯一的卸载单位；自建预设的 DELETE 已存在，清单只做承接）。
- 不改 preset roster 的生成（`writeCatalogAgentPresets`），不改运行时组合，不触发重启。
- 不改 ops 的按 pack 聚合与门禁。
- 不做角色级的权限模型（谁能看哪些角色仍由 `roles` 决定，隐藏是请求者自己的视图偏好）。
- 不合并 `/tuning` 或构建器；清单只提供「去那里」的链接。

## Decisions

### D1 隐藏过滤只加在 `getCatalogFor()`，不进 `merged()`

`getCatalogFor(user)` 是**人看的投影**的唯一出口；`merged()` 是派发与执行的事实源。
把过滤放在前者，得到的是「我的视图里看不到」，而岗位/定时任务的解析不受影响。
备选（在 `merged()` 过滤）会让隐藏等价于「角色消失」，直接撞上 `Unknown agent preset`，弃。

### D2 偏好存 `user_preferences` KV，键 `catalog.hiddenAgents`

仿 `toolScope.fullSurface`：读取即用，写时排序去重，空数组删除键。零 schema 迁移。
备选（新建表）收益为零——这是单值列表，不是需要查询的实体。

### D3 存储形态是「完整集合」而非「增量」

`PUT /api/agent/hidden` 收完整目标集合。增量（hide/unhide 两个端点）在网络重放与多标签页并发下
会产生与用户意图相悖的终态；完整集合是幂等的。这是既有偏好写的同构做法（`setFullSurfaceServers`）。

### D4 内置本地角色不可隐藏

`local` 是运行时的实际载体，不是可选搭档。隐藏它会让选人器/切换器指向一个不存在的选择。
服务端在写入时拒绝 `local`，而不是靠前端不显示按钮。

### D5 清单的数据只有一个来源：`/api/catalog`

清单不自己拼六源，直接读 `getCatalogFor()` 的输出（已脱敏、已按本人 roles 过滤、已按本人隐藏集过滤），
再按来源字段分组。这样清单与选人器**永远同一份事实**，不会出现「清单有、选择器没有」的漂移。
角色资源摘要（技能数/MCP 数）直接取条目已有的 `resourceSummary`，不重算。

**已知边界**：`getCatalogFor()` 只返回 `visible()` 过的条目；清单显示的是「你现在能选的角色」，
这正是管理面的语义（管理你能用的东西）。被 roles 挡住、不属于你的角色不在此清单。

### D6 用量读面按请求者过滤，不按 ops 门

新建 `GET /api/agent/usage?days=7`：从 `pack_usage_events` 按 `agent_id` 分组，`WHERE user_email = <请求者>`。
auth-on 时请求者身份来自既有身份解析（与本仓其余路由同源），无身份则 401；auth-off 时请求者是机器主人，
读全部（与 `visible()`/admin 语义一致）。ops 的 `/api/ops/pack-usage` 一字不动。

**为什么必须按 user_email 过滤**：`pack_usage_events` 是全局表，不按人过滤就是把别人的用量给主人看。
配置了 ops token 的部署里这不是秘密（ops 能看全量），但那是运维面，主人面不该继承它。

### D7 用量「未知」与「零」在协议层就分开

读面失败时前端拿不到 `rows`，清单整列呈现「未知」；读到 `rows` 但没有该 agent 的行，
呈现 `0 回合`（这是「在窗口内确实没用过」，是可测事实）。这与既有纪律一致——
「没读到」与「没有」不得渲染成同一个样子（`packs.mine.updateAvailable` 的空集处理同构）。

### D8 三个动作不新增写路由

- 调整资源 → 直接复用 `PUT /api/agent/overlay`（它已有 streaming 409、已有 LIVE preset 重写补丁）。
- 复制为预设 → 复用 `POST /api/agent/presets`，前端把源角色的 persona 与资源声明作为初值填入；
  这是一次普通创建，服务端无需新代码。
- 查看修订 → `<Link to="/tuning">`。

清单自身只新增两条读/写路由：`/api/agent/hidden`（GET/PUT）与 `/api/agent/usage`（GET）。

### D9 清单挂 `mine` 页签，不新增导航

`mine` 页签在 marketplace 关闭的部署里仍在（`AgentMarketPage` 明确「a market-less deployment renders
我的 alone」）。挂在它下面，零 layout 注册表改动、零新路由，且天然与「已安装（包）」并列——
用户能看到「包 A 装了、它带来这三个角色」。

## Risks / Trade-offs

- **[隐藏把角色藏起来了，用户忘记它存在]** → 清单固定提供「已隐藏（N）」分区，一键恢复；
  spec 里「恢复即回来」是显式 scenario。
- **[外部消费者读到变小的 catalog]** → 隐藏是**请求者本人**的偏好；同一身份前后一致，其他身份不可见。
  但若是共享运行时的运维身份（auth-off），隐藏会作用于所有人——这是 auth-off 的既有语义
  （见 `agent-catalog`「Auth-off requester is the machine owner」），不是本变更引入的。
- **[照抄 roster id 而非 catalog id 会把名字折写的角色藏错]** → D3 明确按 catalog id 存。
  折写（`rosterPresetId`）只用于 preset 目录名，不用于偏好键。
- **[用量读面在 shared-runtime 部署里按 false 的 user_email 过滤会全空]** → auth-off 时不按 email 过滤
  （请求者即主人），与 D6 同款分支。
- **[复制为预设把包角色的引用带进自建预设，卸载包后引用悬空]** → 这是 `custom-presets` 既有语义
  （引用在组合期求交集，不可用则静默省略并可在恢复后自愈），无需额外处理，但清单应在复制后的提示里
  点明「引用会随包生命周期变化」。

## Migration Plan

1. 服务端：`db.js` 加一对偏好读写 → `catalog.js` 在 `getCatalogFor` 末尾按请求者过滤 →
   新 `server/routes/agent-roster.js`（hidden GET/PUT、usage GET）→ `server/usage-telemetry.js` 加按 agent 聚合。
2. 前端：新增清单组件，挂进 `AgentMarketPage` 的 `mine` 分支（在 `MyPacksView` 与 `PackDraftsView` 之间）。
3. 回滚：偏好键是新增的，删除代码即回到原行为；已存的隐藏集成为无主 KV，无副作用（可留可清）。
   不需要数据迁移，不需要运行时重启。

## Open Questions

- 清单每行是否还应显示「生效模型」与「最近一次回合结果（ok/failed）」？这两个事实在舰队投影已有，
  但 catalog 条目今天不带；若要做，属于后续增量（不改本变更的接口形状）。