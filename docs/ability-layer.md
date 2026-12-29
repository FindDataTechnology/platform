# 版本化 Ability 层：发布通道、生命周期与消费运行时

> 代码：`packages/facet-kernel/src/ability.js`（纯解析）、`lib/ability-store.js`（持久化）、`lib/ability-contract.js`（运行时契约）、`facet/ability-routes.js`（HTTP）、`facet/acp-chat.js` + `facet/acp-credential-provider.js`（ACP 常驻会话）、`facet/cli/work-session.mjs`（spawn 任务运行时）
> 可见面：`web/src/components/domain/AbilityCatalogView.tsx` + `AbilityOpsSummary.tsx`（`#/abilities`）、`web/src/lib/abilities-client.ts`

## 1. 对象模型

Ability 是独立、不可变、可版本化的交付对象（`schema: ability/1`）：manifest 包含 `id / version / name / description / contract / skills / mcpServers / permissions / compatibility`，发布后写入 `ability_versions`，同版本不同 digest 会被 `409 ability_version_immutable` 拒绝。Pack 与智能体只持 `abilityRefs: [{ id, range, channel? }]`；运行时在回合/任务边界解析成 `ability-mount/1` 快照（含每个 ability 的 digest 与集合 digest）。

通道是可变指针，版本本身不可变：

- `stable`：默认通道；`POST /api/abilities` 发布非 prerelease 且 semver 更大时自动前移。
- `canary` / `custom` 等命名通道：可显式指定，不影响 `stable`。
- 通道指针可显式移动，无需重新发布版本或修改任何消费方。

版本生命周期附加在不可变版本之上（不改变 digest）：

- `active`（默认）/ `deprecated` / `archived` / `retired`，通过 `POST /api/abilities/:id/versions/:version/lifecycle` 设置；`replacedBy` 支持同 ability 的版本简写（如 `"1.1.0"`）。
- range 解析只选 `active`；固定通道 / 精确版本命中非 `active` 版本时返回 lifecycle 错误（`replacedBy` 附在 details 中）。
- 挂载刷新时若绑定范围内只剩 deprecated 版本：保留旧快照并记录 `retained` 事件，响应带 `retained: true, warning`；archived/retired 仍直接拒绝。
- 通道指针不能指向非 `active` 版本。

破坏性兼容声明：跨 major 发布（下一 major 高于已有最高 major）必须带 `compatibility: { breaking: true, notes? }`，否则 `400 ability_breaking_change_undeclared`。

