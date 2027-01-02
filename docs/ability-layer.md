# 版本化 Ability 层：发布通道与消费可见面

> 对象模型补充（2026-12-30）：Ability 是全局唯一能力对象，能力域通过 `domainBindings` 绑定/调用，不再内嵌持有；`domains.json` 顶层 `abilityCatalog` + `domainBindings` 为 canonical 声明，inline `domains[].abilities[]` 仅是 hydration 兼容投影。RBAC 是 Ability 与智能体之间的授权门，不属于 Ability 层、不计入 Ability 数量；完整模型见 `docs/capability-inventory-and-rbac-gate.md`。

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
| GET | `/api/abilities/grants?scopeType=&scopeId=` | 公开读 | 列出版本化能力权限授予（agent/pack 作用域） |
| PUT | `/api/abilities/grants` | 统一 RBAC 写鉴权 | 写入/覆盖授权配置，body `{ agentId \| packId, permissions: string[] }`；`updatedBy` 取登录用户 |
| GET | `/api/abilities/contract-events?abilityId=&version=&mountId=&ok=&code=&limit=` | 公开读 | 查询运行期能力契约事件（成功/阻断、违规码、授权来源）；每条带 `abilityEntries[]` 版本归因，`version=` 按同一 ability 条目的版本过滤（也接受 `abilityVersion=`） |
| GET | `/api/abilities/:id[?version=]` | 公开读 | 能力详情、版本列表（含 `lifecycle` / `replacedBy`）、通道指针与当前版本生命周期 |
| GET | `/api/abilities/:id/versions/:version` | 公开读 | 不可变版本记录（含 `lifecycle` / `replacedBy`） |
| GET | `/api/abilities/:id/versions/:version/lifecycle` | 公开读 | 当前版本生命周期 `{ status, replacedBy, reason, at, relationId }` |
| POST | `/api/abilities/:id/versions/:version/lifecycle` | 统一 RBAC 写鉴权（默认 creators/platform/admin） | 追加生命周期事件，body `{ status: "deprecated"\|"archived"\|"retired", replacedBy?, reason? }`；返回 `lifecycle` 与 `ability` |
| POST | `/api/abilities/validate` | 公开 | 校验 manifest |
| POST | `/api/abilities` | 统一 RBAC 写鉴权（默认 creators/platform/admin） | 发布不可变版本（`channel` 默认 stable）；跨 major 需 `compatibility.breaking: true` |
| POST | `/api/abilities/resolve` | 公开 | 把 refs 或 packId 解析为 mount 快照 |
| GET | `/api/abilities/mounts?abilityId=&agentId=&mode=&version=&limit=&offset=` | 公开读 | 分页列出挂载消费方，响应带 `count/total/limit/offset/hasMore` 与 `stale/staleAbilities`（与当前 stable 对比） |
| GET | `/api/abilities/mounts/:id` | 公开读 | 查看挂载快照与刷新事件 |
| POST | `/api/abilities/mounts/:id/refresh` | 公开（宿主鉴权面） | 按当前通道指针重新解析挂载；响应含 `retained` / `warning` |
| POST | `/api/abilities/mounts/refresh` | 统一 RBAC 写鉴权（默认 creators/platform/admin） | 批量按 `{abilityId?, agentId?, dryRun?, limit?}` 刷新；dryRun 只报告不写库 |
| GET | `/api/abilities/:id/diff?from=&to=` | 公开读 | 对比两个不可变版本的 manifest（schema `ability-diff/1`）：semver bump、breaking 声明、契约/技能/MCP/权限/元数据差异与 advisory `warnings` |
| GET | `/api/abilities/:id/channels/:channel/impact?version=` | 公开读 | 只读预览把通道指针切到目标版本对现有挂载的影响（schema `ability-channel-impact/1`）；返回 `impact`（affected/unchanged/blocked）与 `diff`，不写通道、挂载或事件 |
| GET | `/api/abilities/:id/health?windowDays=&now=` | 公开读 | 只读版本运行健康报告（schema `ability-health/1`）：逐版本挂载/执行统计、当前通道指针、窗口内契约通过与阻断计数；`windowDays` 缺省 30（1..365） |
| PUT | `/api/abilities/:id/channels/:channel` | 统一 RBAC 写鉴权（默认 creators/platform/admin） | 显式晋级/回滚通道指针；请求体 `{ version, reason? }` |
| GET | `/api/abilities/channels/events?abilityId=&channel=&limit=` | 公开读 | append-only 通道指针变更审计 |
| GET/POST | `/api/abilities/relations` | 读公开 / 写统一 RBAC（默认 creators/platform/admin） | append-only 能力谱系（`split/merge/rename/replace/deprecate/archive/retire`） |
| GET | `/api/abilities/executions*` | 公开读 | 派生执行快照 |

通道移动规则：

- `stable` 只能指向非 prerelease 版本（否则 `400 ability_channel_prerelease`）。
- 保留通道名 `latest` 不可显式写入（由 `latest_version` 派生）。
- 目标是已发布且 `active` 的版本，不存在报 `404 ability_version_not_found`，非 active 报 `409 ability_version_unavailable`。
- 指针不变时返回 `unchanged: true`，不追加审计；变更则追加 `ability_channel_events` 一行（`fromVersion / toVersion / reason / actor / at`）。
- 移动 `stable` 同时更新 `abilities.stable_version`；常驻 ACP 会话在下一回合 `refreshMount` 自动看到新版本，派生任务下次解析直接生效。
- `GET /api/abilities/:id/channels/:channel/impact?version=` 复用通道移动的同一套目标校验（不存在 404、非 active 409、stable 不可指 prerelease 400），但只读：按候选通道指针重新解析 `ability_mounts` 中所有引用该 ability 的挂载，分类为 `affected`（版本/digest 将变化）、`unchanged` 与 `blocked`（解析失败），不修改通道、挂载或 `ability_channel_events`。`range` 固定为 `^1.0.0` 等范围的挂载按范围独立选版本，不受 `stable` 指针前移影响，因此计入 unchanged。
- `POST /api/abilities/:id/versions/:version/lifecycle` 需要 creators/platform/admin 组；断言/校验失败返回 401/403/400，不存在的版本返回 404；`replacedBy` 接受 `{ abilityId, version }` 或 `"id@version"` 且目标版本必须存在；重复同一事件返回 200 `unchanged: true`，首次或新增返回 201。

### 通道治理与挂载观察

- `listMounts` 支持 `abilityId / agentId / mode / version / limit / offset` 过滤与 `countMounts` 总数；每条挂载带 `stale/staleAbilities`，与 ability 当前 `stableVersion` 对比得出。
- `refreshMounts({ abilityId, agentId, dryRun, limit })` 批量重解析挂载；`dryRun` 不写库、不写事件，只返回将变化的摘要。
- 单挂载刷新耗尽保留时返回 `retained: true, warning`；`#/abilities` 用 stale 徽标 + 批量刷新控件暴露这些能力。

### 运行时能力契约

`lib/ability-contract.js` 在挂载快照之上评估声明式契约，`lib/ability-context.js` 把结果追加为 `## 能力契约状态` 段落：

- required MCP：manifest 中 `mcpServers` 标 `required: true` 的项必须能解析到运行时 MCP 计划（`resolved` / `rows`），否则 `mcp_unresolved`；可选 MCP 未接线只在摘要中标记，不阻断。
- 权限：只有调用方提供 `grantedPermissions` 时才评估（缺失报 `permission_missing`，否则 `permissionsEvaluated=false` 不假装通过）。授权来源优先级固定为 **记录/任务卡显式 `grantedPermissions` > 持久化 grant（agent/pack，`PUT /api/abilities/grants` 写入） > `FACET_ABILITY_GRANTED_PERMISSIONS` 环境变量 > none**，并在契约摘要中记录 `grantedPermissionsSource: record|grant|env|none`；显式空数组代表「已授权但为空」，优先于环境变量。
- 阻断与事件：常驻 ACP 会话在 `#prepareAbilityTurn` 阶段评估，契约不满足时不打开 ACP session，抛带 `code: ABILITY_CONTRACT_VIOLATION` 与 `meta.contract` 的错误；spawn 运行时在开工作会话前同样抛 `ABILITY_CONTRACT_VIOLATION`。成功/阻断都会写入 `ability_contract_events`（mount/agent/session/task、harness、mode、abilities、contract 摘要、violations、error），spawn 成功的 `abilityContext.contractEventId` 指向该事件；写事件失败不影响会话。
- 通过时：ACP 回合 `contextMeta.abilityContract` / spawn `abilityContext.contract` 带摘要，同时 prompt 注入契约状态。

### 运营统计（只读）

`store.getStats({ now })` 用只读查询聚合，`GET /api/abilities/stats` 返回 `{ ok: true, stats }`（`cache-control: no-store`）：

- `abilities: { total, deprecated, byDomain }`（无 domain 计入 `unassigned`）
- `versions: { total }`
- `channels: { total, byChannel }`（按 `ability_channels` 行聚合）
- `mounts: { total, resident, spawn, stale, byAbility: [{ id, mounts }] }`（`stale` 为挂载快照版本与当前 stable 不一致的数量）
- `mountEvents: { total, byKind }`（`ability_mount_events` 按 kind 聚合，含 patrol 刷新、retained 等）
- `executions: { total, last30d, byHarness }`（`last30d` 仅统计 `now` 往前 30 × 24h 内的 `created_at`；无 harness 计入 `unknown`）
- `contract: { events, ok, blocked, violations, byCode }`（`ability_contract_events` 聚合；`byCode` 按违规码计数）
- `grants: { total, byScope }`（`ability_grants` 按 agent/pack 作用域计数）
- `channelEvents`（总数）、`relations`（总数）

Store 抛出的错误由路由层统一透传：`error` 为小写错误码，`message` 为错误消息，`details` 原样返回数组或对象（如兼容门禁的 `{ prevMajors, nextVersion }`）。

## 3. `#/abilities` 可见面

