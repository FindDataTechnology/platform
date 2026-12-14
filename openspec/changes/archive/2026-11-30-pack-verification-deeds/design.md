# Design

## Context

见 proposal。`pack-deeds-evidence` 已定义实绩读面与 `deriveDeeds`（接受 `benchRuns`），但无生产着与存储。

## Decisions

- **D1 存储放在市场注册库**（`gateway/packs.js` 的 SQLite），与 pack 版本/订阅同库：验证是**条目级**事实，应跨 cell 存活，任何 cell 都能读到。
- **D2 写入走服务凭据内部端点**：与既有 `packs-internal-routes` 同一把钥匙，不新增公开写面；知验台 / run-card 验证器用同一凭据写入。
- **D3 读取并入市场 `/api/packs/:id/deeds` 的 `benchRuns`**：复用既有 `deriveDeeds` 与登录/可见性门，读面不新增端点。
- **D4 append-only 且默认空**：不播种、不回填；无记录即空态，符合「不伪造」纪律。
- **D5 链探针**：`scripts/probe-pack-verification.mjs` 走同凭据写一条再读回，四态退出（0 通过 / 1 失败 / 2 缺配置）。

## Risks / Trade-offs

- 表只增不减 → 需要保留策略；当前读取限最近 5 条，写入量预期低，暂不加裁剪。
- 验证语义依赖调用方诚实；平台只存 `passed` 布尔与证据引用，不解释证据内容。

## Migration Plan

新表 `CREATE TABLE IF NOT EXISTS`，无数据迁移；无记录时行为与现状一致。