## 2. HTTP API（`/api/abilities*`）

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/abilities` | 公开读 | 列出能力摘要（latest/stable/digest/updatedAt） |
| GET | `/api/abilities/:id[?version=]` | 公开读 | 能力详情、版本列表（带 lifecycle）与通道指针 |
| GET | `/api/abilities/:id/versions/:version` | 公开读 | 不可变版本记录 |
| GET/POST | `/api/abilities/:id/versions/:version/lifecycle` | 读公开 / 写 creators/platform/admin | 查看/设置版本 lifecycle（`status/replacedBy/reason`） |
| POST | `/api/abilities/validate` | 公开 | 校验 manifest（含 `compatibility.breaking` 布尔约束） |
| POST | `/api/abilities` | creators/platform/admin | 发布不可变版本（`channel` 默认 stable） |
| POST | `/api/abilities/resolve` | 公开 | 把 refs 或 packId 解析为 mount 快照 |
| GET | `/api/abilities/mounts?abilityId=&agentId=&mode=&version=&limit=&offset=` | 公开读 | 分页列出挂载消费方，响应带 `count/total/limit/offset/hasMore` 与 `stale/staleAbilities`（与当前 stable 对比） |
| GET | `/api/abilities/mounts/:id` | 公开读 | 查看挂载快照与刷新事件 |
| POST | `/api/abilities/mounts/:id/refresh` | 公开（宿主鉴权面） | 按当前通道指针重新解析挂载；耗尽保留时返回 `retained/warning` |
| POST | `/api/abilities/mounts/refresh` | creators/platform/admin | 批量按 `{abilityId?, agentId?, dryRun?, limit?}` 刷新；dryRun 只报告不写库 |
| PUT | `/api/abilities/:id/channels/:channel` | creators/platform/admin | 显式晋级/回滚通道指针；请求体 `{ version, reason? }` |
| GET | `/api/abilities/channels/events?abilityId=&channel=&limit=` | 公开读 | append-only 通道指针变更审计 |
| GET/POST | `/api/abilities/relations` | 读公开 / 写 creators/platform/admin | append-only 能力谱系（`deprecate/archive/retire` 可带替代目标约束） |
| GET | `/api/abilities/stats` | 公开读 | 观测聚合：abilities/versions/channels/mounts/executions(30 天, 按 harness)/channelEvents/relations |
| GET | `/api/abilities/executions*` | 公开读 | 派生执行快照 |

通道移动规则：

- `stable` 只能指向非 prerelease 版本（否则 `400 ability_channel_prerelease`）。
- 保留通道名 `latest` 不可显式写入（由 `latest_version` 派生）。
- 目标是已发布版本，不存在报 `404 ability_version_not_found`；非 active 版本报 lifecycle 冲突。
- 指针不变时返回 `unchanged: true`，不追加审计；变更则追加 `ability_channel_events` 一行（`fromVersion / toVersion / reason / actor / at`）。
- 移动 `stable` 同时更新 `abilities.stable_version`；常驻 ACP 会话在下一回合 `refreshMount` 自动看到新版本，派生任务下次解析直接生效。

## 3. 运行时能力契约

`lib/ability-contract.js` 在挂载快照之上评估声明式契约，`lib/ability-context.js` 把结果追加为 `## 能力契约状态` 段落：

- required MCP：manifest 中 `mcpServers` 标 `required: true` 的项必须能解析到运行时 MCP 计划（`resolved` / `rows`），否则 `mcp_unresolved`；可选 MCP 未接线只在摘要中标记，不阻断。
- 权限：只有调用方提供 `grantedPermissions` 时才评估（缺失报 `permission_missing`，否则 `permissionsEvaluated=false` 不假装通过）；spawn 任务读取 `task.card.grantedPermissions` 或 `FACET_ABILITY_GRANTED_PERMISSIONS`（逗号分隔），ACP 会话读取 `record.grantedPermissions` 或同名环境变量。
- 阻断：常驻 ACP 会话在 `#prepareAbilityTurn` 阶段评估，契约不满足时不打开 ACP session，抛带 `code: ABILITY_CONTRACT_VIOLATION` 与 `meta.contract` 的错误；spawn 运行时在开工作会话前同样抛 `ABILITY_CONTRACT_VIOLATION`。
- 通过时：ACP 回合 `contextMeta.abilityContract` / spawn `abilityContext.contract` 带摘要，同时 prompt 注入契约状态。

## 4. `#/abilities` 可见面

- 注册表列表/展开：版本（带 lifecycle 后缀）、契约、技能/MCP/权限、谱系。
- 展开后新增：
  - 通道指针与**通道变更记录**（最近 10 条，含操作者与原因）。
  - **已挂载消费方**（agentId、resident/spawn、锁定版本、digest、最近刷新时间、stale 徽标）；支持批量刷新 dry-run/执行，以及 `canary`/`custom` 通道指针控件。
  - 版本 **lifecycle 管理** 控件（状态/替代版本/原因/应用）。
  - 对具备 creators/platform/admin 组的已登录用户显示 **稳定版通道** 切换控件：选择非 prerelease 版本、填写可选原因并移动 `stable`，随后刷新列表与变更记录。
- 顶部 **运营摘要**（`AbilityOpsSummary`）：ability/版本/通道/挂载/30 天执行（resident/spawn 与按 harness）/通道事件/谱系/弃用版本计数。

## 5. 领域目录导入

`scripts/ability-domain-import.mjs` 从 `web/public/domains.json` 的 `abilities` 声明与 skills 目录（`--skills-dir` 可多次，或 `FACET_ABILITY_SKILLS_DIRS`；也可经 `/api/skills-catalog/:name/content` 兜底）生成/应用 ability manifest：