- 顶部 **运营摘要**（`AbilityOpsSummary.tsx`）：调用 `getVersionedAbilityStats()` 展示 abilities / versions / mounts / contract / executions 精简指标、挂载 stale/retained 提示、契约违规码分布与按 harness 的执行分布；统计不可用时降级为提示文案，不阻塞注册表。
- 注册表列表/展开：版本、契约、技能/MCP/权限、谱系。
- 版本行显示 `lifecycle` 徽标（deprecated/archived/retired）与替代版本 `replacedBy`；当前查看版本在详情头部显示生命周期状态。
- 展开后新增：
  - 通道指针与**通道变更记录**（最近 10 条，含操作者与原因）。
  - **已挂载消费方**（agentId、resident/spawn、锁定版本、digest、最近刷新时间、stale 徽标）；可管理用户可对当前 ability 批量刷新挂载（dry-run 预览 / 执行）并查看摘要。
  - 对具备 creators/platform/admin 组的已登录用户显示 **稳定版通道** 切换控件：仅可选择 active 的非 prerelease 版本、填写可选原因并移动 `stable`，以及 `canary`/自定义通道名与版本的切换控件，随后刷新列表与变更记录。
  - 对可管理用户显示 **版本生命周期** 控件：选择 `deprecated` / `archived` / `retired`、可选替代版本 `replacedBy` 与原因，调用 `POST /api/abilities/:id/versions/:version/lifecycle` 并刷新详情、谱系与注册表。
  - 展开后显示 **版本差异** 面板：选择基准版本与目标版本后调用 `GET /api/abilities/:id/diff`，展示版本变化类型、是否声明破坏性变更、契约字段/技能/MCP/权限/元数据差异与升级提示（`GET` 只读，不写库）。
  - 通道控件旁提供 **预览影响** 按钮（stable 与自定义通道各有入口），调用 `GET /api/abilities/:id/channels/:channel/impact?version=` 展示消费挂载总数、将刷新/无变化/会解析失败数量、受影响的挂载清单与目标版本差异提示；预览只读，切换通道仍需点击移动并受统一 RBAC 写鉴权约束。
  - 展开详情还提供 **版本运行健康** 面板，读取 `GET /api/abilities/:id/health` 展示挂载总数、执行总数、契约通过率、逐版本挂载/执行与最近执行时间、通道标签；存在非 stable 版本挂载或契约阻断时给出提示。该面板只读，通道切换/生命周期/挂载刷新后自动重取。
  - 展开后提供 **权限授予配置（grants）** 面板：读取 `GET /api/abilities/grants` 并以 agentId 或 packId 作用域保存权限列表到 `PUT /api/abilities/grants`（可管理用户可见）；`#/abilities` 同时消费 `getVersionedAbilityContractEvents()` 支撑契约事件读面。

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
node --test test/ability-mount-patrol.test.mjs test/ability-v2-rbac.test.mjs facet/cli/ability-commands.test.mjs
node --test packages/facet-kernel/src/ability.test.js facet/ability-routes.test.mjs lib/ability-store.test.js web/src/lib/abilities-client.test.mjs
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

# 领域导入后回写 pack manifest abilityRefs：dry-run 预览（不写盘），加 --apply 才原子写回
node scripts/ability-domain-import.mjs --skills-dir ... --packs-dir "$HOME/finddata/fleet-packs" --write-pack-refs
node scripts/ability-domain-import.mjs --skills-dir ... --base-url ... --user ... --groups creators \
  --packs-dir "$HOME/finddata/fleet-packs" --write-pack-refs --apply
```

选项：`--domains`（默认 `web/public/domains.json`）、`--catalog`（默认 `objects/skills-catalog.json`）、`--skills-dir`（可重复；`FACET_ABILITY_SKILLS_DIRS` 冒号分隔追加）、`--base-url`、`--token`（`x-facet-token`）、`--user`/`--groups`（组装 base64url `{email, groups}` 的 `x-facet-user`；`--facet-user` 可原样透传）、`--packs-dir`（可重复；扫描其中 `manifest.json` 并以 `manifest.id == packId` 匹配）、`--write-pack-refs`（按 ready-only `packRefPlan` 规划回写；与 `--apply` 同用才写盘）、`--version`（默认 `1.0.0`）、`--report`、`--out`、`--apply`。脚本不读取任何本机生产凭据，鉴权头只来自显式参数。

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
- `packBindings`: `{ [packId]: { pack, abilityRefs: [{ id, range: "*" }] } }`，按 domains.json 的 packId 汇总对应 ability id（去重、保持声明顺序）。它汇总声明中的全部 ability（含 blocked），用于兼容既有消费方；实际写回只消费 `packRefPlan` 或结合 `items[].status` 只写 ready 项。
- `items[]` 额外带 `packId`；`packRefPlan`: `{ [packId]: { packId, pack, desiredRefs: [{ id, range: "*" }], blockedAbilityIds, skippedAbilityIds } }`，按 packId 汇总 **ready-only** 的可写回引用与 blocked 项清单。
- `--write-pack-refs` 回写结果 `packRefWriteback`（schema `ability-pack-ref-writeback/1`）：扫描 `--packs-dir` 下 `manifest.json`（`manifest.id == packId`），调用 `mergePackAbilityRefs` 保留既有 ref 原顺序/range/channel，仅追加缺失的 ready ability id（默认 `range: "*"`）；blocked 绝不写入。dry-run 返回 `wouldUpdate/unchanged/failed` 且不写盘；与 `--apply` 同用时仅对本次实际发布或已存在（`applied + skipped(exists/unchanged)`）的 ready ability 写回，原子替换 manifest，重复运行幂等（`unchanged`），找不到本地 manifest 返回 `failed: pack_manifest_not_found` 而非虚构写入。stdout apply 摘要带 `packRefWriteback`；任一失败非零退出。
- `--apply` 的 stdout 摘要（`ability-import-apply/1`）：`applied[] / skipped[] / blocked[] / failed[]`。发布前先 `GET /api/abilities/:id` 检查同版本是否已存在，存在则跳过（`reason: "exists"`），否则 `POST /api/abilities`；任一检查/发布失败以非零退出并输出失败明细。

### 诚实边界

- 缺任一技能的 ability 标 `blocked` 并列出 `missingSkills`，不生成占位 skill、不从其他来源拼内容；`--apply` 只发布 ready 项，blocked 项既不发 GET 检查也不 POST。
- 默认 dry-run 无写副作用；`--out` 只导出 ready manifests，不改 store；脚本不修改 `domains.json` 或 pack 数据库；只有显式 `--write-pack-refs --apply` 才会原子写本地 pack `manifest.json`。
- 本地 pack manifest 扫描不到对应 `packId` 时如实返回 `pack_manifest_not_found`，不创建新 manifest、不改 market 数据库。

### 法律领域（`serious-text`）盘点（2026-12-29，本地 `--skills-dir "$HOME/finddata/fd-vertical-packs/skills"`）

声明 8 个 ability，`ready 6 / blocked 2`：

| ability | pack | 状态 | 说明 |
| --- | --- | --- | --- |
| `legal-research` | `G9yCxgu9RYC1MeR-Ci500g` 识律·法律工作台 | ready | 5/5 skills |
| `contract-review` | 同上 | ready | 1/1 |
| `civil-litigation` | 同上 | ready | 1/1 |
| `criminal-defense` | 同上 | ready | 3/3 |
| `labor-compensation` | 同上 | ready | 3/3 |
| `litigation-docs` | 同上 | ready | 3/3 |
| `policy-interpretation` | 同上 | blocked | 缺 `policy-impact-read`, `political-entity-trail` |
| `legal-selfhelp` | `kIWhSZNDno-jsOk1e5yoNg` 识律·法律自助 | blocked | 缺 7 个 skills（`selfhelp-router`, `consumer-penalty-calculator`, `injury-compensation-calculator`, `public-security-response`, `assault-liability`, `settlement-agreement`, `marriage-family-workflow`） |

ready-only 回写计划：`G9yCxgu9RYC1MeR-Ci500g` 期望 6 个 refs（`civil-litigation`, `contract-review`, `criminal-defense`, `labor-compensation`, `legal-research`, `litigation-docs`），`policy-interpretation` 列 blocked 不写；`kIWhSZNDno-jsOk1e5yoNg` 当前全部 blocked，期望 refs 为空。本机 `$HOME/finddata` 下未扫描到这两个 market `packId` 对应的本地 pack manifest，因此真实写回需要把 `--packs-dir` 指向持有该 manifest 的目录（否则如实报 `pack_manifest_not_found`）。
- 不改 kernel/store 模型，发布复用现有 `POST /api/abilities` 的不可变版本与 `409 ability_version_immutable` 语义。
- 真实导入依赖本地 `--skills-dir` 或可达的 `--base-url`；两者都没给时所有技能记为缺失（全部 blocked，stderr 告警），这是如实结果。

### 法律领域补全与线上导入（2026-12-29 晚，`--skills-dir "$HOME/finddata/docs/legal-presets/skills"`）

同一份 `domains.json` 换用 `docs/legal-presets/skills` 重扫：声明 8 / ready 8 / blocked 0（`policy-interpretation` 2/2 skills；`legal-selfhelp` 9/9 skills）。本地临时实例与线上 `https://facet.finddatatech.cloud` 均执行 `--apply`：7 个新建 `201`，线上既有 `legal-research` 是早期验证用的手工 manifest（1.0.0/1.1.0，单 skill、无 MCP），故以 domains 派生 manifest 发布 `1.2.0` 到 `canary`，再走 v6 晋级门禁：`GET .../channels/stable/promotion?version=1.2.0` → `confirmation_required`（`contract_changed`、`skills_removed`），`PUT .../channels/stable {gate:true, confirm:true}` → `allow`，`stable` 从 `1.1.0` 移到 `1.2.0`。

线上实证：`/api/abilities` 为 8 个法律 ability（`legal-research@1.2.0`，其余 `1.0.0`）；`POST /api/abilities/resolve` 返回 8 个解析结果（各带 skills 与 `fd-find-data-business-mcp` / `fd-legal-search-mcp` 等 mcpServers）；`#/abilities` 匿名可见面显示 8 个卡片（含 `legal-selfhelp`、`policy-interpretation`、`legal-research` v1.2.0）；`promotion` / `rollouts` / `health` 读面 200；`PUT .../rollout` 设置 20%（baseline 1.1.0）→ 列表 1 条 → `{clear:true}` 清除为 0；未带身份调用写接口均 `401 RBAC_IDENTITY_REQUIRED`；对不存在的 execution 上报 outcome 返回 `404 ability_execution_not_found`。线上 `#/abilities` 的通道管理/灰度/回滚控件只在登录创作者/平台身份且 `canManage` 时渲染（与 RBAC 一致），匿名访问仅展示只读目录。

### ERP 领域试点（2026-12-29 晚，多领域推广首站）

切片 `domains.json` 的 `erp` 领域（1 个 ability `erp-ledger-core`，需 `erp-ledger-discipline`），技能目录用 `$HOME/finddata/fleet-packs/erp/erp-ledger-kernel-pack/skills`：

