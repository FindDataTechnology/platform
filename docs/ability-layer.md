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

### 版本生命周期

版本生命周期是不可变 manifest 之外的 append-only 关系事件（`ability_relations` 的 `deprecate` / `archive` / `retire`），不修改已发布 manifest 与 digest：

- 状态优先级 `retired > archived > deprecated > active`；同优先级取最新事件；无关系时若 `manifest.deprecated === true` 则视为 `deprecated`。
- `deprecate` 允许可选的 `to` 作为替代版本（`replacedBy`）；`archive` / `retire` 同样可携带可选替代版本。
- **新解析只选 active 版本**：`resolveAbilityBindings` 接受 `lifecycleById`（键 `"<id>@<version>"`，值 `{ status, replacedBy }`）；满足 range 的版本全部不可用时返回结构化错误（含 `lifecycle.status`、`replacedBy`），而不是 "no version satisfies"。
- **只有 deprecated 可在刷新时保留旧挂载**：`refreshMount` 在无活跃匹配且失败全部因 `deprecated`、旧快照未命中 `archived`/`retired` 时保留旧快照，返回 `{ retained: true, changed: false, warning }` 并记录 `retained` mount event；`archived` / `retired` 仍抛 `404 unable to refresh`（`ABILITY_RESOLVE_FAILED`）。若存在满足 range 的活跃新版本则正常升级。
- **通道不得指向非 active 版本**：`setChannel` 对 deprecated/archived/retired 目标返回 `409 ability_version_unavailable`。

## 2. HTTP API（`/api/abilities*`）

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/abilities` | 公开读 | 列出能力摘要（latest/stable/digest/updatedAt） |
| GET | `/api/abilities/stats` | 公开读 | 只读运营聚合（见下）；支持可选 `?now=` 固定 30 天窗口基准 |
| GET | `/api/abilities/:id[?version=]` | 公开读 | 能力详情、版本列表（含 `lifecycle` / `replacedBy`）、通道指针与当前版本生命周期 |
| GET | `/api/abilities/:id/versions/:version` | 公开读 | 不可变版本记录（含 `lifecycle` / `replacedBy`） |
| GET | `/api/abilities/:id/versions/:version/lifecycle` | 公开读 | 当前版本生命周期 `{ status, replacedBy, reason, at, relationId }` |
| POST | `/api/abilities/:id/versions/:version/lifecycle` | creators/platform/admin | 追加生命周期事件，body `{ status: "deprecated"\|"archived"\|"retired", replacedBy?, reason? }`；返回 `lifecycle` 与 `ability` |
| POST | `/api/abilities/validate` | 公开 | 校验 manifest |
| POST | `/api/abilities` | creators/platform/admin | 发布不可变版本（`channel` 默认 stable）；跨 major 需 `compatibility.breaking: true` |
| POST | `/api/abilities/resolve` | 公开 | 把 refs 或 packId 解析为 mount 快照 |
| GET | `/api/abilities/mounts?abilityId=&agentId=&mode=&version=&limit=&offset=` | 公开读 | 分页列出挂载消费方，响应带 `count/total/limit/offset/hasMore` 与 `stale/staleAbilities`（与当前 stable 对比） |
| GET | `/api/abilities/mounts/:id` | 公开读 | 查看挂载快照与刷新事件 |
| POST | `/api/abilities/mounts/:id/refresh` | 公开（宿主鉴权面） | 按当前通道指针重新解析挂载；响应含 `retained` / `warning` |
| POST | `/api/abilities/mounts/refresh` | creators/platform/admin | 批量按 `{abilityId?, agentId?, dryRun?, limit?}` 刷新；dryRun 只报告不写库 |
| PUT | `/api/abilities/:id/channels/:channel` | creators/platform/admin | 显式晋级/回滚通道指针；请求体 `{ version, reason? }` |
| GET | `/api/abilities/channels/events?abilityId=&channel=&limit=` | 公开读 | append-only 通道指针变更审计 |
| GET/POST | `/api/abilities/relations` | 读公开 / 写 creators/platform/admin | append-only 能力谱系（`split/merge/rename/replace/deprecate/archive/retire`） |
| GET | `/api/abilities/executions*` | 公开读 | 派生执行快照 |

通道移动规则：

- `stable` 只能指向非 prerelease 版本（否则 `400 ability_channel_prerelease`）。
- 保留通道名 `latest` 不可显式写入（由 `latest_version` 派生）。
- 目标是已发布且 `active` 的版本，不存在报 `404 ability_version_not_found`，非 active 报 `409 ability_version_unavailable`。
- 指针不变时返回 `unchanged: true`，不追加审计；变更则追加 `ability_channel_events` 一行（`fromVersion / toVersion / reason / actor / at`）。
- 移动 `stable` 同时更新 `abilities.stable_version`；常驻 ACP 会话在下一回合 `refreshMount` 自动看到新版本，派生任务下次解析直接生效。
- `POST /api/abilities/:id/versions/:version/lifecycle` 需要 creators/platform/admin 组；断言/校验失败返回 401/403/400，不存在的版本返回 404；`replacedBy` 接受 `{ abilityId, version }` 或 `"id@version"` 且目标版本必须存在；重复同一事件返回 200 `unchanged: true`，首次或新增返回 201。

### 通道治理与挂载观察

- `listMounts` 支持 `abilityId / agentId / mode / version / limit / offset` 过滤与 `countMounts` 总数；每条挂载带 `stale/staleAbilities`，与 ability 当前 `stableVersion` 对比得出。
- `refreshMounts({ abilityId, agentId, dryRun, limit })` 批量重解析挂载；`dryRun` 不写库、不写事件，只返回将变化的摘要。
- 单挂载刷新耗尽保留时返回 `retained: true, warning`；`#/abilities` 用 stale 徽标 + 批量刷新控件暴露这些能力。