```bash
node scripts/ability-domain-import.mjs --skills-dir "$HOME/finddata/fd-vertical-packs/skills" --report /tmp/ability-domain-import-report.json
node scripts/ability-domain-import.mjs --skills-dir "$HOME/finddata/fd-vertical-packs/skills" --base-url http://127.0.0.1:3155 --token "$TOKEN" --user owner@example.com --apply
```

- 默认 dry-run，报告格式 `ability-import-report/1`：`totals { declared, ready, blocked, missingSkills }`、逐项 `items`（状态/缺失 skills 或 declared MCP/digest）与 `packBindings`；本地技能缺失时记入 blocked 而不是猜测内容。
- `--apply` 先按 id+version 检查是否已存在（存在则 skip），只 POST `ready` 项；任一失败非零退出。
- 领域 catalog 的 MCP 会聚合进 manifest `mcpServers`（`{registryName, allowTools}`），不自动标 `required`。

## 6. ACP chat 模型凭证链路

`facet/acp-credential-provider.js` 在 `registerAcpChatRoutes` 中按需启用：

- 条件：`SUB2API_MINT_GROUP_ID_ACP` 已配置，且存在 `SUB2API_MINT_KEY` 或 `SUB2API_ADMIN_KEY`，且部署 env 未显式提供 `ANTHROPIC_AUTH_TOKEN`/`ANTHROPIC_API_KEY`。
- 会话创建时把登录用户 `ownerEmail` 写入 `acp-chat/<id>.json`（不进入 API 摘要）。
- 启动 `claude-code`（及其 ACP 别名）会话前：通过 `fd-payments` 的 `createGatewayAdmin` 按邮箱找到网关用户，为其铸造一次 ACP 组 key（进程内按邮箱缓存），并把 `ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY / ANTHROPIC_MODEL`（`record.model || LLM_MODEL || DEFAULT_MODEL`）覆盖到子进程 env。
- 网关不可用/未找到用户/铸造失败时只告警并返回 `null`，不阻塞会话启动。

## 7. 本地离线 ACP 闭环验证

`scripts/ability-acp-local-loop.mjs` 用临时数据库 + 127.0.0.1 stub 网关 + 假 ACP 子进程跑完整链路，不触外网、不读生产凭据：

```bash
node scripts/ability-acp-local-loop.mjs --json
node --test test/ability-acp-local-loop.test.mjs
```

- 流程：发布 `local-loop-ability` 1.0.0 → 1.1.0（canary，stable 保持 1.0.0）→ 绑定 `{ range: "*", channel: "stable" }` 的 `AcpChatSession` 首回合注入 V1 内容与契约 → 经 `createAcpCredentialProvider` + stub sub2api 铸造 key，fake agent 读到 stub `ANTHROPIC_BASE_URL`、minted token 与模型名 → `setChannel stable→1.1.0` 后同一会话/同 mountId 下一回合无感刷新 V2（digest 变化）→ stable 回滚 1.0.0 后恢复 V1/digest。
- 覆盖 `claude-code` 与 `doubao-acp` 两个 harness 名；`doubao-acp` 仅用一个薄映射走 provider 的 Anthropic 线槽，以验证同一 `AcpChatSession` 的凭证注入合并逻辑，未改生产 provider 的 harness 白名单。
- 输出 `{ ok, checks, digests, harnesses }`；任一步失败以非零退出并列出 checks；session/stub server/临时目录在 finally 关闭清理。
- 边界：这是运行时装配与通道刷新的离线回归，不替代真实 ACP CLI（`doubao-acp`）和真实网关的线上验证。

## 8. 测试

```bash
node --test packages/facet-kernel/src/ability.test.js lib/ability-store.test.js facet/ability-routes.test.mjs
node --test lib/ability-contract.test.js lib/ability-context.test.mjs
node --test facet/acp-chat.test.mjs facet/acp-credential-provider.test.mjs
node --test facet/cli/work-session.test.mjs
node --test scripts/ability-domain-import.test.mjs test/ability-acp-local-loop.test.mjs
node scripts/rbac-host-wire-gen.mjs --check
npm run check:locales
```