- dry-run：`declared 1 / ready 1 / blocked 0 / missingSkills 0`（packId `0tTprnlfj0d13u9QNgnKOA`）。
- 线上 `--apply`（`https://facet.finddatatech.cloud`）：`erp-ledger-core@1.0.0` 新建 `201`，digest `48f45277c785842db07f24aae89a0a30be88968904e3f6465dc9ae4a856b0750`；线上 `GET /api/abilities` 变为 9 个（8 个法律 ability + `erp-ledger-core`，`latestVersion`/`stableVersion` 均为 `1.0.0`）。
- 线上 `/api/abilities/resolve` 验收：RBAC 策略已 seed —— 1 条团队策略 `team-finddata-ability`（team `finddata`，resource `api:ability/*`，actions `call/update/create`）+ 14 条 `finddata:viewer` / `finddata:maintainer` 角色策略（由 `node scripts/rbac-onboarding.mjs plan --service ability --json` 模板生成并带 teamId）；线上 `/api/rbac/policies` 2517 条。用人类 owner 经 `POST /api/rbac/identity/sign` 签发 `agent:verify-erp-1`（`roleId: viewer`, `teamId: finddata`）凭证后 `POST /api/abilities/resolve` 返回 **200**，解析出 `erp-ledger-core@1.0.0`（digest `48f45277c785842db07f24aae89a0a30be88968904e3f6465dc9ae4a856b0750`，skills 含 `erp-ledger-discipline`）；不带凭证仍 `401 RBAC_IDENTITY_REQUIRED`（fail-closed 正常）。`rbac/services/ability.json` 的 `guard.unmatched` 已由 `fallback` 修为 `deny`，`rbac-onboarding check --service ability` 通过。
- RBAC seed 脚本已内置队伍支持：`scripts/rbac-policy-seed.mjs --services ability --team finddata [--reconcile]` 会先确保团队策略 `team-finddata-ability`（resources `api:ability/*`，actions 为模板并集），再落带 `<teamId>:<roleId>` 前缀的岗位策略；`--reconcile` 用于定义漂移时就地更新。`rbac/services/ability.json` 中 `publish` / `relation-record` 的 action kind 由 `write` 修正为 `create`，与 `lib/ability-auth.js`、`lib/rbac-wire.js` 的 `rbacAction: "create"` 对齐；线上两条 maintainer 策略已 reconcile 为 `["create"]`，`/api/rbac/authorize` 验证 `create api:ability/publish`、`create api:ability/relation-record` 为 allow，`update api:ability/publish` 被岗位声明收窄拒绝。新增 `scripts/rbac-policy-seed.test.mjs`（本地 stub 验证团队策略先于岗位策略、`--reconcile` 修复漂移、缺 `--team` 明确报错并提示），3/3 pass。
- 本地 runtime（loopback 无登录，`localIdentity().groups=[]`）的 `POST /api/abilities` 返回 `403 forbidden`（要求 `creators`/`platform`/`admin` 组）；本地写路径验收需要本地身份/策略配置，本次线上完成导入与 resolve 验收，本地仅完成 dry-run 报告。

### Tide 台账 gate 判词桥（2026-12-29 晚）

新 workstream/sprint 流程不写旧 `~/.facet/tide.db` 的 `task.gate*`/`wave_reviews`，导致已实现并有真实验收证据的故事在 board 上仍显示 `ready`。补了一条不伪造证据的桥：

- 新脚本 `scripts/tide-gate-record.mjs`：真实执行 `openspec/changes/<id>/acceptance.yaml` 的每条 `command-succeeds`（exit 0 才 pass），把 change 级判词与逐场景证据写进 `~/.facet/blueprint-gate-receipts.json`（`TIDE_GATE_RECEIPTS` 可覆盖；按 changeId 去重保留最新；`--dry-run` / `--json` / `--timeout-ms`）。失败命令如实写 `fail` 并以退出码 1 结束。
- `scripts/tide-blueprint.mjs`：`gatesFromLedger` 额外读取 receipt 文件，按与台账执行面相同的 rank 规则并入 `execution`（`pass > block > unknown`，同级取最新），并 `harvestStoryEvidence` 生成 `<story>.<scenario>` 证据；`buildBoard` 的 `gateSource` 在有 receipt 时为 `ledger+receipts`。
- 实测：`node scripts/tide-gate-record.mjs --change ability-layer-evidence` 跑完 15/15 pass；随后不带 `--gates` 运行 `node scripts/tide-blueprint.mjs list --product ability-layer --json` 得到 `gateSource: ledger+receipts`、`kpis {total:8, verified:7, blocked:0, ready:0, draft:1, verifiedRatio:0.875}`，7 条已实现故事全部 `verified`，规划故事保持 `draft`。
- 单测：新增 `scripts/tide-gate-record.test.mjs`（pass/fail 真跑、CLI 写 receipt 后被 `gatesFromLedger` 读回并产出故事证据、失败退出码 1 不伪造 pass）；与 `scripts/tide-blueprint.test.mjs` 合跑 19/19 pass。

### 多领域推广（2026-12-29 晚，其余领域）

沿用 `domains.json` → 本地技能目录 → `ability-domain-import.mjs` dry-run → 线上 `--apply` → 线上 `/api/abilities` + `resolve` 验收；缺技能的能力如实 `blocked`，不生成占位 skill。下表为 2026-12-30 并行 Fast Sprint 补齐 4 条后、已按同一流程重新 apply 并复核的最终状态。

| 领域 | 声明 | ready / 上线 | blocked（缺技能） | 线上 resolve 抽验 |
| --- | --- | --- | --- | --- |
| `securities-trading` | 3 | 3（均 201，`paper-trading-conversation` / `paper-trading-strategy` / `paper-trading-market-inspection` 1.0.0） | 0 | `paper-trading-strategy@1.0.0` 200（digest `eec743f9…`，skill `paper-trading-strategy`） |
| `education` | 3 | 3（`lesson-preparation`、`learning-coach`、`edu-catalog-watch` 1.0.0） | 0 | `lesson-preparation@1.0.0` 200（4 skills）；`edu-catalog-watch@1.0.0` 200（digest `e707302a…`，`edu-watch-sentinel`） |
| `gov-politics` | 2 | 2（`policy-transmission-analysis`、`source-readiness-monitoring` 1.0.0） | 0 | `policy-transmission-analysis@1.0.0` 200（4 skills）；`source-readiness-monitoring@1.0.0` 200（digest `60d93904…`，2 skills） |
| `investment-research` | 13 | 13（既有 11 条 + `info-source-dashboard`、`industry-chain-analysis`，均 1.0.0） | 0 | 既有抽验 200；`info-source-dashboard@1.0.0` 200（digest `8baf5b20…`）；`industry-chain-analysis@1.0.0` 200（digest `1068e059…`） |
| `video-creation` | 3 | 3（`video-production`、`local-content-publishing`、`marketing-collateral` 1.0.0 均 201） | 0 | `video-production@1.0.0` 200（digest `d470f95712d2…`，skill `fd-vaas-video-studio`） |

- 技能来源：`$HOME/finddata/docs/wire-presets/skills`、`$HOME/finddata/docs/education-presets/skills`、`$HOME/finddata/docs/vaas-presets/skills`、`$HOME/finddata/docs/micro-presets/skills`、`$HOME/finddata/DAAS/.claude/skills`、`$HOME/finddata/fleet-packs/marketing/content-studio/skills`（以及 `fleet-packs` 各 pack 的 `skills/` 目录）。
- 线上实证（`https://facet.finddatatech.cloud`，`x-facet-token` + `x-facet-user`）：2026-12-29 晚初次推广时 `GET /api/abilities` 共 **29** 条；2026-12-30 并行补齐 4 条并重新 `--apply` 后为 **33** 条，按 domain 分布 `investment-research 13 / serious-text 8 / video-creation 3 / securities-trading 3 / education 3 / erp 1 / gov-politics 2`；以人类 owner 签发的 `viewer + teamId=finddata` agent 身份调用 `POST /api/abilities/resolve` 抽验 `lesson-preparation`、`policy-transmission-analysis`、`macro-region-analysis`、`video-production`、`store-business-checkup` 及新增的四条（`edu-catalog-watch`、`source-readiness-monitoring`、`info-source-dashboard`、`industry-chain-analysis`）均 **200** 并返回对应 ability 版本/digest/skills。
- 仍缺技能：截至 2026-12-30 并行 Fast Sprint 补齐 4 条后为 **0**（原缺的 5 个技能名已全部在 `docs/vertical-packs/skills/` 新增目录中提供，见下节）；若后续换机器/换技能根目录重跑，仍按导入器如实报告缺失，不生成占位 skill。

### 并行 Tide 模式：Fast Sprint 多领域推广（2026-12-30）

为了让剩余 4 个 blocked ability 并行推进，而不是继续逐项手工补技能：

- **蓝图 v3** 把原规划故事 `us-ability-multi-domain-rollout` 拆成 4 条按 ability 执行的具体故事（每条只新增独立技能目录与独立 `evidence/<ability>.md`，互不冲突）：`us-ability-education-catalog-watch`、`us-ability-gov-source-readiness`、`us-ability-investment-info-source`、`us-ability-investment-industry-chain`；蓝图仍共 11 条故事（7 条既有 + 4 条 draft），不手改 `verified`。
- **为什么选 Fast Sprint**：本次是独立的技能正文补齐与 dry-run 验收，不涉及跨组件契约/架构变更，不需要 `spec-driven` 的串行阶段；`bdd`/`tdd` 是 per-item 单闭环；`fast-sprint` 的 batch + story 工作单元正好把 4 条故事一次规划为 4 个独立 worktree 工作包，共享全局 18 槽，自动集成与落地。
- **Workstream**：新建 `ability-layer-rollout`（mode `fast-sprint`，strategy `batch`，scope `{blueprint: "ability-layer"}` 不设 domain，`maxItems=4`，`maxSlots=18`）；原 `ability-layer`（spec-driven，paused）保留为地基基线与证据历史，不在其上混跑。
- **并行边界**：4 个工作包只写各自的 `docs/vertical-packs/skills/<skill>/SKILL.md` 和 `docs/tide/sprints/fast-sprint-ability-layer/evidence/<ability>.md`，不改 `domains.json`、`objects/skills-catalog.json`、共享文档或其它技能目录；线上 `--apply` / `resolve` 验收在集成后统一按 §6 执行。
- 详细模式选择、故事→技能映射、dry-run 验收命令与集成后流程见 `docs/tide/sprints/fast-sprint-ability-layer/README.md`。

### Fast Sprint 落地结果（2026-12-30 凌晨）

- **Tide 并行 run**：
  - `run-ability-layer-rollout-20261230-015425-1`：4 个工作包并行启动，pkt-001/002/003 集成并 landed 到 `gitee/main`（commit `d176b34770` / `21c2791cb2` 系列），pkt-004（info-source）会话结束时工作树无改动被标记 `no_changes`，run 最终 `partially_integrated`（3 integrated / 1 no_changes）。
  - `run-ability-layer-rollout-20261230-021737-1`：因 workstream 当时仍 active，supervisor 自动启动第二轮重扫 4 条 draft 故事并 4/4 integrated；pkt-004 产出 `securities-market-structure-read/SKILL.md`、`evidence/info-source-dashboard.md`、`pkt-004-change-summary/instance.json`；land 阶段因主线已前进到 `00e7abd078` 且前 3 包重复生成导致 add/add 冲突，人工 cherry-pick pkt-004 commit `59179acd8b` 得到本地 commit `1d51052bb0` 进入主线。随后将 `ability-layer-rollout` 与临时创建的 `ability-layer-rollout-info` 两个 workstream 均 pause，避免再次自动触发。
