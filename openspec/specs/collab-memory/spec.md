# collab-memory Specification

## Purpose

长期记忆与知识库回写/检索（`collab-memory/1`）：把已验证里程碑、摘要/周报与决策按 `digestId` 幂等沉淀到永忆（fd-memory）与文档库，携带 narrativeId/eventIds/standardVersions/tenant/as_of provenance；内容修订按 supersede-not-delete 关联旧页；context pack 与看板按租户隔离检索并显式 degraded/unavailable，检索可审计；适配器失败记录可重试且不破坏叙事同步。

## Requirements



### Requirement: 长期记忆摘要模型、稳定 provenance 与引用

系统 SHALL 定义 `collab-memory/1` 摘要模型：归一化叙事摘要或交互 profile 摘要，生成稳定 `digestId`、`contentHash`（规范化 JSON SHA-256，与数组顺序无关）与固定 `metadata` 字段 `digestId/narrativeId/tenant/as_of/kind/eventIds/standardVersions/source`（profile 摘要另带 profileId/profileVersion）。同一 `digestId` 对应内容不可变；内容变化 MUST 使用新 `digestId`。系统 MUST 产出稳定引用 `memory:collab:<tenant>:<digestId>` 与 `knowledge:collab:<tenant>:<digestId>`，且写回 payload MUST 携带上述 metadata 与 `supersedes` 指针；未取得结果时 MUST 不编造引用。

#### Scenario: 同一摘要同 hash 且元数据完整
- **WHEN** 对同一叙事摘要（事件/标准顺序打乱）两次归一，并构造 memory/knowledge 写回 payload
- **THEN** 两次 `contentHash` 与规范化 JSON 完全一致；metadata 含 `digestId/narrativeId/tenant/as_of/eventIds/standardVersions`；memory 引用为 `memory:collab:<tenant>:<digestId>`、knowledge 引用为 `knowledge:collab:<tenant>:<digestId>`；写回参数携带 `supersedes`

### Requirement: digestId 幂等回写、冲突拒收与修订 supersede-not-delete

系统 SHALL 在共享 PostgreSQL 5432（facet 库）维护 `collab_memory_jobs`（唯一 `(tenant_id,digest_id,target)`）、`collab_memory_entries`（唯一 `(tenant_id,target,digest_id)`）与 `collab_memory_retrievals`。适配器成功前 MUST 不写 active entry；同 digestId 同 hash 重复回写 MUST 返回 `duplicate:true` 且不重复调用适配器；同 digestId 内容不同 MUST 返回 `conflict` 且不覆盖任何条目；新 digestId 回写同一叙事同 target 时 MUST 将旧 active 条目标 `superseded` 并写 `superseded_by_digest_id/superseded_at`，旧条目 MUST 保留不被删除。缺 PG MUST 返回 `COLLAB_MEMORY_PG_REQUIRED`。

#### Scenario: 重复回写幂等、内容修订关联旧页
- **WHEN** 同一 digestId 连续回写两次，再以新 digestId 回写修改后的摘要，并尝试以同 digestId 提交不同内容
- **THEN** 首次成功、第二次 duplicate 且适配器只调用一次；新 digestId 成功后旧 entry 为 superseded 并指向新 digestId，旧行仍在；同 digestId 不同内容返回 conflict 且原 active 不变

### Requirement: 适配器失败记录可重试且不破坏叙事同步

系统 SHALL 逐 target 调用可注入适配器（默认 memory 使用 fd-memory MCP 与 steward 岗位令牌，knowledge 使用本地 PG 文档库）。单个适配器失败 MUST 记录 `failed` job 与 `last_error/attempts`、不写 active entry、不伪造成功；写回 API MUST 返回 `status:"partial|failed"` 与 `retriable:true` 而非抛错破坏调用方。重试 MUST 仅针对失败/待处理 target，从 job 已存内容重建摘要，成功后将 attempts 累加并补写 entry。

#### Scenario: 一个 target 失败可显式重试
- **WHEN** memory 适配器失败而 knowledge 成功执行一次回写，再用恢复后的适配器对同一 digest 重试
- **THEN** 首次响应 status=partial、retriable=true，memory job=failed 且无 memory active entry、knowledge 已成功；重试后 memory attempts=2 且成功、entry 为 active、整体 job 全部成功

### Requirement: 租户/权限隔离检索、引用与显式降级

系统 SHALL 在检索与 context pack 中强制按 `tenantId` 过滤条目与审计，跨租户非 platform-admin MUST 返回 403 `COLLAB_MEMORY_CROSS_TENANT`；检索 MUST 只返回相关条目（同 narrativeId 或关键词/标准命中），superseded 条目仅显式 `includeSuperseded` 时纳入并降权。系统 MUST 输出显式检索 descriptor：正常 `ok`；适配器不可用但本租户有索引引用时 `degraded` 并附来源状态/原因；不可用且无引用时 `unavailable` 且 `citations=[]`。每次检索 MUST 写入 `collab_memory_retrievals` 审计（tenant/actor/profile/query/status/sources/refs），且在 context pack 中审计 id MUST 不改变内容寻址包版本。

#### Scenario: 两租户共享叙事互不泄露且降级不伪造
- **WHEN** 租户 Alpha 写入含敏感词的 digest，租户 Beta 以同一 narrativeId 检索；再让适配器不可用分别检索已有索引与空租户
- **THEN** Beta 检索/context pack 仅得到本租户引用且不含 Alpha 敏感内容；有索引租户返回 degraded + 本租户引用；空租户返回 unavailable 与空引用；每次检索可在 retrievals 按租户审计且 Alpha/Beta 审计互不可见

### Requirement: HTTP / CLI 与看板消费入口

系统 SHALL 提供 `POST /api/collab/memory/writeback|retry`、`GET /api/collab/memory/writebacks|retrievals|search|stats` 与 `facet collab-memory <writeback|retry|search|list|retrievals|stats>` CLI；匿名 MUST 401、缺 PG MUST 503、非法参数 400、跨租户 403、不存在 404、同 digestId 内容冲突不覆盖（`conflict`、不重试）。`/work-narratives` 看板 MUST 展示「长期记忆与知识引用」面板（ok/degraded/unavailable、来源健康、引用 provenance、审计状态）并允许对摘要执行回写且显式提示幂等/部分失败。

#### Scenario: API/CLI/看板真实可跑且错误码正确
- **WHEN** 通过真实 HTTP/CLI 执行回写、重复回写、冲突、跨租户检索、stats 与 retrievals，并在看板打开叙事与触发回写
- **THEN** 各响应状态/错误码符合约定，重复回写 duplicate、同 digestId 改内容按 target 返回 `conflict` 不覆盖、跨租户 403；看板面板显示真实检索/引用或显式降级状态，不把失败渲染为成功