### 运行时能力契约

`lib/ability-contract.js` 在挂载快照之上评估声明式契约，`lib/ability-context.js` 把结果追加为 `## 能力契约状态` 段落：

- required MCP：manifest 中 `mcpServers` 标 `required: true` 的项必须能解析到运行时 MCP 计划（`resolved` / `rows`），否则 `mcp_unresolved`；可选 MCP 未接线只在摘要中标记，不阻断。
- 权限：只有调用方提供 `grantedPermissions` 时才评估（缺失报 `permission_missing`，否则 `permissionsEvaluated=false` 不假装通过）；spawn 任务读取 `task.card.grantedPermissions` 或 `FACET_ABILITY_GRANTED_PERMISSIONS`（逗号分隔），ACP 会话读取 `record.grantedPermissions` 或同名环境变量。
- 阻断：常驻 ACP 会话在 `#prepareAbilityTurn` 阶段评估，契约不满足时不打开 ACP session，抛带 `code: ABILITY_CONTRACT_VIOLATION` 与 `meta.contract` 的错误；spawn 运行时在开工作会话前同样抛 `ABILITY_CONTRACT_VIOLATION`。
- 通过时：ACP 回合 `contextMeta.abilityContract` / spawn `abilityContext.contract` 带摘要，同时 prompt 注入契约状态。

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
- 版本行显示 `lifecycle` 徽标（deprecated/archived/retired）与替代版本 `replacedBy`；当前查看版本在详情头部显示生命周期状态。
- 展开后新增：
  - 通道指针与**通道变更记录**（最近 10 条，含操作者与原因）。
  - **已挂载消费方**（agentId、resident/spawn、锁定版本、digest、最近刷新时间、stale 徽标）；可管理用户可对当前 ability 批量刷新挂载（dry-run 预览 / 执行）并查看摘要。
  - 对具备 creators/platform/admin 组的已登录用户显示 **稳定版通道** 切换控件：仅可选择 active 的非 prerelease 版本、填写可选原因并移动 `stable`，以及 `canary`/自定义通道名与版本的切换控件，随后刷新列表与变更记录。
  - 对可管理用户显示 **版本生命周期** 控件：选择 `deprecated` / `archived` / `retired`、可选替代版本 `replacedBy` 与原因，调用 `POST /api/abilities/:id/versions/:version/lifecycle` 并刷新详情、谱系与注册表。

## 4. ACP chat 模型凭证链路

`facet/acp-credential-provider.js` 在 `registerAcpChatRoutes` 中按需启用：

- 条件：`SUB2API_MINT_GROUP_ID_ACP` 已配置，且存在 `SUB2API_MINT_KEY` 或 `SUB2API_ADMIN_KEY`，且部署 env 未显式提供 `ANTHROPIC_AUTH_TOKEN`/`ANTHROPIC_API_KEY`。
- 会话创建时把登录用户 `ownerEmail` 写入 `acp-chat/<id>.json`（不进入 API 摘要）。
- 启动 `claude-code`（及其 ACP 别名）会话前：通过 `fd-payments` 的 `createGatewayAdmin` 按邮箱找到网关用户，为其铸造一次 ACP 组 key（进程内按邮箱缓存），并把 `ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY / ANTHROPIC_MODEL`（`record.model || LLM_MODEL || DEFAULT_MODEL`）覆盖到子进程 env。
- 网关不可用/未找到用户/铸造失败时只告警并返回 `null`，不阻塞会话启动。

## 5. 测试

```bash
node --test packages/facet-kernel/src/ability.test.js lib/ability-store.test.js facet/ability-routes.test.mjs
node --test lib/ability-contract.test.js lib/ability-context.test.mjs
node --test facet/acp-chat.test.mjs facet/acp-credential-provider.test.mjs
node --test facet/cli/work-session.test.mjs
node --test web/src/lib/abilities-client.test.mjs
node --test scripts/test-ability-domain-import.mjs test/ability-acp-local-loop.test.mjs
node scripts/rbac-host-wire-gen.mjs --check
npm run check:locales
openspec validate ability-lifecycle-gates --strict
```

## 6. 领域 ability 导入（ability-domain-import）

