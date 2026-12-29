# 版本化 Ability 层：发布通道与消费可见面

> 代码：`packages/facet-kernel/src/ability.js`（纯解析）、`lib/ability-store.js`（持久化）、`facet/ability-routes.js`（HTTP）、`facet/acp-chat.js` + `facet/acp-credential-provider.js`（ACP 会话挂载与凭证）
> 可见面：`web/src/components/domain/AbilityCatalogView.tsx`（`#/abilities`）、`web/src/lib/abilities-client.ts`

## 1. 对象模型

Ability 是独立、不可变、可版本化的交付对象（`schema: ability/1`）：manifest 包含 `id / version / name / description / contract / skills / mcpServers / permissions`，可选 `compatibility: { breaking: boolean, notes?: string }`，发布后写入 `ability_versions`，同版本不同 digest 会被 `409 ability_version_immutable` 拒绝。Pack 与智能体只持 `abilityRefs: [{ id, range, channel? }]`；运行时在回合/任务边界解析成 `ability-mount/1` 快照（含每个 ability 的 digest 与集合 digest）。

### 大版本兼容门禁

- `validateAbilityManifest` 校验可选 `compatibility` 对象：`breaking` 必须是 boolean，`notes` 若提供必须是 string，否则返回 `ABILITY_COMPATIBILITY_INVALID`。
- `store.publish` 在写入前检查该 ability 已发布版本的 major：新版本 major 高于既有最高 major 时，manifest 必须声明 `compatibility.breaking === true`，否则抛 `ABILITY_BREAKING_CHANGE_UNDECLARED`（HTTP 400，响应 `error: "ability_breaking_change_undeclared"`，`details: { prevMajors, nextVersion }`）。
- 首次发布（如 `1.0.0`）与同 major 的 minor/patch 发布不受影响；声明 `breaking: true` 后允许发布，发布响应回带 `compatibility`。门禁只拒绝未声明的破坏性大版本，不做自动兼容性 diff。

通道是可变指针，版本本身不可变：

- `stable`：默认通道；`POST /api/abilities` 发布非 prerelease 且 semver 更大时自动前移。
- `canary` 等命名通道：可显式指定，不影响 `stable`。
- 通道指针可显式移动，无需重新发布版本或修改任何消费方。

## 2. HTTP API（`/api/abilities*`）

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/abilities` | 公开读 | 列出能力摘要（latest/stable/digest/updatedAt） |
| GET | `/api/abilities/stats` | 公开读 | 只读运营聚合（见下）；支持可选 `?now=` 固定 30 天窗口基准 |
| GET | `/api/abilities/:id[?version=]` | 公开读 | 能力详情、版本列表与通道指针 |
| GET | `/api/abilities/:id/versions/:version` | 公开读 | 不可变版本记录 |
| POST | `/api/abilities/validate` | 公开 | 校验 manifest |
| POST | `/api/abilities` | creators/platform/admin | 发布不可变版本（`channel` 默认 stable）；跨 major 需 `compatibility.breaking: true` |
| POST | `/api/abilities/resolve` | 公开 | 把 refs 或 packId 解析为 mount 快照 |
| GET | `/api/abilities/mounts?abilityId=&limit=` | 公开读 | 列出已记录的挂载消费方（可按 ability 过滤） |
| GET | `/api/abilities/mounts/:id` | 公开读 | 查看挂载快照与刷新事件 |
| POST | `/api/abilities/mounts/:id/refresh` | 公开（宿主鉴权面） | 按当前通道指针重新解析挂载 |
| PUT | `/api/abilities/:id/channels/:channel` | creators/platform/admin | 显式晋级/回滚通道指针；请求体 `{ version, reason? }` |
| GET | `/api/abilities/channels/events?abilityId=&channel=&limit=` | 公开读 | append-only 通道指针变更审计 |
| GET/POST | `/api/abilities/relations` | 读公开 / 写 creators/platform/admin | append-only 能力谱系 |
| GET | `/api/abilities/executions*` | 公开读 | 派生执行快照 |

通道移动规则：

- `stable` 只能指向非 prerelease 版本（否则 `400 ability_channel_prerelease`）。
- 保留通道名 `latest` 不可显式写入（由 `latest_version` 派生）。
- 目标是已发布版本，不存在报 `404 ability_version_not_found`。
- 指针不变时返回 `unchanged: true`，不追加审计；变更则追加 `ability_channel_events` 一行（`fromVersion / toVersion / reason / actor / at`）。
- 移动 `stable` 同时更新 `abilities.stable_version`；常驻 ACP 会话在下一回合 `refreshMount` 自动看到新版本，派生任务下次解析直接生效。

### 运营统计（只读）

`store.getStats({ now })` 用只读查询聚合，`GET /api/abilities/stats` 返回 `{ ok: true, stats }`（`cache-control: no-store`）：

- `abilities: { total, deprecated, byDomain }`（无 domain 计入 `unassigned`）
- `versions: { total }`
- `channels: { total, byChannel }`（按 `ability_channels` 行聚合）
- `mounts: { total, resident, spawn, byAbility: [{ id, mounts }] }`（按 mount 快照中的 ability 去重计数）
- `executions: { total, last30d, byHarness }`（`last30d` 仅统计 `now` 往前 30 × 24h 内的 `created_at`；无 harness 计入 `unknown`）
- `channelEvents`（总数）、`relations`（总数）

Store 抛出的错误由路由层统一透传：`error` 为小写错误码，`message` 为错误消息，`details` 原样返回数组或对象（如兼容门禁的 `{ prevMajors, nextVersion }`）。

## 3. `#/abilities` 可见面