- **dry-run 与线上 apply**：4 条故事 dry-run 均 ready（全量技能目录拼接下 `education 3/3`、`gov-politics 2/2`、`investment-research 13/13`，`missingSkills=[]`，0 blocked；报告 `/tmp/apply-education-dry-all.json`、`/tmp/apply-gov-politics-dry-all.json`、`/tmp/apply-investment-research-dry-all.json`）。线上 `ability-domain-import.mjs --apply`（`https://facet.finddatatech.cloud`，`x-facet-token` + `x-facet-user`）后 `/api/abilities` 由 29 增至 **33**，新增 4 条均 `1.0.0`：
  - `edu-catalog-watch`（digest `e707302a110815285f6bc5d0d44436e4951891edcce56ccbde85832b2e7e3f3b`，技能 `edu-watch-sentinel`）
  - `source-readiness-monitoring`（digest `60d9390416bc11b78760f759516a9f0974903bbb1fd81f44640acef960c42007`，技能 `zx-source-readiness-gate`、`zx-timeseries-anomaly-card`）
  - `info-source-dashboard`（digest `8baf5b203516a4ad9696372c1e9d7947fdc6a766381af39849f57363ed4762b5`，技能 `securities-market-structure-read`）
  - `industry-chain-analysis`（digest `1068e05983806d2ea5b0bbcbf634d9e1ea42f5664c0ea74d5dbef378c6852ef8`，技能 `securities-quote-whitelist-read`、`corporate-business-composition-read`、`corporate-financial-indicators-read`、`corporate-financial-statements-read`）
- **线上 resolve 验收**：用人类 owner 经 `POST /api/rbac/identity/sign` 重新签发 `viewer + teamId=finddata` agent 凭证，对 4 条新增 ability 调用 `POST /api/abilities/resolve`（body `{"bindings":[{"id":"<ability>","range":"1.0.0"}]}`；该接口不接受 `ref` 字段）全部 **200**；不带认证仍 401 `RBAC_IDENTITY_INVALID/RBAC_IDENTITY_REQUIRED`。
- **看板与验收证据**：新增 `scripts/check-ability-rollout-story.mjs`（4 条故事 × 3 场景：技能 front matter/无占位符/关键词与不编造边界、领域切片导入器 dry-run ready、证据文档存在 + 导入器单测）与 `openspec/changes/ability-layer-rollout-evidence/acceptance.yaml`；`node scripts/tide-gate-record.mjs --change ability-layer-rollout-evidence` 为 **12/12 pass**。因为蓝图 `updated` 推进到 2026-12-30 使前一天 receipt 场景证据变旧，又重跑 `node scripts/tide-gate-record.mjs --change ability-layer-evidence`（**15/15 pass**）。最终 `node scripts/tide-blueprint.mjs list --product ability-layer --json`（`gateSource: ledger+receipts`）得到 `kpis {total:11, verified:11, blocked:0, ready:0, draft:0, verifiedRatio:1}`，27/27 场景均已声明；蓝图升至 **v5**（`us-ability-investment-info-source` 由 draft 置 ready 并挂 `links.changes=[ability-layer-rollout-evidence]`，4 条故事全部由 receipt 判词转 verified，不手改 verified）。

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


## 8. Ability v2 收口（RBAC、授权、巡检与 CLI）

### 统一写鉴权

- 新增纯决策模块 `lib/ability-auth.js`（`ABILITY_WRITE_ACTIONS`、`decideAbilityWrite`）：写路由统一走 `evaluate` 的 RBAC 策略快照（不缓存，撤销即时生效）；显式 allow 策略可让非 creator 组用户执行对应写操作，enforce deny 返回 `403 rbac_denied`，策略加载失败 fail-closed 返回 `403 rbac_error`；无匹配策略时回退旧 creators/platform/admin 组检查（`403 forbidden`）；未登录 `401 authentication_required`。
- 路由 wire 表 `lib/rbac-wire.js` 增加 9 条 `service: "ability"` 显式动作（资源口径 `api:ability/<action>`），服务清单 `rbac/services/ability.json`，生成产物 `lib/rbac-host-routes.js` 与 `rbac/services/facet-host.json`（`node scripts/rbac-host-wire-gen.mjs --check` 校验同步）。

### 契约事件与授权配置可见面

- `store.setGrant / getGrant / listGrants / getGrantedPermissions` 持久化 `ability_grants`（agent/pack 作用域，权限去重排序，空白清理；显式空数组 ≠ 无记录）。
- `store.recordContractEvent / listContractEvents` 持久化 `ability_contract_events`；`getStats` 增加 `mounts.stale`、`mountEvents`、`contract`、`grants` 聚合。
- 运行时（ACP `#prepareAbilityTurn` 与 spawn `facet/cli/work-session.mjs`）统一调用 `resolveAbilityGrantedPermissions` / `recordAbilityContractEvent`，成功与阻断都落事件；前端口径见 `web/src/lib/abilities-client.ts` 的 `listVersionedAbilityGrants / setVersionedAbilityGrant / listVersionedAbilityContractEvents`。

### 挂载漂移确定性巡检

`scripts/ability-mount-patrol.mjs`（无 LLM、无网络、无凭据读取）：

```bash
# dry-run：只读报告 stale 与将变化的挂载，不写库不写事件；有漂移且 --fail-on-anomaly 时退出 2
node scripts/ability-mount-patrol.mjs --data-root "$DATA_ROOT"
node scripts/ability-mount-patrol.mjs --data-root "$DATA_ROOT" --apply
```

- 读取 `packs.db`（缺文件退出 1），调用 `getStats()` + `refreshMounts({ dryRun: !apply, limit })`；输出 schema `ability-mount-patrol/1`，包含 `mounts.{total,staleBefore,staleAfter}`、`refresh`、`retainedEvents`、`anomaly`、`ok`。
- `--apply` 复用 store 的刷新路径更新挂载并写 mount event；默认 dry-run 零写入。`--limit` 1..500。

### 轻量 Ability CLI（`facet/cli/ability-commands.mjs`）

```bash
node facet/cli/facet.js ability validate --file ability.json
node facet/cli/facet.js ability publish --file ability.json [--channel stable] [--published-by ops]
node facet/cli/facet.js ability list
node facet/cli/facet.js ability show legal-research [--version 1.0.0]
node facet/cli/facet.js ability health legal-research --window-days 30
node facet/cli/facet.js ability events legal-research --version 1.1.0 --ok false --limit 20
node facet/cli/facet.js ability diff legal-research --from 1.0.0 --to 1.1.0
node facet/cli/facet.js ability impact legal-research --version 1.1.0 --channel stable
node facet/cli/facet.js ability channel legal-research --version 1.1.0 --channel stable --reason promote --actor ops
node facet/cli/facet.js ability lifecycle legal-research --version 1.0.0 --status deprecated --replaced-by legal-research@1.1.0
node facet/cli/facet.js ability mount list --agent-id agent-1
node facet/cli/facet.js ability mount refresh --agent-id agent-1 [--dry-run]
```

- 单行 JSON 输出（`{ok:true,...}`）与结构化 stderr 错误；`channel`/`lifecycle` 直接复用 `setChannel` / `setVersionLifecycle`（不重发版本、不改 manifest/digest），`mount refresh` 复用 `refreshMounts`，失败明细非零退出。


## 9. Ability v3：版本差异与通道切换影响预览（升级安全）

- **版本差异**：`packages/facet-kernel/src/ability.js` 的 `diffAbilityManifests(fromManifest, toManifest)` 输出 `ability-diff/1`（纯函数、确定性）；`store.getAbilityDiff(abilityId, from, to)` 读取两个不可变版本并计算差异；`GET /api/abilities/:id/diff?from=&to=` 暴露只读接口。差异覆盖：
  - `bump`（major/minor/patch/prerelease/none/unknown）与 `breaking.{declared, previouslyDeclared, semverMajor, notes}`；
  - `contract.changed/fields`、`skills.{added,removed,changed}`（技能正文变化也计入 changed）、`mcpServers.{added,removed,changed}`（含 allowTools 增删与 required 变化）、`permissions.{added,removed}`、`metadata.changedFields`；
  - `warnings` 仅作 advisory（不阻断通道移动，发布/生命周期门禁仍是权威）：`major_version_bump`、`breaking_change_declared`、`major_without_breaking_declaration`、`contract_changed`、`skills_removed`、`skills_content_changed`、`mcp_required_added`、`mcp_removed`、`permissions_added`。
- **通道切换影响预览**：`store.previewChannelMove({abilityId, channel, version})` 与 `GET /api/abilities/:id/channels/:channel/impact?version=` 输出 `ability-channel-impact/1`；与 `setChannel` 共用目标校验（`validateChannelTarget`），只读评估每个引用该 ability 的挂载在候选通道指针下的结果：`mounts.totalConsumers / affectedCount / unchangedCount / blockedCount / affected[] / blocked[]`，并附带 from→to 的 `diff`。不写通道、不写挂载、不写审计事件。注意 `range` 非 `*`/`latest` 的挂载按范围独立选版本，不受通道指针前移影响；只有显式跟随该通道（无 range 或 `*`/`latest`）的挂载会进入 affected。
- **可见面与 CLI**：`#/abilities` 展开详情增加版本差异面板与两个「预览影响」按钮（stable 与自定义通道），分别调用 diff / impact 读接口；`abilities-client.ts` 新增 `getVersionedAbilityDiff` / `getVersionedAbilityChannelImpact`；`facet ability diff` 与 `facet ability impact` 输出单行 JSON。
- **开放边界**：该能力只做只读预览与 advisory 提示，不自动回滚、不阻止带 blocked 挂载的 channel move（由操作者决定）；发布/生命周期门禁继续由既有 store 校验负责。


## 10. Ability v4：版本运行健康与采用观测（只读）

- **健康报告内核（store）**：`store.getAbilityHealth({ abilityId, now, windowDays })` 返回 `ability-health/1`；纯读、不写库，时间窗口可注入 `now` 以便确定性测试；`windowDays` 必须为 1..365 的整数（否则 400 `ability_health_window_invalid`），未知 ability 404 `ability_not_found`。
- **聚合口径**：
  - `versions[]`：逐版本 `publishedAt/digest/lifecycle/channels[]`、`mounts.{total,resident,spawn}`、`executions.{total,window,lastAt}`；
  - `mounts`：扫描 `ability_mounts` 中 snapshot 含该 ability 的记录，按挂载时锁定版本归属；`stale` 与 `listMounts` 口径一致（版本 ≠ 当前 `stableVersion`）；
  - `executions`：扫描 `ability_spawn_executions` 的 `abilities` JSON，按版本/harness 计数，`window` 为时间窗口内次数；`lastAt` 为最近一次执行；
  - `contract`：扫描 `ability_contract_events` 中 `ability_ids` 含该 ability 的事件，输出 `events/window/ok/blocked/violations/byCode/okRate/blockedRate/lastAt`（无事件时 rates 为 null）与 `unattributed`（无版本归因的历史/无版本事件数）；各 `versions[].contract` 为按 `ability_entries` 归因到该版本的契约统计（v5，见 §11）；
  - `lastActivityAt` 为最近一次执行或契约事件的较大 ISO 时间。
