# Design: ability-v2-closeout

## 设计要点

- **RBAC 单点裁决**：写路由不各自判断组名，而调用 `decideAbilityWrite`；策略来自宿主传入的 `rbac.store.livePolicies()`，每次请求读取不缓存，撤销即时生效。没有命中策略（`default-allow`）不能直接放行，继续走旧组白名单保证向后兼容；策略求值异常返回 `403 rbac_error`，不回退放行。
- **授权来源优先级**：`record/card` 由调用方显式传入，优先级最高；其次持久化 `ability_grants`（agent/pack 合并去重）；再次环境变量 `FACET_ABILITY_GRANTED_PERMISSIONS`；都没有时 `none` 表示「不评估权限」。显式空数组视为已授权但为空，压过环境变量。
- **事件只增不改**：`ability_contract_events` 记录成功与阻断；observability 失败不阻断会话。统计由只读聚合生成，不维护二级缓存表。
- **pack 回写保守合并**：只追加缺失的 ready ability id，保留既有 ref 的顺序/range/channel；blocked 永不写；dry-run 不写盘；apply 原子替换；找不到本地 manifest 明确失败而不是创建新文件。
- **巡检确定性**：复用 store 的 `refreshMounts({ dryRun })` 与 `getStats`，零额外状态；dry-run 不写库不写事件。
- **CLI 复用 store 语义**：`channel`/`lifecycle`/`mount refresh` 不直接写 SQL，保证与 HTTP 路由同一套校验和审计事件。

## 取舍与回滚

- 不做自动回滚与依赖图：先建立可观测与可审计闭环，避免引入未验证的策略引擎。
- 回滚：各变更均可按文件回退；新增表为独立表，旧代码忽略即可；`--write-pack-refs` 仅在显式 apply 时改本地 manifest，可用 git checkout 恢复。