`scripts/ability-domain-import.mjs` 把 `web/public/domains.json` 的领域 ability 声明迁成确定性的 `ability/1` manifest 与一份如实报缺口的迁移报告；默认 dry-run，不修改 `domains.json`、pack manifest 或 ability store。

### 命令

```bash
# dry-run：本地技能目录定位 <skill>/SKILL.md，报告写文件（stdout 为 totals 摘要）
node scripts/ability-domain-import.mjs \
  --skills-dir "$HOME/finddata/fd-vertical-packs/skills" \
  --report /tmp/ability-domain-import-report.json

# 导出 ready manifests 数组（不写 store）
node scripts/ability-domain-import.mjs --skills-dir ... --out /tmp/ability-domain-manifests.json

# 通过现有 HTTP API 发布 ready 项（同版本已存在则跳过；blocked 绝不发布）
node scripts/ability-domain-import.mjs --skills-dir ... \
  --base-url https://facet.example --token "$TOKEN" \
  --user you@example.com --groups creators --apply
```

选项：`--domains`（默认 `web/public/domains.json`）、`--catalog`（默认 `objects/skills-catalog.json`）、`--skills-dir`（可重复；`FACET_ABILITY_SKILLS_DIRS` 冒号分隔追加）、`--base-url`、`--token`（`x-facet-token`）、`--user`/`--groups`（组装 base64url `{email, groups}` 的 `x-facet-user`；`--facet-user` 可原样透传）、`--version`（默认 `1.0.0`）、`--report`、`--out`、`--apply`。脚本不读取任何本机生产凭据，鉴权头只来自显式参数。

### 输入与技能正文定位

- 读取 `domains.json` 的 `domains[].abilities[]`（`id/label/description/packId/pack/skills`）与 `objects/skills-catalog.json` 的 `skills[]`（`name`/`id`、`mcpServers`、`mcpToolsByServer`）。
- 技能正文先按 `--skills-dir` 顺序查找 `<dir>/<skill>/SKILL.md`；给了 `--base-url` 时再回退 `GET <base-url>/api/skills-catalog/<name>/content`。只接受非空内容，空文件 / 404 / 空白字符串一律记为缺失。

### Manifest 映射（确定性）

- `schema: "ability/1"`、`id` = ability.id、`name` = `label`、`description` = `description`、`owner` = `finddata/<domainId>`、`domain` = `<domainId>`、`version` = `--version`（默认 `1.0.0`）。
- `contract`: `output` = description；`input` 如实说明 domains.json 未声明更细的输入结构；`boundary` 注明迁移自 domains.json；`verifiers: []`。
- `skills`: 实际解析到的 `{ name, content }`（SKILL.md 原文）；`permissions: []`。
- `mcpServers`: 由所用 skill 的 catalog `mcpServers` + `mcpToolsByServer` 聚合去重为 `{ registryName, allowTools }`（allowTools 按首次出现顺序合并去重；catalog 未声明工具时为空数组；不加 `required`）。
- `digest` 等于 `abilityDigest(manifest)`（canonical JSON 的 sha256），同输入重复运行结果一致。

### 报告字段（`ability-import-report/1`）

- `totals`: `{ declared, ready, blocked, missingSkills }`（`missingSkills` 为所有 blocked 项缺失技能次数之和）。
- `items[]`: `{ id, domain, version, status: "ready"|"blocked", missingSkills, skills, mcpServers, digest? }`；`skills` 是已找到正文的技能名，`missingSkills` 是缺失项（两者并集 = domains.json 声明技能）；`digest` 仅 ready 项有。
- `packBindings`: `{ [packId]: { pack, abilityRefs: [{ id, range: "*" }] } }`，按 domains.json 的 packId 汇总对应 ability id（去重、保持声明顺序）。它只是建议清单：写回 pack 仍走现有 pack 发布流程，且 blocked 项在补齐技能转 ready 并发布前不应写回。注意 `packBindings` 汇总声明中的全部 ability（含 blocked），消费方需结合 `items[].status` 只写回已发布项。
- `--apply` 的 stdout 摘要（`ability-import-apply/1`）：`applied[] / skipped[] / blocked[] / failed[]`。发布前先 `GET /api/abilities/:id` 检查同版本是否已存在，存在则跳过（`reason: "exists"`），否则 `POST /api/abilities`；任一检查/发布失败以非零退出并输出失败明细。

### 诚实边界

- 缺任一技能的 ability 标 `blocked` 并列出 `missingSkills`，不生成占位 skill、不从其他来源拼内容；`--apply` 只发布 ready 项，blocked 项既不发 GET 检查也不 POST。
- 默认 dry-run 无写副作用；`--out` 只导出 ready manifests，不改 store；脚本不修改 `domains.json` 或 pack 数据库。
- 不改 kernel/store 模型，发布复用现有 `POST /api/abilities` 的不可变版本与 `409 ability_version_immutable` 语义。
- 真实导入依赖本地 `--skills-dir` 或可达的 `--base-url`；两者都没给时所有技能记为缺失（全部 blocked，stderr 告警），这是如实结果。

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