- **HTTP / CLI / 客户端**：`GET /api/abilities/:id/health?windowDays=&now=` 公开只读；`facet ability health <id> [--window-days <n>] [--now <iso>]` 输出单行 JSON；`abilities-client.ts` 提供 `VersionedAbilityHealth` 类型与 `getVersionedAbilityHealth(id, { windowDays?, now? })`。
- **可见面**：`#/abilities` 展开详情新增「版本运行健康」面板（`data-testid=versioned-ability-health-{id}`），展示挂载/执行/契约汇总、逐版本挂载与窗口内执行、最近执行时间、通道标签，以及非稳定版本挂载与契约阻断提示；面板随展开加载，并在通道切换、生命周期应用、非 dry-run 挂载刷新后刷新。
- **开放边界**：只做观测展示，不据此自动回滚、不改变通道移动门禁；历史事件无版本归因保留为 `contract.unattributed`，不伪造版本。


## 11. Ability v5：契约事件版本归因（per-version contract）

- **存储与迁移**：`ability_contract_events` 新增 `ability_entries TEXT`（JSON 数组 `[{ id, version, digest }]`）；`initSchema` 通过 `PRAGMA table_info(ability_contract_events)` 检测旧表并执行 `ALTER TABLE ... ADD COLUMN ability_entries TEXT`，旧事件保持可读。
- **写入/读取**：`recordContractEvent` 把传入的 `abilities`（字符串或 `{ id, version, digest? }`）规范化为 `abilityEntries` 并写入，同时保留既有 `abilityIds` 列与 `event.abilities` 字段兼容旧消费方；读取时老事件无 `ability_entries` 则回退为 `{ id, version: null, digest: null }`（不伪造版本）。ACP 常驻与 spawn 运行时原本已传 `{ id, version }`（ACP 另带 digest），因此无需改运行时调用即可获得版本归因。
- **过滤**：`listContractEvents({ abilityId?, version?, ok?, code?, mountId?, limit? })` 新增 `version` 过滤；同时给出 `abilityId` 与 `version` 时要求**同一条目**同时匹配，避免多 ability 事件跨条目误配；HTTP `GET /api/abilities/contract-events?version=`（别名 `abilityVersion`）透传。
- **健康报告**：`getAbilityHealth` 输出 `versions[].contract`（schema 同能力级契约桶：`events/window/ok/blocked/violations/byCode/okRate/blockedRate/lastAt`），顶层 `contract.unattributed` 统计无版本归因事件；`versions[].contract.events` 之和 + `unattributed` = 顶层 `contract.events`。
- **CLI / 客户端**：`facet ability events <abilityId> [--version <v>] [--ok true|false] [--code <code>] [--limit <n>]` 输出 `{ ok: true, schema: "ability-contract-events/1", count, events }`；`abilities-client.ts` 的 `VersionedAbilityContractEvent` 增加可选 `abilityEntries`，`listVersionedAbilityContractEvents` 支持 `version` 查询。
- **可见面**：`#/abilities` 展开详情的「版本运行健康」逐版本行展示契约通过数 `ok/events`（无事件显示 `—`）；顶层存在无版本归因事件时展示提示；五语言 locale 同步。
- **测试命令**：`node --test lib/ability-store.test.js test/ability-v2-rbac.test.mjs facet/cli/ability-commands.test.mjs web/src/lib/abilities-client.test.mjs`（另覆盖旧表迁移与旧事件读取）。


## 12. Ability v6–v8：晋级门禁、灰度分流与 outcome/成本观测

### v6 晋级门禁、高风险确认与自动回滚

- **纯评估**：`lib/ability-promotion.js` 输出 `ability-promotion-eval/1`，`decision` 为 `allow | confirmation_required | blocked`；policy 字段 `windowDays`（1..365，缺省 30）、`minContractSamples`、`maxBlockedRate`（0..1）、`minOutcomeSamples`、`maxFailureRate`（0..1）、`requireHighRiskConfirmation`（缺省 true）。blocker codes：`insufficient_contract_samples`、`no_contract_data`、`blocked_rate_exceeded`、`insufficient_outcome_samples`、`no_outcome_data`、`failure_rate_exceeded`；高风险 codes：`major_version_bump`、`contract_changed`、`skills_removed`、`mcp_required_added`、`permissions_added`。`confirm: true` 仅将 confirmation 降为 allow，不消除 blocker。
- **Store**：`evaluateChannelPromotion` 只读；`promoteChannel` blocked 抛 409 `ABILITY_PROMOTION_BLOCKED`，需确认抛 409 `ABILITY_PROMOTION_CONFIRM_REQUIRED`（details 含 evaluation），确认后复用 `setChannel`；`rollbackChannel` 回滚到最近可用前驱并跳过历史 rollback 来源版本，避免在已否定版本间振荡；`evaluateChannelGuard` 输出 `ability-channel-guard/1`，`autoRollbackChannel` 输出 `ability-rollback/1`。
- **HTTP / RBAC**：`GET /api/abilities/:id/channels/:channel/promotion?version=` 公开只读；`PUT /api/abilities/:id/channels/:channel` 在 `gate: true` 或带 `policy` 时走 `promoteChannel`（支持 `confirm`/`windowDays`/`now`）；`POST .../rollback` 走 `rollbackChannel`；新增 `executionOutcome`、`channelRollback`、`rolloutSet` 写权限并同步 host wire。
- **CLI / 脚本 / 可见面**：`facet ability promote <id> --version <v> [--confirm] [policy flags]`、`rollback <id> [--to <v>]`、`guard <id> [policy flags] [--apply] [--now]`；确定性守卫脚本 `node scripts/ability-channel-guard.mjs [--apply] [--fail-on-degraded]`（默认 dry-run，degraded 且未解决时 `--fail-on-degraded` 退出 2）。`#/abilities` 通道管理走 gate，遇 409 confirmation 展示确认提示与「确认高风险晋级」按钮，并提供「回滚上一版」；五语言 locale 同步。

### v7 灰度百分比 / cohort 分流

- **内核**：`abilityRolloutBucket({ abilityId, channel, cohortKey })` 使用 FNV-1a 对 `${abilityId}:${channel}:${cohortKey}` 取模 100。`resolveAbilityBindings({ rolloutsById, cohortKey, agentId })` 仅在通配 range（`*`/latest）绑定上应用 rollout；目标与基线均须 active；`percentage >= 100` 全部走目标；`0 < percentage < 100` 且有 cohortKey 时 bucket < percentage 走目标否则基线；无 cohortKey 走基线；显式 range 忽略 rollout。`previewChannelMove` 会剥离候选通道的 rollout（未来 split 不计入影响预览）。
- **Store**：`ability_rollouts(ability_id, channel, version, baseline_version, percentage, updated_at, updated_by)`，`listRollouts/getRollout/setRollout/clearRollout`；`setRollout` 校验 percentage 0..100 整数、baseline ≠ target 且 active，非法 400 `ABILITY_ROLLOUT_INVALID`；`setChannel` 移动通道时删除该通道 rollout overlay；`versionsCatalogFor` 将 rollouts 传入解析。
- **HTTP / CLI / 可见面**：`GET /api/abilities/:id/rollouts` 公开只读 `ability-rollouts/1`；`PUT /api/abilities/:id/channels/:channel/rollout` 支持 `{ clear: true }` 或 `{ version, percentage, baselineVersion? }`（RBAC `rolloutSet`）；`facet ability rollout <id>` 设置/清除/列出；`abilities-client.ts` 新增类型与 `listVersionedAbilityRollouts/setVersionedAbilityRollout/clearVersionedAbilityRollout`；`#/abilities` 通道管理内提供 rollout 设置/清除与当前列表，五语言 locale 同步。

### v8 按版本 outcome / 成本观测

- **存储与迁移**：`ability_spawn_executions` 通过 `initSchema` 的 `PRAGMA table_info` 自动 `ALTER TABLE` 增加 `outcome/duration_ms/tokens/cost_usd/turn_count/finished_at/error`；`recordSpawnOutcome(executionId, fields)` 仅接受 `success|failed|cancelled|unknown`，拒绝负数/非整数（400 `ABILITY_OUTCOME_INVALID`），未知执行 404 `ABILITY_EXECUTION_NOT_FOUND`。
- **健康报告**：`getAbilityHealth` 顶层与逐版本新增 `outcomes` 桶（`total/withOutcome/success/failed/cancelled/unknown/successRate/failureRate/lastAt` 与 `durationMs/tokens/costUsd/turns` 的 `{ observed, total, avg }`，缺失指标 avg 为 null）；逐版本 `contract` 增加 `windowOk/windowBlocked/windowViolations/windowOkRate/windowBlockedRate/windowViolationRate`，无窗口事件时比率为 null。
- **运行时上报**：spawn 会话 `facet/cli/work-session.mjs` 每轮 transcript 结束时通过 `createAbilityOutcomeTracker` 累计 `turnCount/durationMs/tokens/costUsd/outcome/error/finishedAt`，仅上报存在的 executionId；tokens 支持 `totalTokens/total_tokens/tokens` 或 input+output 求和，成本仅接受 USD 口径，缺失保持 null；上报失败不影响会话。
- **HTTP / CLI / 可见面**：`POST /api/abilities/executions/:id/outcome`（RBAC `executionOutcome`）；`facet ability outcome <executionId> --outcome ... [--duration-ms] [--tokens] [--cost-usd] [--turns] [--error]`；`abilities-client.ts` 类型与健康字段扩展；`#/abilities` 版本健康行展示 outcome 成功率、样本与均值（有观测时），五语言 locale 同步。

### 13.8 客户本机那一侧：`facet-cloud` 一条命令，不是一份接入文档

前面几节全是云端在做的事。但"本地能调云端"这件事在客户眼里只有一个面：
**在自己机器上敲一条命令，然后能力就能用**。所以补了两件东西，不是一个 SDK 说明书：

- `lib/ability-cloud-client.js`（`ability-cloud-client/1`）——设备侧客户端。每次新建客户端都
  从盘上取/生成一对 Ed25519 设备密钥（`0600`），挑战-应答签名在本地做；`pair / listDevices /
  revokeDevice / setGrant / listGrants / revokeGrant / mintToken / decide / wake / releaseWake /
  report` 一一对应服务端 13 条路由。
- `facet/cli/ability-cloud.mjs`（命令名 `facet-cloud`）——把上面这些包成可敲的命令：
  `login / pair / devices / grant / grants / revoke / token / decide / wake / release / status / report`，
  全部支持 `--json`（给 agent 和脚本读），用法错误 exit=2、业务拒绝 exit=1 并原样打出错误码。

三条刻意的设计：

1. **登录要真验一次**。`login` 不是把 token 写进文件就完事——它会先调一次 `GET /devices`，
   只有云端认这个身份才落盘；否则你会在三天后发现"登录过"却一直 401。
2. **令牌不落盘、不缓存**。`mintToken` 每次现换（TTL ≤3600s），CLI 的 `decide/wake` 没给令牌就
   当场换一个 120 秒的。这样"收回授权后立刻失效"才是真的——盘上没有任何能继续用的凭据。
3. **没有平台身份就不发请求**。`createAbilityCloudClient` 在 bearer 为空时直接抛
   `ability_login_required`，测试里用一个计数 `fetch` 证明**零请求发出**。不做"先试着连一下看看"，
   因为那会变成匿名放行的后门。