- 顶部 **运营摘要**（`AbilityOpsSummary.tsx`）：调用 `getVersionedAbilityStats()` 展示 abilities / versions / mounts / executions 精简指标与按 harness 的执行分布；统计不可用时降级为提示文案，不阻塞注册表。
- 注册表列表/展开：版本、契约、技能/MCP/权限、谱系。
- 展开后新增：
  - 通道指针与**通道变更记录**（最近 10 条，含操作者与原因）。
  - **已挂载消费方**（agentId、resident/spawn、锁定版本、digest、最近刷新时间）。
  - 对具备 creators/platform/admin 组的已登录用户显示 **稳定版通道** 切换控件：选择非 prerelease 版本、填写可选原因并移动 `stable`，随后刷新列表与变更记录。

## 4. ACP chat 模型凭证链路

`facet/acp-credential-provider.js` 在 `registerAcpChatRoutes` 中按需启用：

- 条件：`SUB2API_MINT_GROUP_ID_ACP` 已配置，且存在 `SUB2API_MINT_KEY` 或 `SUB2API_ADMIN_KEY`，且部署 env 未显式提供 `ANTHROPIC_AUTH_TOKEN`/`ANTHROPIC_API_KEY`。
- 会话创建时把登录用户 `ownerEmail` 写入 `acp-chat/<id>.json`（不进入 API 摘要）。
- 启动 `claude-code`（及其 ACP 别名）会话前：通过 `fd-payments` 的 `createGatewayAdmin` 按邮箱找到网关用户，为其铸造一次 ACP 组 key（进程内按邮箱缓存），并把 `ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY / ANTHROPIC_MODEL`（`record.model || LLM_MODEL || DEFAULT_MODEL`）覆盖到子进程 env。
- 网关不可用/未找到用户/铸造失败时只告警并返回 `null`，不阻塞会话启动。

## 5. 测试

```bash
node --test packages/facet-kernel/src/ability.test.js
node --test lib/ability-store.test.js
node --test facet/ability-routes.test.mjs
node --test web/src/lib/abilities-client.test.mjs
node --test facet/acp-credential-provider.test.mjs
node --test facet/acp-chat.test.mjs
node scripts/rbac-host-wire-gen.mjs --check
openspec validate ability-observability-and-compat --strict
```