设备身份与主体身份是两件事：bearer 证明"你是这个客户"，设备密钥证明"是这台机器"。
两者都在，云端才认；只有其中一个，云端给的是可区分的拒绝码（`ability_login_required` /
`ability_device_attestation_invalid` / `ability_device_binding_mismatch`），而不是一句笼统的 403。

验证：`test/ability-cloud-client.test.mjs` 4/4（真 express + 真 HTTP；含密钥 `0600` 与复用不重生成）、
`test/ability-cloud-cli.test.mjs` 1/1（真子进程跑 CLI，真 HTTP，释放后进程必须消失）。

### 13.9 一个"客户第一次调用必然失败"的槽位冲突（已修）

平台身份本身就是 `Authorization: Bearer rbac1.…`（`lib/rbac-identity.js` 的 HMAC 短期凭证），
而云访问路由的取令牌逻辑此前把 `Authorization` 里**任何** Bearer 都当成 ability 令牌。于是真实现场是这样：

```
Authorization: Bearer rbac1.<payload>.<sig>     ← 平台身份
（没带 ability 令牌）
→ 路由把它当 ability 令牌 → ability_token_invalid → 403
```

客户第一次接进来就会撞上，而且现象像"令牌坏了"，实际是**槽位冲突**。

现在的规则（顺序固定）：

| 位置 | 含义 | 是否当 ability 令牌 |
| --- | --- | --- |
| `body.token` | 显式令牌槽位 | 是（哪怕写的是 rbac1，也照令牌校验 → fail-closed，不静默当成没带） |
| `x-ability-token` | ability 令牌专用头 | 是 |
| `Authorization: Bearer <非 rbac1>` | 兼容 `facet hosting` 落的端点配置 | 是 |
| `Authorization: Bearer rbac1.…` | 平台身份 | **否**，按"没带令牌"处理 |

客户端随之把 ability 令牌改走 `x-ability-token`，于是两种凭据能同时带（这才是真实现场：
"我是谁"和"我被授权用哪个能力的哪个工具"是两件事，不该抢同一个头）。

顺带补了 `inspectPlatformIdentity(token)`：离线读出 `rbac1` 的 `kind/id/exp/剩余秒数`（不验签，
客户端没有 secret）。作用是 `facet-cloud login` 能在**发请求之前**告诉你"这个身份还剩 8 分钟"
或者直接 `ability_login_expired`——比让用户对着 401 猜要强。

验证：路由套件 **30 → 32**（新增槽位冲突三态 + `x-ability-token` 单独可用）、客户端 **4 → 5**（离线自检）。

### 13.10 从"能唤醒"到"能干活"：`POST /cloud-access/invoke`

唤醒跑通时有个真问题没解决：**起来的那 120 秒在干什么？** 之前是 `setInterval(()=>{},1000)`——
账是真的、活是假的。这一节补的就是"活"。

一次调用只发一个请求（不用先 wake 再 invoke，调用本身就是唤醒）：

```
门（身份/令牌/授权/配额） → 唤醒或复用槽 → 执行工具 → 续命 → 返回结果
```

四类失败必须能分辨，否则运维就是在猜：

| 情况 | HTTP | 错误码 | 机器状态 |
| --- | --- | --- | --- |
| 我的参数/工具不对 | 403 | `ability_tool_not_granted` | 零进程（门在起之前） |
| 工具自己报错 | 500 | `ability_tool_error` | 进程仍在（机器没死，是能力返回了错） |
| 超过超时 | 504 | `ability_invoke_timeout` | 半死 worker **被销毁**（留着它账会记错人） |
| worker 掉线 | 503 | `ability_worker_exited` | 槽被销毁，下次调用重新冷启 |
| 没登录 | 401 | `ability_login_required` | 零进程 |
| worker 不认识这个工具 | 500 | `ability_tool_not_found` | 不返回假结果 |

通道是 `ability-worker-runner/1`：真子进程 + 行分隔 JSON（`ability-worker-request/1` /
`ability-worker-response/1`）。接入真能力时换的是工具映射，不是协议。当前参照 worker 在
`scripts/ability-worker-reference.mjs`，facet 侧用 `FACET_ABILITY_WORKER=<脚本路径>` 接上；
没配就 `/invoke` 返回 503 `ability_invoke_unsupported`——**不假装执行过**。

实测（`node scripts/ability-invoke-demo.mjs`，8/8，本机真跑）：

```
✓ 调用前云端 worker 进程数为 0                 实测 0 个
✓ 第一次 invoke 真的执行出结果                 "来自本机的调用"
✓ 第一次是冷启                                92ms
✓ 同会话复用同一个 worker 进程                 pid 67879
✓ 热调用更快                                  冷启 92ms vs 热调 1ms
✓ 重活留在云端（100 万次循环）                3ms，结果 1000000
✓ 执行时云端确实只有 1 个常驻 worker           实测 1 个
✓ 释放后进程归零                              实测 0 个
```

冷启 92ms vs 热调 1ms 这组数字就是"唤醒成本只付一次"的直接证据；本机只承担 1ms 的往返，
100 万次循环留在云端跑——这才是"重件不必搬到本机"的具体含义。

顺手修掉一个零值缺陷：`timeoutMs` 缺省时 `Number(null) === 0`，被当成"0 毫秒超时"，
每次调用立刻 504。路由、runner、客户端三处统一改成"只认正数"，并加了 CLI 侧的真实调用用例。

### 验证范围

- `node --test` 覆盖 store/kernel/route/CLI/client/guard/work-session：晋级三态与确认、blocked 阈值、守卫回滚与防振荡、rollout 分桶与校验、outcome 校验/聚合/自动上报；`openspec validate ability-promotion-gates ability-rollouts ability-outcome-observability --strict`；`npm run check:locales`；Biome；`node scripts/rbac-host-wire-gen.mjs --check`；`tsc --noEmit -p web/tsconfig.json`（仅既有无关错误）。

### 13.11 客户第一次怎么进来：绑定码换平台身份（第十片）

前九片把"本地能调云端"做通了，但入口一直是"现成的 bearer 传进来"。客户第一次没有 bearer——
这一片把首登接上真实机制，而不是自造一套：

**正路是 facet 自己的配对门**：`POST /api/app/pair {code, deviceId, pubkey, label}` → `{token, email}`。
那枚 token 就是平台身份（`withAppBearer` → `appAuth.accountFromToken` 解析出的 account），
也就是云访问门 `subject` 的来源。绑定码来自 `/api/mp/bindcode`（登录后可见，6 位、5 分钟、单次消费）。

```
facet-cloud login --url https://facet.example.com --code 482913
#  → POST /api/app/pair（用同一对设备公钥）→ app token → 写 0600 状态文件
#  → 立刻 GET /devices 真验一次，验不过就不算登录成功
facet-cloud pair --name my-mac
facet-cloud grant --ability phone-farm@1.2.0 --tools echo,count --expires 7d
facet-cloud invoke --session s1 --ability phone-farm --tool echo --args '{"text":"hi"}'
```

同一对 Ed25519 密钥，两处编码（这里吃过的两个 400 都来自这件事，已修）：

| 层面 | 要求的形态 | 原来的写法 |
| --- | --- | --- |
| 配对门 `pubkey` | JWK 的 `x`：base64url 裸 32 字节，`^[A-Za-z0-9_-]{43}$` | SPKI DER 的 base64（直接被 400 "无效的设备公钥"） |
| 配对门 `deviceId` | `^[A-Za-z0-9._-]{1,64}$` | CLI 默认 `cli:<host>`（冒号，400 "无效的设备标识"） |

现在客户端在边界上就归一：`normalizeDeviceId()` 一律改写成合法字符集并截断，`publicKeyJwkX()`
现场把 DER 转成 JWK `x`——客户不需要知道有这两种写法。

**`Authorization` 里的 Bearer 到底是谁**：三片下来这条规则演化了三次，最终按**结构**判：

| 形态 | 是谁 | 处理 |
| --- | --- | --- |
| `rbac1.<payload>.<sig>` | 平台 RBAC 身份 | 按"没带令牌"处理 |
| `<claims>.<sig>`（一个点） | ability 短期令牌 | 按能力令牌校验，验不过就 `ability_token_invalid` |
| `h.p.s`（两个点，JWT） | app 配对令牌 / mp 令牌 | 平台身份，不当令牌 |
| 不成形 | 谁也说不清 | 平台身份（真不成立时 `gate` 早已 401） |

这条规则是被三个真实失败逼出来的：先是"任何 Bearer 都当令牌"（首调必挂），再是"已登录就忽略 Bearer"（把
'已登录主体用 header 带令牌'这条旧路径弄坏），最后落到"按段数判"——旧路径与首登路径同时成立。

**登录之后"感觉不到差异"**：调用时没给令牌，客户端就现换一枚（TTL ≤ 3600s，按 `(能力, 工具)` 收窄）。
这不是绕过鉴权——收窄范围正好等于本次这一调，只补上时间边界；换来的令牌一样被门校验，
按 `count` 换的令牌去调 `echo` 仍然 `ability_tool_not_granted`（测试里真断言了这一条）。

**码是一次性的**：同一个绑定码再用第二次 → `ability_bind_code_invalid`（配对门的 400 只回中文文案、
不带机器码，客户端在这一处补稳定码，不让中文句子冒充 `code`）。

### 验证范围（第十片后）

- `node --test packages/facet-kernel/src/ability*.test.js test/ability-cloud-access*.test.mjs test/ability-deploy-stamp.test.mjs test/ability-device-challenge.test.mjs test/ability-metering.test.mjs test/dashboard-rbac.test.mjs test/ability-wake-executor.test.mjs test/ability-cloud-client.test.mjs test/ability-cloud-cli.test.mjs test/ability-invoke.test.mjs test/ability-cloud-first-login.test.mjs` → **170/170**（新增首登链 1 + CLI 首登 1）。
- 首登链那一测不是 mock：真 express 挂生产配对路由与云访问路由，绑定码由服务端码池真发，
  真换 token、真配对设备、真授权、真跑 worker 子进程，再验"码不可复用"与"没有身份不许放行"。

### 13.12 云端能力目录：先"看见"再调（第十一片）

本地要能自己发现"云端能承担什么"，而不是靠人抄一份清单。`GET /api/abilities/cloud-access/catalog`
（`ability-cloud-catalog/1`）只收**manifest 声明了驻留档**的能力——"云端跑得起来"是一句承诺，
不能拿没声明的东西凑数；服务面（重件）声明不自洽的也不上目录（fail-closed）。

```
facet-cloud catalog
# 云端能力 3 个（重件 1 个）
#   phone-farm@1.2.0    重件·device  驻留 on-demand   2 个工具  需登录
#   legal-research@1.0.0 常规         驻留 on-demand   4 个工具  需登录
# 未上目录：
#   - mystery-kit: ability_residency_undeclared（manifest 未声明 hostProfile：云端不承诺承担）
```

每条给客户的事实：`ability{id,version,digest}`、`residency`（服务面声明的 mode 优先）、
`serviceFace`（device/data/batch 或 null）、`heavy`、`tools`、`eval.loginRequired` / `eval.anonymousAllowed`。
被跳过的进 `skipped[]` 带 `code` 与 `reason`——不静默丢，运维能当场看出"为什么它不在"。

facet 侧的来源是能力注册表本身（`abilityStore` 的 stable/latest 版本 manifest），不是另一份手写配置：
注册表里发布的能力一旦声明了驻留档，就会自动出现在目录里。RBAC 动作 `ability.cloud_access.catalog`
（已知动作 21→22），未登录 401 且不下发目录。

### 验证范围（第十一片后）

- ability 全量 **172/172**（新增目录 2 条：builder 五种输入的真过滤 + 未登录 401/登录后 200）；
  CLI 套件在同一个真服务里断言 `catalog --json` 的 count/heavyCount/hostProfileId/工具清单/skipped。

### 13.13 挂载期驻留规划：客户只写「要哪个能力」（第十二片）

前面几片解决了"能不能调云端"，这一片解决"客户要不要改挂载"。答案是**不用改**：
`planAbilityResidency`（`ability-residency-plan/1`）把一份只写能力名的挂载落成三态，且是纯函数、无 I/O：

| 情形 | 结果 | 说明 |
| --- | --- | --- |
| 本地装得下 | `local` | 本机优先：延迟与离线都不吃亏 |
| 本地没有、云端目录有、已授权 | `cloud` | 重件带 `serviceFace`/`heavy`；`requires` 按目录 `eval` 判登录 |
| 本地没有、云端有、未授权 | `blocked` + `ability_not_granted` | 能看见 ≠ 能用，不假装可用 |
| 两边都没有 | `blocked` + `ability_not_available` | 明确说不通，而不是静默跳过 |

```
facet-cloud plan --bindings phone-farm,legal-research,mystery-kit --local legal-research
# 挂载 3 个能力：本地 1 · 云端 1 · 不通 1
#   legal-research  本地
#   phone-farm      云端  重件·device 需登录  2 个工具
#   mystery-kit     不通  ability_not_available（not-local-and-not-in-cloud-catalog）
```

这就是"托管到万星不用改挂载"的那一层：同一条声明在本地与云端都能跑，差异只在结果从哪儿取，
agent 不感知两套东西。规划层不猜价格、不算配额——那些属于计量与账务。

### 验证范围（第十二片后）

- ability 全量 **176/176**（新增规划 4 条）；CLI 套件在真服务上跑 `plan --json`，与内核同一份计划对照。

## 13. Ability v9：云端托管与本地调用（同一能力，两种驻留）

目标不是"再做一个云版本的能力"，而是让同一个能力在客户本地 cell 与万星云端**同源同语义**：能力本体只有一份规范（`ability.json` + digest），本地与云端各自选择驻留形态；客户侧的 agent 调用方式不变，差异只体现在档案里可读的字段，而不是体验上的"另一套东西"。

### 13.1 驻留档案：把"本地与云的差异"变成声明（`ability-host-profile/1`）

- **封闭字段**：`mountModes`（`resident | spawn | service`）、`isolation`（`cell | pod | process`）、`egress`（`declared-only | open`）、`warmPool`（`hot | warm | cold`）、`redundancy`（`none | multi-node`）、`channelRouting`（`stable | canary`）、`releaseLag`（`seconds | minutes | hours | days`）。未知键一律 `HOST_PROFILE_UNKNOWN_FIELD` 拒绝；**缺失键解释为"不支持"**，不得由其它键推断——这样"本地少了什么"永远能在档案里读到，而不是靠猜。
- **按需驻留**：`mountModes: ["spawn"] + warmPool: "cold"` 即"只在被调用时起，其余时间不占常驻资源"的声明形态；`service` 表示该能力以长驻服务面提供（`device` / `data` / `batch` 三面）。客户侧不因为驻留形态不同而改调用方式。
- **驻留账**：`ability-residency/1`（`simulateResidency`）对一段真实调用序列出账：`awakeSeconds`（实际持有秒数，含 idle 续命）、`residentSecondsIfAlwaysOn`（同窗口常驻占用）、`savedRatio`（两者比）、`coldStarts` / `warmReuses` / `releases`、按 `sessionId` 的分段数与"身份稳定"标记。`warmHoldSeconds` 内再调不重复冷启；`warmSlots=0` 时如实每调都冷启；`maxWakeSegments` 超限报 `ability_residency_segments_exceeded` 并点名会话（防无限续命）；档案没有可承载形态报 `ability_residency_unsupported`，不冒充按需。
- **边界（说清楚）**：这是**决策层**，不是唤醒执行器。真起容器 / 复用 warm 槽 / 跨唤醒保住会话上下文仍在 `us-ability-on-demand-residency`（draft）与 change tasks 6.x——所以 story 不升 ready。当前能保证的是"账算得出来、话不说满"。

### 13.2 同源平价（`ability-parity/1`）

- **比较的是语义，不是观感**：对同一能力在两端各跑同一组五项语义断言，逐字节比较输出；kernel 版本不锁步时先 `blocked`（`ability_kernel_mismatch`），不允许"两个内核各说各话还都算过"。
- **增强只标注不掺水**：云侧多出来的能力记为 `enhancement`，若它改变了已有的语义结果则直接 `PARITY_ENHANCEMENT_SEMANTIC` 报错——增强只能"多做"，不能"改答案"。
- **用途**：这是"客户感知不到差异"的可验证形式；也是替换实现（重写、换运行时、搬到云端）时的回归闸。

### 13.3 服务面：本地装不下的能力走云端（`ability-service/1`）

- **三面**：`device`（一台手机/电脑农场）、`data`（几十 GB 级库，本地不下载）、`batch`（长批处理）。服务面是**声明**，可投影成 `ability-endpoints/1` 供 agent 发现。
- **硬约束**：拒内联凭据（`ABILITY_SERVICE_SECRET_INLINE`）、拒裸 shell（`ABILITY_SERVICE_UNSAFE_TOOL`）、重件必须绑身份（`HEAVY_REQUIRES_IDENTITY`）、`data` 面默认只出结果不导原始行（`ABILITY_DATA_EXPORT_FORBIDDEN`）。这些是"云端替客户处理他不便处理的事"的边界：能代跑，不能代拿数据。
- **为什么云端更省**：同一份重件（库、设备农场、GPU 型工具）在云上按池化共享，客户本地不必为"偶尔用一次"常驻几十 GB 与一整套依赖；这是资源账，不是话术——见 13.6 的 `R = 本地常驻 / 云端实占`。

### 13.4 云端访问：登录、设备身份、授权五元组、短期令牌

- **设备身份**：`POST /devices/challenge` → `POST /devices`（Ed25519 挑战-应答，nonce 一次性绑 subject，拒重放/跨设备/篡改/过期；PEM 与 base64 SPKI 都收）。错误码 `ability_device_attestation_invalid` / `ability_device_key_invalid` / `ability_device_binding_mismatch`。
- **授权五元组**（`subject + abilityId@version + digest + tools + quota`）：`PUT /grants` 写入（工具非空、去重、排序；配额非负；`expiresAt` 必须未来，否则 `grant_invalid`），`GET /grants` 列出（过期项读侧即不存在），`DELETE /grants` 收回（立即生效，不等 TTL）。
- **短期令牌**：`POST /token` 签发，TTL ≤ 3600s，绑定 tenant + ability@version + digest + 工具白名单；令牌没写的工具一律 `ability_tool_not_granted`；摘要只出计数，令牌字面量不进审计。
- **单一裁决点**：`POST /decide` → `decideAbilityAccess`，deny 优先顺序为 撤销 → 未登录（`ability_login_required`）→ 令牌 → 五元组 → 软配额（`allow=true, limited=true`，不硬拦）。RBAC 拒绝返回 403 并带 `decisionId`；`FACET_ABILITY_TOKEN_SECRET` 未配置直接 503，不兜底。
- **落库**：四张表 `cloud_access_devices / cloud_access_grants / cloud_access_usage / ability_metering_samples`；facet 启动时有 PG 连接池就用 PG store，否则退回内存并 `console.warn`——**内存档只用于单机开发，不是生产形态**。
- **RBAC 动作**：`CLOUD_ACCESS_ACTIONS` 8 个（`pair`、`list_devices`、`mint`、`decide`、`revoke`、`grant`、`list_grants`、`revoke_grant`），`KNOWN_ACTIONS` 合计 18。

### 13.5 唤醒执行器：只在该起的时候起，到点真停（`ability-wake-executor/1`）

- **生命周期**：`acquire`（调用来了才起）→ `touch`（每次调用续命）→ `sweep`（idle 到点**真 stop**；支持 suspend 的 runner 进 warm 池，超 `warmHoldSeconds` 销毁）→ `release`（主动停）。没有后台"常驻池"：槽位数只由正在被用的会话决定。
- **会话身份不变**：槽位按 `sessionId` 复用，同一会话反复调用不重复起（`coldStart:false`）；唤醒不新建会话。
- **代价说清**：`maxLive` 满 → `ability_wake_capacity_exhausted`（HTTP 429），不排无限队列；`runner.start` 抛错 → `ability_wake_failed`（HTTP 503）且不留半死的槽；未配置执行器 → `ability_wake_unavailable` 503，**不假装能起**。
- **门在起之前**：`POST /api/abilities/cloud-access/wake` 先过 `decideAbilityAccess`（身份 → 令牌 → 授权五元组 → 配额），门不过直接 403 且执行器零调用；过了门才 `acquire`，同时 `bumpUsage`。
- **runner 可插拔**：`createProcessWakeRunner` 用真子进程（`process.kill(pid,0)` 可探活），pod / 沙箱 runner 只要实现 `start/suspend/resume/stop` 即可替换，契约不变。facet 侧默认关，`FACET_ABILITY_WAKE=1` 才开；idle / warm / 容量都可用环境变量调。
- **实测**：`test/ability-wake-executor.test.mjs` 12/12（含真子进程探活与退出后 ESRCH）；`scripts/ability-wake-demo.mjs` 7/7（零进程起步 → 真 pid → 同会话不重启 → idle 真停 → `warmHold=0` 如实冷启 → 退出不留孤儿）。

### 13.6 计量：先只做数据，不出价目

- **只采样不结算**：`POST /metering/samples` 归一化采样（`provisionedUnits` / `activeSeconds` / 唯一 `traceId`），缺租户归因落 `unknown` 且**在报表里可见**（不静默丢），按 `traceId` 幂等复算。
- **两个比值**：`U = 计量单元/调用`、`h = 活跃秒/墙钟秒`、`R = 本地常驻 ÷ 云端实占`（分母缺失或为 0 时报 `ability_metrics_incomplete`，不出数——宁可空着也不编）。
- **实测样例**：cloud `provisionedUnits=120` vs local `43200`、`activeSeconds=1.2`、`h=0.5` → `U=0.01 / h=0.5 / R=360`；含 1 条重放的样本集 → `deduped=1, calls=3, unattributed=1, U=0.0108, h=0.6667, R=360`。
- **价目后置**：本期不写价格、不做扣费闭环；先把"哪个客户、哪个能力、哪次调用、占了多少"记准，价目表等有真实客户用量再定。

### 13.7 端到端：本地设备真的调通云端能力（顺带修掉两个时钟单位缺陷）

`scripts/ability-cloud-access-e2e.mjs` 不是 mock：起一个真 express 服务（挂的是生产同一份
`registerAbilityCloudAccessRoutes`），客户端做真 HTTP、真 Ed25519 签名配对、真子进程唤醒并用
`process.kill(pid, 0)` 探活。12 项断言覆盖：未登录 401 且不下发挑战 → 配对 → 授权五元组（工具去重）
→ 签短期令牌（只含被授予的工具）→ 裁决 allow → 令牌外工具 403 → 唤醒起真进程 → 同会话复用
→ 释放后进程消失 → 收回授权后裁决立即 `ability_grant_missing`。其中裁决那一步走 `Authorization: Bearer` 头
而不是 body.token——本机用 `facet hosting` 落的是 header，这条路径必须同样成立（坏令牌仍 403，不许退化成匿名）。

跑它当场抓到三个只有真实时钟才暴露的缺陷，已修：

| 缺陷 | 原写法 | 后果 | 现写法 |
| --- | --- | --- | --- |
| 令牌有效期当成毫秒 | `exp = now + ttlSec` | 令牌实际只活 1–3.6 **秒**（默认 300 秒的令牌活 0.3 秒），远端一慢就 `ability_token_expired` | `exp = now + ttlSec * 1000` |
| 配对挑战有效期当成毫秒 | `expiresAt = now + ttlSec` | 挑战只活 120 **毫秒**，跨网络往返即过期，配对随机失败 | `expiresAt = now + ttlSec * 1000` |
| 收回授权与令牌不匹配同码 | `grant-missing` 复用 `ability_token_scope_mismatch` | 客户端分不清"授权被收回"与"令牌不对"，运维没法判 | 新增 `ability_grant_missing` |

这些都是单测用固定时钟跑不出来的——固定 `now` 时 `now + 300` 与 `now + 300000` 都"没过期"，
只有真实 `Date.now()` 才暴露。

### 验证范围

- `node --test packages/facet-kernel/src/ability*.test.js test/ability-cloud-access*.test.mjs test/ability-deploy-stamp.test.mjs test/ability-device-challenge.test.mjs test/ability-metering.test.mjs test/dashboard-rbac.test.mjs test/ability-wake-executor.test.mjs` → 159/159（路由套件 32）；`node --test test/ability-cloud-client.test.mjs test/ability-cloud-cli.test.mjs` → 6/6（客户端 5 + CLI 1）；两组合计 165/165；加 `test/ability-invoke.test.mjs` 后总计 **168/168**；`node scripts/ability-hosting-demo.mjs` → 22/22（`--drift` 仍按设计 blocked 并点名 `device.device_info`）；`node scripts/ability-metering-report.mjs tests/fixtures/ability-metering/two-tenants.jsonl --json`。
- `node scripts/ability-cloud-access-e2e.mjs` → 12/12；`node scripts/ability-wake-demo.mjs` → 7/7；`node scripts/ability-residency-report.mjs tests/fixtures/ability-residency/four-calls-one-day.json` → `savedRatio 172.75`。
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-layer.yaml`（v31 / 28 stories）；change 包 `openspec/changes/ability-hosting/`（acceptance A1–A18 全绑可跑命令）；`node scripts/ability-invoke-demo.mjs` → 8/8。

## 13.14 云端能力执行通道 pod 化（A22）

唤醒执行器只认一句契约：`runner.start({sessionId})` 回一个带 `request()` 的 handle。落地时有两条通道，
**协议、超时、失败码、日志处理一字不改**（`ability-worker-channel/1`，一行一个 JSON）：

| 通道 | 怎么建 | 用在哪 |
| --- | --- | --- |
| `createWorkerWakeRunner` | `node <script>` 起本机子进程 | 单机自托管、开发、CI |
| `createPodWakeRunner` | `kubectl exec -i [--context] [-n] [-c] <pod> -- node <script>` | 云端托管（进程活在 pod cgroup 里，pod 回收即结束，不在宿主进程表常驻） |

实现上两者共用一个 `createLineChannel()`：差异只剩 `buildArgv()`。故意不把"建 pod / 删 pod"放进 runner——
那是编排层的事，塞进来这里就变成第二个调度器，而契约只承诺"把请求送进一个已经跑着的 pod"。

facet 侧三档选择（`facet/index.js`）：
`FACET_ABILITY_POD`（目标 pod）> `FACET_ABILITY_WORKER`（本机脚本）> 都没有 → 只起进程的 runner
（支持 wake、`/invoke` 明说 503 `ability_invoke_unsupported`，不假装执行过）。pod 档默认 pod 内脚本
`/app/ability-worker.mjs`、单次超时 30s（`FACET_ABILITY_WORKER_TIMEOUT_MS` 可调）。

验证用**真子进程的假 kubectl**（一个会被 exec 的可执行文件，不是 mock 函数）：记 argv、按行回协议响应。
四条判据——argv 拼装严格、echo 成功且非协议 stdout 进 `notes`、`fail` 的 worker 错误码原样上抛、
通道退出后 `alive=false` 且后续请求 `ability_worker_exited`。缺 pod / 缺脚本构造即 throw，避免"空转 runner"。

### 同轮修的真实缺陷：启动期 TDZ

把 `listHosted: abilityStore ? … : null` 加进 `registerAbilityCloudAccessRoutes({...})` 时，`let abilityStore`
还写在同文件后面 350 行——模块求值先执行注册调用，读到未初始化的 `let`，`ReferenceError: Cannot access
'abilityStore' before initialization`，facet 直接起不来。单测全绿、`node --check` 也绿（语法没问题）。
修法是把 registry 初始化提到注册之前；防复发是 `scripts/check-facet-init-order.mjs`（+ `test/check-facet-init-order.test.mjs`，
CI 步骤 `Facet entry init order`）：扫出一模块里被顶层 `register*()` 调用引用、却在后面才声明的 `let/const`，点名名字与行号。

## 13.15 首次滚到 fd-prod 的实录（以及这个节点上滚版真正的成本）

`fd-prod/facet` 从 `facet-dcec92b` 前滚到 `facet-36e6954`（快照 36e6954，源 gitee/main `fc97cc38cd`，
ccr digest `sha256:1693e7dd…`），线上 `1/1 Running`。判据不是"pod 起来了"，而是**旧片没有的路由现在有**：

| 请求 | 旧片 `facet-dcec92b` | 新片 `facet-36e6954` |
| --- | --- | --- |
| `GET /api/health` | 200 | 200 |
| `GET /api/packs` | 200 | 200 |
| `GET /api/abilities/cloud-access/catalog`（未登录） | 404（无此路由） | **401**（有路由、要登录） |
| `GET /api/abilities/cloud-access/devices`（未登录） | 404 | 401 |

过程里撞到三件真事，都不是代码问题，却决定"云端托管"能不能当生意做：

1. **`image-gc-cheap8` 会把刚预热的新片删掉。** `node-debugger-privileged` 里每 15 分钟跑一次
   `crictl rmi --prune`（阈值 `PRUNE_MIN=75%`，该节点盘 81%）。预热（临时 pod 拉一版）后 3 分钟内若还没
   切过去，镜像就因为没有容器引用被清掉——"先预热再切"这个直觉动作在这台机上不成立，除非同时把 GC 停掉。
2. **该 GC 的 `content prune` 与在飞拉取并发会毁掉拉取。** kubelet 日志实证：
   `failed commit on ref "layer-sha256:…": rename …/io.containerd.content.v1.content/ingest/… no such file or directory`
   → `ErrImagePull` → 退避重试。正式滚版必须"先停 GC，再让 kubelet 拉完，最后恢复 GC"。
3. **Recreate + hostNetwork 让新旧 pod 争 3200。** 新 pod 起来时旧 pod 还没放端口，`exit=1` 连撞两次才稳
   （restartCount=2）。这是策略的代价：`Recreate` 是为了释放 hostPort，但它把"短暂不可用"变成"端口抢锁"。

冷拉 450MB 实测 **14 分 58 秒（约 0.5MB/s）**，这段时间市场面 502。三条可选的改进，按性价比排序：

- **把 GC 与滚版串起来**：滚版流程里先 `suspend` 该节点的 image-gc cronjob、预热+切换、再 `resume`；
- **镜像是 450MB 的压缩片**：facet 只需要自己的导入闭包与薄 SPA，继续压（1000MB 预算只是上限，不是目标）；
- **换盘/换节点**：这个 hostPath 节点的盘只剩约 6GB 空闲，image GC 是它的必然反应；把 facet 挪到有余量的节点，
  或在节点上给 containerd 单独一块盘，能一次性去掉"每滚一版就进一次 GC 拉锯"。

（本节当时只记录事实与人工顺序；下一节把顺序落成了脚本，并在生产上跑通了 preflight。）

## 13.16 滚版编排：把「掉 15 分钟」变成一个可复算的数字（facet-roll/1）

上一节的三件事决定了滚版不能靠人肉照看，`scripts/facet-roll.mjs` 就是那份顺序的可执行版本：

```
读当前镜像（回退基准）
  → 停目标节点的 image GC cronjob
  → 建临时预热 pod（nodeSelector 钉节点、IfNotPresent、command=true），等到 Succeeded 才算"镜像真在节点上"
  → kubectl set image 切 Deployment
  → rollout status 等收敛
  → 探针（默认按服务语义判：2xx/3xx/401/403 都算活；也能钉死期望码）
  → 无条件恢复 GC
失败（预热失败/超时、rollout 超时、探针不过）→ 切回旧片 + 等旧片收敛 + 恢复 GC + 退出码 1
```

三个设计上的硬约束，都是上一节的坑换来的：

1. **预热与切换不可交换。** 预热失败或超时，一格都不许切——单测里断言「预热 Failed 时 `set image` 调用次数为 0」。
2. **失败必须自带回退。** 探针 500 也算失败（语义级失败，不是"pod Ready 就算成功"），回退后要等旧片真的收敛，
   不能只发一条 `set image` 就宣布干净。
3. **GC 必须无条件恢复。** 脚本里 `suspend:false` 在 finally 语义的位置上，异常路径与回退路径都会执行；
   否则一次失败的滚版会留下"GC 一直停着"的隐形状态，节点盘慢慢被旧层吃满。

窗口不是靠肉眼估：滚版期间按 `--watch-interval` 轮询第一个探针 URL，把坏样本数 × 间隔记成
`watch.downtimeSeconds`。判据是**累计不可用 < 60 秒**，所以输出的 JSON（`facet-roll/1`）里必须有这个数字。

已实测：在生产环境跑 `--preflight-only`（停 GC → 预热当前片 → 删临时 pod → 恢复 GC）全程约 5.7 秒，
结束后 cronjob 的 `spec.suspend` 回到 `false`。尚未实测：带着一个新镜像做的完整前滚（等第一版瘦身镜像出来
再用同一脚本做真正的窗口测量）。
