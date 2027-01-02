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

## 13.17 镜像瘦身：先量，再删，删之前先证明「facet 用不到它」

滚版慢的真正原因是节点要从镜像仓拉 454MB（压缩后）并展开成 1.46GB。凭感觉删依赖会删出线上白屏，
所以瘦身做成了**名单 + 双向校验**，而不是一次性手工 `npm prune`：

```
scripts/facet-image-prune.mjs            # facet-image-prune/1
facet-image-prune.json                   # 名单：每条含量级 + "facet 为什么不需要"
  --check   离线闸：名单里的包若被 facet 入口闭包直接引用 → 红，并点名是哪个文件引的
  --apply   构建期：先求冻结闭包，再沿 dependencies/peer/optional 求传递闭包，
            只有两者都不含的才删，其余打印 skip 原因；输出 freedMB
```

`--check` 进 CI（`Facet image prune list vs import closure`），意思是：**名单只说它不直接引用还不算数，
得让闭包分析器从 `facet/index.js` 出发自己走一遍**（含 `import()` / `require()` 字面量）。
第一次跑的结果就很能说明问题：673 个文件只引用 59 个裸包，名单里那 8 个重件一个都不在直接引用里。

实测（同一份代码，改前/改后各打一次镜像）：

| 项 | 值 |
| --- | --- |
| 未裁剪镜像 | 压缩 454MB / 展开 1.46GB，其中 `/app/node_modules` 1.1GB |
| 实际删掉的 | pdfjs-dist 69MB、pdf-parse 55MB、tesseract.js-core 43MB、exceljs 22MB、officeparser 12MB（约 201MB） |
| 如实跳过的 | `@deepseek-ai/libreoffice-kit-wasm` 146MB、`sherpa-onnx-linux-x64` 32MB、`@img/sharp-linux-x64` 28MB——仍在闭包/传递闭包里 |
| 结果 | **压缩 454MB → 387MB**（369MiB） |

另外在 runtime 阶段摘掉了 npm/corepack（约 15MB）与 pip/wheel/`__pycache__`；
**setuptools 故意保留**，因为仍有库在 `import pkg_resources`，删了会在运行期炸而不是构建期炸。

还没到 250MB 目标，剩下的大头是 dsh 家族与 LibreOffice WASM。可组合的现成机制是别人已合的
`dsh-matrix/prune-control-plane.mjs`（按 package-lock 算"只经由 `@deepseek-ai/dsh` 可达"的包，约 318MB）
——这条留给下一轮，不在本轮假称已完成。（2027-01-02 第二轮已做完并上线，实测 239MB，见 §13.22。）

## 13.18 云端执行体：把"库"和"算"都留在云端，本机只拿结果

`scripts/ability-worker.mjs` 是**产品侧**的 worker（协议与 `ability-worker-channel/1` 相同），工具面刻意小：

| 工具 | 语义 |
| --- | --- |
| `echo` / `describe` | 通道自检、自报 worker 身份与能力清单 |
| `count` | 0..5,000,000 的空循环——"重活用云端的算力"可测量的最小例子 |
| `dataset.list` / `dataset.query` | 只读数据面（见下） |
| `fail` / `sleep` | 错误路径与超时的真样本，用来验回退语义 |

数据面有两条硬规则：

1. **不接受调用方传 SQL。** 只查服务端声明的视图（`datasets.json` 里 name → sql），调用方给的是
   `dataset` + `view` + `limit`，不给语句。这样"你有一台机器能跑 SQL"不会变成"你能读别人的库"。
2. **只回结果，不回库。** 默认 limit 100、硬顶 2000，被截断就显式 `truncated:true`；
   错误码分得开：`dataset_not_found` / `dataset_view_not_found` / `dataset_unavailable` /
   `ability_tool_not_found` / `ability_tool_invalid_args` / `ability_tool_error`。
   `node:sqlite` 只读打开，都不用装客户端。

`scripts/ability-data-face-demo.mjs` 把这条链路当黑盒量了一遍（现场合成 30 万行 sqlite → 真 express →
生产同一份路由 → 真 worker）。**在瘦身后的真镜像 `facet-6d20b62` 内实跑 12/12：**

| 量的是什么 | 实测 |
| --- | --- |
| 库里 30 万行，本机拿到多少 | 8.6MB 的库，回包 **0.9KB（0.011%）**；按区域聚合 5 组、459ms，算在云端 |
| 不调用时云端有几个 worker | **0 个**（调用前 0、释放后 0） |
| 同会话是否复用 | 复用同一 pid（14）；执行期间确实只有 **1 个** worker |
| 再调用是否真按需起 | 新 pid（21），不是"标闲置骗自己" |
| 行数上限 | 要 2 行给 2 行且 `truncated:true`；要 99 万行时 `limit` 被钉在 2000 |
| 未知数据集 | `500 dataset_not_found`，不是笼统失败 |

这轮演示逼出两个真缺陷，都值得记下来，因为它们是"演示比单测狠"的地方：

- `createWorkerWakeRunner` **没有 env 叠加口**：worker 需要的额外变量（数据集清单路径）根本传不进去，
  于是自定义数据集被静默忽略、回退到内置数据集——单测全绿，演示红了。现在 env 只做叠加，
  父进程环境不会被覆盖（否则 PATH/HOME 一丢，node 起不来）。
- 演示用 `ps -ax` 数进程，**瘦身后的镜像里没有 procps**，于是"不常驻"这条被一个恒为 0 的假绿"证明"了。
  改成扫 `/proc/*/cmdline`：容器里一直可用，也不依赖任何包。
- 内置数据集 `facet-registry` 的视图是照"能力目录"的**想象**写的（`abilities` / `ability_versions`），
  上线后在真 `packs.db` 里直接 `no such table: abilities`——单测用的是同构的假库，所以全绿。
  现在视图对着真表写（`packs` / `pack_versions`，另加 `latest` 聚合视图），并把 fixture 的 DDL
  改成照线上库抄的结构；四条 SQL 已在生产 pod 内对 61MB 的真库实跑通过
  （253 个包、1648 个版本，按 `pack_id` 过滤与 `MAX(version)` 聚合都对）。教训一句话：
  **fixture 必须和真库同构，否则"结构错误"会在上线那一刻才出现。**

## 13.19 会话空闲回收：把「不常驻」的默认值做成机制，而不是运维记得打开的开关

「调用才起、跑完就收」这件事，能力侧由唤醒执行器保证（§13.14）。但 ACP **会话**侧原本只有
`autoParkAfterTurn`（一轮结束就 park）这一条，另外两种常驻没人管：

1. **warm 过又走掉的会话。** 用户为了 `/` 命令或首字延迟打了 `/warm`，然后关掉页面——进程一直活着。
   它不属于"一轮结束"，after-turn 逻辑永远等不到。
2. **并发驻留。** 十个会话同时驻留就是十个进程、十份内存，没有人管上限。

`lib/acp-idle-reclaim.js`（`acp-idle-reclaim/1`）把判据做成**纯函数**，`facet/acp-chat.js` 只负责
"读事实 → 算 → 收 → 记账"：

```
planIdleReclaim({ sessions, idleParkMs, residentCap })
  ① 空闲：非 busy、非 starting、真驻留，且 idleMs ≥ idleParkMs → park(idle)
  ② 容量：驻留数 > residentCap → 按 idleMs 从大到小收，收到不超为止 → park(resident_cap)
  两条都动不了 busy/starting 的会话（宁可超上限，也不杀正在跑的一轮）
```

默认值是**开**的：空闲 10 分钟（`FACET_ACP_IDLE_PARK_MS`）、同时驻留 8 个（`FACET_ACP_RESIDENT_CAP`），
写 `0` 才是显式关闭。这样做的理由很直接——「云上更省」如果是靠运维记得去打开一个开关，它就不是机制，
只是一个选项；默认常驻才是客户本地那套账。

可观测面（`GET /api/acp-chat/stats` 新增五个字段，不看这些"按需"就只是口号）：

| 字段 | 含义 |
| --- | --- |
| `idleParkMs` / `residentCap` | 当前生效的两条判据（0 = 关） |
| `reapedTotal` | 累计回收的会话数 |
| `lastReapAt` | 上次真的收到东西的时刻 |
| `lastParked` | 最近一批被收的会话（id / reason / idleMs / released） |

「空闲」的计时是**最后一次有任何活动**，不是最后一条消息：`warm` 也算活动（有人在意这个会话就是证据），
`park` 之后重新起算。回收本身走的是 `session.park()`——它只杀进程、留 transcript 与 checkpoint，
下一轮通过 `session/load`（或 `session/resume`）重挂，所以"收回"不等于"用户丢上下文"。

判据的单测（`test/acp-idle-reclaim.test.mjs`，8 条）刻意钉的是边界：**差 1ms 不收**、busy/starting 永不收、
上限只在非 busy 集合里收、同一会话不被两条判据重复计入、两条都关时明说哪条被关。

## 13.20 线上验收：数据面在真库上跑通，滚版窗口第二次也是 0

第一次前滚（§13.16）验的是"机制能跑"；这一轮验的是"线上真的能干活"，结果抓出三个只有真环境才会暴露的缺陷
（细节见 §13.17/§13.18 的缺陷清单）：runner 不透传 env、镜像里没有 `ps`、内置视图与真 `packs.db` 结构不符。

修完之后的口径，全部是可复算的事实：

| 验的是什么 | 怎么验 | 结果 |
| --- | --- | --- |
| 数据面在**真**库上能查 | `kubectl exec` 进 prod pod 跑 `ability-worker.mjs`，发 `dataset.query` | `packs` 视图 3 行 / 4ms、`latest` 视图 3 行（真实 253 包 / 1648 版本），`truncated:true` |
| 路由在、要登录 | 未登录 `POST /wake`、`POST /invoke` | 都是 **401**（RBAC 身份必需），不是 404/503 |
| 空闲回收真的在片里 | 片内 `lib/acp-idle-reclaim.js` 存在 + env `FACET_ACP_IDLE_PARK_MS=600000` / `FACET_ACP_RESIDENT_CAP=8` | 都在 |
| 滚版窗口 | `facet-roll` 的 `watch.downtimeSeconds` | **0**（27 秒采样窗，0 坏样本）；rollout 26s |
| 关机点复位 | cronjob `suspend`、Argo `syncPolicy.automated` | `false` / `{"selfHeal":true}`（Synced 到我那次清单提交） |

一个和"托管经济性"直接相关的观察：**合并片（含新 runtime 层）预热约 13 分钟**（11:00 起、11:13 仍在拉同一层、
11:15 前完成），而只换 env 的 Argo 自愈仍会掉 15–25 秒。所以"云端比本机省"的账里必须有两项分开算：
**稳态成本**（不调用就不驻留，§13.18/§13.19）与**变更成本**（预热时长 × 拉取速率）。前者靠机制，后者靠瘦身与预热。

## 13.21 P5 第一刀：云端只读数据面（ability_ro）——把「本地不存那个库」变成能查、且写不进去

前面几段证明了"执行体不常驻就能干活"，但真正让客户觉得**本地给不了**的，是数据：永忆的
`memory.pages` 在集群里 589MB、`page_vectors` 631MB，本机再存一份既浪费又难保持一致。这一刀要回答的是：
**云端怎么给一个"能查但拿不走、也改不了"的库面，同时让本机 agent 看到的目录和云端一致。**

### 三层各自的职责（别再混在一段代码里）

| 层 | 文件 | 职责 | 不做什么 |
| --- | --- | --- | --- |
| 目录裁决（纯函数） | `lib/ability-dataset-catalog.js` | `hostProfile` 判定、`blocked` 原因、只读 SQL 校验、参数绑定 | 不连库、不读环境以外的状态 |
| 执行体 | `scripts/ability-worker.mjs` | sqlite / postgres 两个分支、只读会话、语句超时、错误码 | 不接受调用方传 SQL |
| 供给（库侧收口） | `scripts/ability-ro-provision.mjs` | 建 `ability_ro` 角色 + 物化视图 + 索引 + 权限收口 | 不给源表任何权限 |

### 本机实测（真库，不是合成数据）

`fd_memory` 本机 `memory.pages` 117MB / 9357 行（5852 个不同 path——同页有多个修订版本）。

| 验的是什么 | 怎么验 | 结果 |
| --- | --- | --- |
| 对外只给物化面 | `ability_ro` 查 `ability_ro.page_index`（排序+limit） | **0.79s**（含 psql 启动；查询本身毫秒级，走了 `updated_at` 索引） |
| 直查原表有多贵 | 对 `memory.pages` 做 `GROUP BY project, type` + `sum(octet_length(body))` | **8.7s**（远超 4s 的 `statement_timeout`，所以这条路不能对外） |
| 执行体端到端 | `FACET_HOST_PROFILE=cloud ABILITY_PG_RO_URI=... node scripts/ability-worker.mjs` 发 `dataset.query` | `page_counts` 3 行 **129ms**、`meta` 1 行 **121ms** |
| 库级只读比应用自觉更硬 | 用 `ability_ro` 直连 `select count(*) from memory.pages` / `insert into ability_ro.meta` | 都是 `permission denied`（schema `memory` / table `meta`） |
| 本机看见同一套目录 | `FACET_HOST_PROFILE=local` 跑 `dataset.list` | `fd-memory` 条目照样出现，但 `status=blocked`、`reason=dataset_requires_cloud`；`dataset.query` 给同名错误码 |

> 一条踩出来的真结构：`path` **不唯一**（9357 行只有 5852 个 path）。第一版按 `path` 建唯一索引直接
> `could not create unique index`——唯一键必须是 `(path, revision)`，`revision` 取真库的 `rowid`。
> 这和 §13.18 的教训是同一类：**结构要从真库抄，不能从想象抄。**

### 为什么要物化，以及"陈旧"这件事怎么交代

真库查询按 `statement_timeout=4s` 必挂（上面 8.7s），所以对外只给**物化视图**（只有元数据，不含 body 大字段）：
`page_index`（带 `updated_at` / `(project, updated_at)` 索引）、`page_counts`、`db_stats`、`meta`。
代价是"最多陈旧一个刷新周期"，所以 `meta` 视图直接给出 `refreshed_at / source_pages / source_bytes / source_updated_at`——
调用方自己就能核对这份快照是哪天的，而不是我们嘴上说"是最新的"。刷新走
`ability-ro-provision.mjs --refresh-only`（并发刷新，首次未填充时自动退回非并发）。

### 错误码（agent 不用猜）

| 码 | 什么时候 | 调用方该怎么做 |
| --- | --- | --- |
| `dataset_requires_cloud` | 本机画像命中 `hostProfile=cloud` 的数据集 | 转去调云端能力（不是"没有这个能力"） |
| `dataset_declaration_invalid` | 声明里的 SQL 不是单条 SELECT/WITH | 找供给方改声明，别重试 |
| `dataset_unauthorized` | 库返回 `42501` | 供给侧的 GRANT 没配好 |
| `dataset_query_timeout` | 库返回 `57014` | 缩窄范围或让供给方加索引/物化 |
| `dataset_unavailable` | 缺 DSN、文件不在、连接失败 | 配置问题，重试没用 |

### 还要接着做的（这一段没做完的部分）

- 集群侧按同一脚本供给（角色 + 物化视图 + `facet-ability-ro` secret + 清单里的 `ABILITY_PG_RO_URI`），
  再滚一版镜像把执行体的 postgres 分支带上线，然后在 pod 内复跑这张表。
- 刷新做成 CronJob（现在靠手动 `--refresh-only`），并把 `meta.refreshed_at` 纳入用量面（P6）的"数据新鲜度"一栏。

## 13.22 facet 镜像第二刀：把只经由 @deepseek-ai/dsh 才可达的 426 个包出树（387 → 239MB）

第一刀（§13.17）只按名单删了 5 个重件（201MB），并如实报告 3 个仍压在传递闭包里的包。第二轮把
`dsh-matrix/prune-control-plane.mjs`（platform 控制面用的同一道闭包裁剪）接进 `Dockerfile.facet` builder，
位置在 `facet-image-prune.mjs --apply` 之后：dsh-sdk-client 的 package.json 声明了 `@deepseek-ai/dsh`，
npm ci 因此把 426 个「只经由 `@deepseek-ai/dsh` 才可达」的包（dsh 本体 + 91 个插件 + 它们拉进来的
openai / @anthropic-ai/sdk / @google/genai / @opentelemetry / sherpa-onnx / libreoffice-kit-wasm…）烘进 facet 树，
而 facet 只 import dsh-sdk-client 的 `HarnessClient`。算法不是按名字一刀切：按 package-lock 算闭包差集，
KEEP 名单保留 `yaml`、`@deepseek-ai/dsh-mcp-client`；单测锁住「facet 闭包 15 个真实裸包 ∉ 删除集」。

| 项 | 值 |
| --- | --- |
| CI（公开快照 296854f → run 53250090234） | `[prune-control-plane] removed 426 package dir(s) (candidates 503)`；`facet image size: 239MB (228MiB)` |
| 对比 | 未裁剪 454MB → 第一刀 387MB → 第二刀 **239MB**（ccr 层和 239.8MB，-38%） |
| 线上 pod（facet-p5data，imageID `sha256:6c5ed93e…` = CI 铸出的 `facet-296854f` digest） | `/app` 1020MB→421MB；`/app/node_modules` 916→317MB；libreoffice-kit-wasm / sherpa-onnx / openai / @anthropic-ai/sdk / @google/genai 均不在片里 |
| 闸 | `facet-image.yml` `SIZE_BUDGET_MB` 1000→300；`ci.yml` 也跑 `test/facet-image-prune.test.mjs`；独立 facet 仓镜像（`tools/split-facet-repo.mjs`）补上 `dsh-matrix/prune-control-plane.mjs`，否则独立仓构建在 prune 步缺文件 |

滚版这条线还学到两件事（都在 2027-01-02 的实测里撞到）：

1. **只 `kubectl set image` 而不动 git，等于没滚。** `facet-roll` 预热完把 deployment 切到 `facet-296854f`，
   ~1.5 分钟后 Argo selfHeal 按 <deploy-repo> 里仍钉着的 `facet-b9cb357` 拉了回来；更糟的是旧片刚被节点 GC
   清过、重拉又慢，市场面因此掉线十几分钟。facet 滚版的正路是：先预热（或 `--preflight-only`），**同时让
   git 清单指向目标 tag**（最终由 P5 线的 <deploy-repo> `7efa1a5e` 收敛到同内容摘要的 `facet-p5data`）。
2. **新片首次启动比老片慢得多时，30s×3 的 liveness 窗会先杀掉它。** 这次新片 pod 连续 exit 137（SIGKILL）几次，
   日志停在初始化中段；等镜像拉取/文件缓存热起来后同一 pod spec 28 秒就 Ready 了。下次滚版要给新片留
   startupProbe 或临时放宽 liveness，而不是让探针和首次冷启动赛跑。
## 13.23 云端只读数据面真上线（P5 第二刀：网络形态 / 启动抗锁 / 快照自动化）

> 与 §13.22 是两条并行的第二刀：§13.22 把镜像瘦到 239MB（滚版编排的两条教训），本节把云端只读数据面在真集群上跑通。
> §13.22 提到的「下次滚版要给新片留 startupProbe」已在本次落地（见下）。

§13.21 末尾留的两条待办（集群侧供给、刷新自动化）在本段闭合，并在真集群上换到了可跑的状态。
这一节只记**线上事实**，不重复 §13.21 的目录与错误码设计。

### 上线结果（2027-01-02，fd-prod / <node-name>）

| 项 | 结果 |
| --- | --- |
| 镜像 | `facet-p5data`（digest `sha256:6c5ed93e…`，由 `main` 复制出的不变量 tag；回滚目标 `facet-b9cb357`） |
| 清单 | `FACET_HOST_PROFILE=cloud` + `ABILITY_PG_RO_URI`(secret `facet-ability-ro`, optional) + `startupProbe` |
| pod 内目录 | `dataset.list` 里 `fd-memory` 为 `available`（云端画像），`facet-registry` 仍 `any` |
| pod 内查询 | `page_counts` 3 行 **416ms**、`page_index` 2 行 **225ms**、`meta` 1 行 **410ms**（均含 node 冷启动） |
| 新鲜度自证 | `meta.refreshed_at=2027-01-02T04:19:38Z`、`source_pages=91497`、`source_bytes=130944181` |
| 越权 | 任意 `sql` 而不给视图 → `dataset_view_not_found`（外部只能选声明好的视图，连"读只读 SQL"的口子都不开） |
| 健康面 | `/api/health` 200、`/api/abilities/cloud-access/catalog` 未登录 401，Argo `Synced/Healthy` |

### 事实一：hostNetwork 的 facet 解析不了集群 DNS

第一版 secret 里写的是 `postgres.postgres.svc.cluster.local`，pod 内直接
`getaddrinfo ENOTFOUND` → `dataset_unavailable`。根因不是 DSN 拼错，而是 facet 是
`hostNetwork: true`，用的是宿主机 DNS，`*.svc.cluster.local` 根本不存在。

**结论**：云端能力侧凡是给 facet 的连接串，一律用 ClusterIP（现为 `10.43.52.25:5432`），
不要用 svc 域名；普通 pod（非 hostNetwork）才可以用 DNS。这条对后面所有"云端 ability 访问内部服务"
的清单都成立，不是这一个 DSN 的特例。

### 事实二：一个卡住的 pg_dump 能把启动拖成重启死循环

现象：新 pod `0/1 Running`，日志只有一行 `[tide-read] backend=pg`，`/api/health` 一直 connection
refused，liveness 判死后重启，重启又来一轮。

真因（`pg_stat_activity` + `pg_blocking_pids` 查出来）：库里有个 `application_name=pg_dump`
的会话停在 **idle in transaction**（`COPY packs.pack_versions TO stdout`，客户端不再读），
持有表的 `AccessShareLock`。启动期基线迁移的 `ALTER TABLE …` 需要 `AccessExclusiveLock`，
于是无条件排队；进程既不 listen 也不退出。

更糟的是**级联**：每重启一次就多一个迁移 waiter，队列越排越长（实测 120846 → 121883 →
124863 → 126241 → 126424 → 127093 → 128087 一串 `pg_blocking_pids` 链）。而且这些排队者
反过来把那个 pg_dump 也卡住（它要 `LOCK TABLE`）——互相等，谁都动不了。

三条处置，全部落进代码/清单而不是"下次注意"：

1. **等锁上限**：迁移会话 `SET lock_timeout = PLATFORM_PG_LOCK_TIMEOUT_MS`（缺省 15000），
   等不到锁就以 `PLATFORM_PG_LOCK_TIMEOUT`（PG 码 `55P03`）明确失败并给出"有长事务持锁，
   最常见是卡住的 pg_dump"的指引。**关键收益是本进程不再留在锁队列里**，级联被切断。
2. **startupProbe**：`periodSeconds=30 / failureThreshold=10`（最多 5min），把"慢启动"和"真死"
   分开——之前 liveness 在 30s 就开始判死，重启只会放大问题。
3. **库级护栏**：`ALTER DATABASE facet SET idle_in_transaction_session_timeout='120s'`，
   下一个同类僵尸会话会被库自己收掉（已落集群，不在仓库里）。

现场处置是 `pg_terminate_backend` 掉两个卡住的 pg_dump（客户端已不读，等待无意义），
锁链解开后 pod 立即 1/1。**这类"别人卡住拖死启动"的问题，判据要用 `pg_blocking_pids`，
不要看 `state='active'` 就以为是自己的查询慢。**

### 事实三：快照必须自己会刷新

物化视图是"某一天的快照"，之前靠手工 `--refresh-only`。现在 `CronJob ability-ro-refresh`
（`7 * * * *`）用 `REFRESH MATERIALIZED VIEW CONCURRENTLY` 刷三张视图并回写 `meta`：

- 用 `CONCURRENTLY`：刷新期间读面照常返回（唯一索引在供给时已建好，这是前提）。
- 会话护栏 `PGOPTIONS="-c lock_timeout=10s -c statement_timeout=300s"`：刷新自己也别去排队。
- 凭据复用 `fd-memory-env` 的 `FD_MEMORY_PG_URL`（fd 是这三张视图的 owner），不新增凭据面。
- 刷新失败即非零退出（不是"下一次更努力"），否则数据悄悄变旧没人知道。

第一版上线时踩到一个类型坑，值得单独记：`page_index.updated_at` 在物化视图里是 **text**（源列就是 text），
直接 `max(updated_at)` 塞进 `timestamptz` 的 `source_updated_at` 报
`column "source_updated_at" is of type timestamp with time zone but expression is of type text`。
修法是显式 `::timestamptz`。**教训**：物化视图继承了源列类型，别把"看起来是时间"的列当时间列用；
刷新任务的第一次落地必须真跑一遍（手动 `create job --from=cronjob/...`），不能只看 YAML 通顺。

### 登录门的两条真实回答（未登录访问线上）

```bash
curl -s https://facet.finddatatech.cloud/api/abilities/cloud-access/catalog
# → 401 {"ok":false,"error":"login_required","code":"ability_login_required",
#        "message":"云端能力需要已登录的设备身份","loginUrl":"/auth/login"}
curl -s -X POST -d '{}' https://facet.finddatatech.cloud/api/abilities/cloud-access/decide
# → {"error":"invalid identity credential","code":"RBAC_IDENTITY_INVALID",
#    "reasonCode":"RBAC_IDENTITY_REQUIRED","reason":"缺少 RBAC 身份凭证（x-rbac-identity 或 Authorization: Bearer rbac1.…）"}
```

两个入口都 **fail-closed**，但话术不一致：目录面直接说"需要登录"，裁决面先报 RBAC 缺凭证。
对客户体验来说应该统一成"先说要登录、再说缺哪种凭证"——已列进下面的待办。

### 这一刀没解决的

- 镜像体积：本轮曾把 kubelet 的 `Image size: 387191427 bytes` 当成新片体积，其实是**回滚目标** `facet-b9cb357`
  的拉取体积；新片 `facet-p5data` 与 §13.22 的 `facet-296854f` 同 digest（`sha256:6c5ed93e…`），实测 **239MB**，
  P2 的 250MB 目标已达成。——留在这里是因为"事件里的数字属于哪个镜像"这条最容易读错。
- `facet-roll` 目前只接受**tag**（`image=registry:tag`），不接受 digest；本轮靠"从 main 复制出
  `facet-p5data` 不变量 tag"绕过。ccr 侧不变量 tag 的正式命名规则仍未定。
- 客户自助用量面（P6）未开工；`meta.refreshed_at` 已按 §13.21 的约定准备好进"数据新鲜度"一栏。
- 启动抗锁的代码（`lock_timeout` / 55P03 单列）已进 gitee main，但要随**下一次** snapshot → `facet-image` 构建才进片；
  当前线上跑的是 `facet-p5data`（同 digest 的 `facet-296854f`），只有 startupProbe 已生效。下次滚版时一并带上。
- 登录门两种答复口径不一（见上），统一说法的改动放在 P6 的凭证体验里一起做。
- 集群里那两个卡住的 `pg_dump` 是**谁发起的**没定位到（客户端在读端停了才卡住，来源不在集群的 CronJob 列表里）。
  已加库级 `idle_in_transaction_session_timeout` 兜底，但"谁在反复 dump facet 库"仍是个待查项。

## 13.24 登录门口径统一：两条门只说一句话，并把 lock_timeout 一起滚上线

### 为什么改这一刀

§13.23 结尾记了一条"两个入口都 fail-closed，但话术不一致"。这不是文案问题：
`GET /cloud-access/catalog` 答 `ability_login_required` + `loginUrl`，而 `POST /cloud-access/decide`
先被 `rbacMiddleware` 判成 `RBAC_IDENTITY_INVALID`（reasonCode `RBAC_IDENTITY_REQUIRED`）。
客户按目录面知道"去登录"，按裁决面看到的是"你的凭证非法"——**同一件事，两句话**，
而且后者会让人去查自己根本没写错的凭证。

根因在中间件的判断顺序：严格身份模式下，一个**完全没带任何身份坐标**的 POST 也会置
`req.rbacIdentityError`，于是中间件先开口。而云端能力接入面每个入口本来都过自己的 `gate()`，
那一层答的正是"请先登录"。

### 改法（唯一一处放宽，且只放宽"话术"）

`facet/rbac-routes.js` 的 `rbacMiddleware` 新增 `anonymousFallThroughPaths`：

```js
if (req.rbacIdentityError) {
  const bareAnonymous = req.rbacIdentityError.code === "RBAC_IDENTITY_REQUIRED";  // 压根没带凭证
  if (bareAnonymous && anonymousFallThroughPaths.some((p) => path.startsWith(p))) {
    return next();          // 交给路由自己的登录门（ability_login_required + loginUrl）
  }
  ...401 RBAC_IDENTITY_INVALID   // 带坏凭证/过期/受众不对：仍旧 fail-closed
}
```

`facet/index.js` 接线时只给了云端能力面这一个前缀：`["/api/abilities/cloud-access/"]`。
三条边界是刻意的：

1. **只认 `RBAC_IDENTITY_REQUIRED`**。`BAD_SIGNATURE` / `EXPIRED` / `AUDIENCE` 仍旧在中间件里 401，
   不放行到路由（否则"带坏凭证"会被下游当成匿名）。
2. **只认前缀**。其它 `/api/*` 写路由的匿名 POST 行为一字未变（`test/rbac-anonymous-fallthrough.test.mjs`
   有一条专门钉这个）。
3. **缺省为空**。没配置前缀的部署行为退回原样，fail-closed 契约不因为这次改动松动。

### 证据

单测（`test/rbac-anonymous-fallthrough.test.mjs`，4 条）钉中间件契约；**HTTP 级**
（`test/rbac-cloud-access-login-door.test.mjs`，3 条）起真 express + 真 `registerAbilityCloudAccessRoutes`
发真 HTTP 请求——纯函数测试只能证明"中间件放行"，证明不了"放行之后路由答的是 login_required"，
§13.23 栽的正是这一步。全量 14 文件 **103/103**。

线上实测（`fd-prod`，镜像 `facet-059f2a3`，滚版 0 秒停机、窗口 32s、坏样本 0）：

```text
GET  /api/abilities/cloud-access/catalog  → 401 {"ok":false,"error":"login_required",
     "code":"ability_login_required","loginUrl":"/auth/login"}
POST /api/abilities/cloud-access/decide   → 401 同一句（不再 RBAC_IDENTITY_INVALID）
POST /decide + Authorization: Bearer rbac1.<坏签名>
                                          → 401 RBAC_IDENTITY_INVALID reasonCode=BAD_SIGNATURE
POST /decide + x-rbac-identity: rbac1.<坏签名>
                                          → 401 RBAC_IDENTITY_INVALID reasonCode=BAD_SIGNATURE
GET  /api/health                          → 200
```

滚版顺带把 §13.23 的 `lock_timeout`（`PLATFORM_PG_LOCK_TIMEOUT_MS`，缺省 15s，55P03 单列
`PLATFORM_PG_LOCK_TIMEOUT`）一起带上线：新片 `facet-059f2a3`（digest `4f6b4ecf…`，239MB，
CI run 53265021096，`facet image size: 239MB`），回滚目标 `facet-p5data`。pod 内复验数据面仍通：
`meta` 返回 `refreshed_at=2027-01-02T07:07:09Z / source_pages=91626 / 131223353 bytes`，222ms。

### 顺带补的运维护栏

- 库级：`ALTER DATABASE facet SET log_lock_waits = on`（此前只有 `idle_in_transaction_session_timeout=120s`）。
  下次再有人长事务持锁，PostgreSQL 日志里会直接写"等锁多久、等谁"，不用再从 `pg_blocking_pids` 反推级联链。
  `pg_db_role_setting` 现为 `{idle_in_transaction_session_timeout=120s,log_lock_waits=on}`。

### 这一刀暴露的运维阻塞（留给下一轮）

`facet-runtime sync` 在**本机**被磁盘水位挡住：`disk free 1.5–3.2 GiB < 4.0 GiB watermark; skipping build`，
`state.lastSkip.reason="disk_low"`。它只影响本机 facet release 构建，不影响 CI 镜像；而 gitee→GitHub 的
快照发布走的是另一条泵（`scripts/paas_ci_mirror_sync.sh`，日志 `/tmp/paas-ci-mirror.log`），本轮靠它把
`facet/rbac-routes.js` 送进了 GitHub main。两条链容易混为一谈，记在这里：**镜像能不能出来看快照泵，本机看板刷不刷新看 sync 的磁盘水位**。
本机数据卷 191Gi/228Gi，要清出 4GiB 需要动 `~/finddata` 下的大工作树（`paas` 7.8G、`tide-video-preproduction` 7.8G、
`paas-snap-wt` 4.2G）——这是删数据决定，不自行处理。

## 13.25 P6：客户自助面 + 上架可见性，与三项口径落定

§13.24 把"客户没登录时听到哪句话"统一了。但客户登录之后要问的第二件事是**「我这套云端能力现在什么状态」**——
以前只有两种答案：去问我方运维，或者从各种 200/401 里反推。第 13.25 这一刀补三处。

### 13.25.1 `GET /api/abilities/cloud-access/self`（客户自助面）

一次返回：配对过的设备、有效授权（含工具面/有效期）、每条授权的已用与剩余、平台对"未设配额"的明说。
语义边界写在 `lib/ability-cloud-self.js`（纯函数，schema `ability-cloud-self/1`）里，不靠调用方猜：

| 情况 | 返回 | 为什么这样定 |
| --- | --- | --- |
| `quota` 为 `null` | `remaining: null` + notes「未设配额不是无限」 | 把 `null` 读成 `Infinity` 会让客户以为随便跑；读成 `0` 会让客户以为被停 |
| 设备已撤销 | 仍在 `devices[]`，`revoked: true`；`activeDevices` 只数未撤销 | 客户排查"为什么调不通"时最需要看到那台被撤销的机器，而不是它凭空消失 |
| 授权临近过期 | `expiresInSeconds` | 让"快到期了"在失效前可见，而不是失效后才 401 |
| `subject` | 只取**已认证身份**，请求里的 `subject` 参数无效 | 自助面是"我的"，不是"任意人的" |

路由层：`gate({action:"read", resource:"ability-cloud-access:self"})`、`cache-control: no-store`（自己的用量不能吃缓存）、
未登录时与其它入口同一句话（§13.24 的 `ability_login_required + loginUrl`）。usage 按需查、用请求内 Map 去重，
避免同一份授权在一次响应里查两遍。

### 13.25.2 上架 → 目录：把口径抽成纯函数

"我明明上架了，云端目录里怎么没有？"——这句话的根因是取数口径原来内联在 `facet/index.js` 的接线里，
只能起整个服务才测得到。现在它是 `lib/ability-cloud-catalog.js` 的 `hostedVersionsFrom(store)`：

- **只用稳定版**（`stableVersion ?? latestVersion`）：云端承担的是承诺版，不是最新实验版；`pre` 通道的新版本不改变目录指向。
- **必须声明驻留档**：没声明的不上目录，且 `skipped` 里给 `code=ability_residency_undeclared` + 可读 reason（不是静默消失）。
- **服务面必须自洽**：声明不合格（缺 schema/resourceProfile/endpoint/驻留/数据边界/降级）直接不上目录，`code=ability_service_invalid`。
- 已弃用的能力不列；注册表里取不到版本行的丢掉（没有 manifest 就谈不上承担）。

于是 `test/ability-cloud-catalog-publish.test.mjs` 第一次能做到：**真注册表 + 真 publish** 之后，断言这份能力进没进目录、
没进的原因是什么。重件（声明 `service.resourceProfile=device`）会被标 `heavy=true`，客户在目录里就能看出
"这条本机装不下、但云端能调"。

### 13.25.3 三项口径落定（此前一直悬着）

1. **客户首登必须走 app 配对**拿设备身份；平台侧 `sign` 只用于内部与测试，不作为客户的登录路径。
   代码上 `subject` 只来自 `resolveUser`，这条口径现在与实现一致，写在这里免得以后又被当成"可以放宽"。
2. **ccr 不可变 tag 以 CI 自动铸的 `facet-<sha7>` 为准**；手工 tag（如 `facet-p5data`）只作应急与回滚锚点，
   用前必须 `skopeo inspect` 验 digest 与来源一致。
3. **本机 `facet-runtime` 不再按 4GiB 水位卡住自己**：构建走 GitHub（快照泵 → CI），本机只负责把 release 物化到本地。
   `~/.facet/runtime/config.json` 的 `minFreeBytes` 由缺省 4GiB 降为 1GiB（`1073741824`，`keepReleases=2` 不变）。
   降完实测暴露的真实阻塞不是磁盘，而是 `sprint busy (18 packets running)` → 切 release 会掐断 ACP 会话，需等排空。

### 13.25.4 证据与未做

- 测试：`test/ability-cloud-self.test.mjs` 6/6、`test/ability-cloud-self-route.test.mjs` 2/2、
  `test/ability-cloud-catalog-publish.test.mjs` 4/4；含上文全部回归共 **117/117 全绿**。
- 蓝图 v44 / 41 stories：`us-ability-cloud-self-service`（A30）、`us-ability-cloud-onboarding-visible`（A31），
  各有 binding 写明两层证据。
- 未做（按用户口径后置）：价目与扣费闭环。自助面只给**已用量与剩余**（数据采集），不出现金额；
  `metering/report` 仍是纯采集。下一步若要收费，接在 `usage` 与 `meteringSamples` 之上即可，不需要改动这套投影的形状。

## 13.26 动作表：把「有身份就放行」推进到「认动作」

§13.25 修好了"客户登录后能看见自己有什么"，但云端接入面的**授权粒度**还停在身份层：
`gate(action, resource)` 的动作是各路由手写的字面量，而且**同一件事有两种叫法**——
`/decide` 写 `ability.cloud_access.decide`，`/metering` 写 `read`，`/self` 写 `read` +
`ability-cloud-access:self`。三个后果一起发生：

1. RBAC 策略写不出"云端能力通用一条规则"，因为动作名不是一个集合；
2. 要给某个入口单独授权，得先去读路由代码猜字符串；
3. 手写字符串没有校验——写错一个字就是"另一个动作"，而 `authorizer` 缺省为 null 时
   `gate()` 只判身份，于是**错误静默放行**。

### 13.26.1 `ability-actions/1`：一张可被程序引用的表

`lib/ability-actions.js` 定义动作 → 资源族 → 是否需设备身份 → 最低主体 → 调用侧 → 摘要，
15 条，覆盖 `/cloud-access/*` 的全部入口（catalog / actions / pair / list_devices / revoke /
grant / list_grants / revoke_grant / mint / decide / wake / release_wake / invoke / self / metering）。

三条设计取舍：

| 取舍 | 做法 | 理由 |
| --- | --- | --- |
| 资源族 | 每条声明一个族（`ability:*`、`device:*`、`ability-catalog:*`…），族以 `*` 结尾做前缀匹配 | 与既有 `resource` 传参形态一致，不引入新语法 |
| 动作与资源不自洽时 | `500 action_contract_violation` + 明确 code | 这是我们自己的实现契约错误，不是客户的权限问题；用 403 会让客户去查自己的凭据 |
| 身份要求 | 表里每条 `requiresIdentity: true` 写死 | 「客户至少登录」这条口径不再只活在注释和评审意见里 |

`listAbilityActions()` 是唯一出口，并且真的开了一个只读面 `GET /api/abilities/cloud-access/actions`
（同样走登录门、`cache-control: no-cache`）——客户端和策略工具据此对齐，不用读路由代码。

### 13.26.2 `gate()` 加了一道自洽校验

`gate()` 现在先 `resolveAbilityAction(action, resource)`：动作必须在表里、传进来的资源
必须落在该动作的资源族内，然后才做身份判定与 `authorizer` 裁决。三条边界：

- 校验失败**不进入** `authorizer`（不给一个错配的动作产生裁决记录）；
- 校验通过后 `authorizer` 收到的仍是"动作 + 具体资源实例"（如 `ability:device-farm`），
  策略可以按具体能力收窄，也可以按族放行；
- `authorizer` 缺省（无 RBAC 池的部署）时，这道校验照跑——**校验不依赖 RBAC 是否配置**。

### 13.26.3 证据

`test/ability-actions.test.mjs`（4 条）刻意用"观测 authorizer"来测接线，而不是只测表：

1. 表自洽：动作唯一、命名落在 `ability.cloud_access.*`、资源族成形、每个动作都要设备身份、
   `ABILITY_ACTIONS` 常量与 `ABILITY_ACTIONS_LIST` 一一对应；
2. 解析拒绝错配：未知动作 `ability_action_unknown`、资源错配 `ability_action_resource_mismatch`，
   并且旧的裸 `read` 已不是合法动作；族匹配的正反例都钉住（`ability:*` 不串 `device:*`）；
3. 接线：`/self`、`/actions`、`/catalog` 上报给 authorizer 的动作**全在表内**且资源落在族里，
   且不允许再出现裸 `read`；`/actions` 吐出的集合与 `ABILITY_ACTIONS_LIST` 完全相同（不会各写一份漂移）；
4. 动作表本身也走登录门（未登录仍是 `ability_login_required + loginUrl`）。

全量回归 **121/121**（原 117 + 本刀 4）。线上判据：`GET /api/abilities/cloud-access/actions`
匿名应 401 `ability_login_required`；登录后应返回 `count=15` 的动作表。

## §13.27 能力档案：把"搬走的是什么"变成可复算的实录

`docs/ability-portfolio/` 收的是实录而不是设计稿，理由很直接：**"支持迁移"这句话在设计文档里太好写，跑一遍才知道到底搬走了什么。**

两篇各自对应一次真跑的演练，脚本都在仓库里，退出码 0/2 可直接复算：

| 篇目 | 脚本 | 真实结果 |
| --- | --- | --- |
| `0001-public-to-attached.md` | `scripts/ability-migration-drill.mjs` | 云端 `artifact-building@1.1.1` 五步全过：摘要 `3920c16f…` 与落盘 manifest **逐字节一致**，`mode=self` 部署行生成成功，远端 `catalog`/`decide` 未带身份时 `401 ability_login_required` |
| `0002-what-travels-when-an-ability-moves.md` | `scripts/ability-portability-drill.mjs` | A 落 bundle → 复制 B → B 重算摘要不变 → B 从零生成部署行（仍指向云端）→ 扫描 **可执行物 0 个**，manifest 顶层键只有声明与外部服务地址 |

两条口径因此有了硬根据，不再只是说法：

1. **同源同语义**＝内核对同一份 manifest 的摘要相同，不是"看着像同一份"。0001 的第 ③ 步就是这条的唯一判据，红了说明中间被改过。
2. **重件不承诺可导出**＝bundle 里没有能跑的东西。0002 的第 ⑥ 步列出 `executables=[]` 与完整的 `manifestKeys`：`contract` 是文字约定、`mcpServers` 是外部地址声明、`skills` 是给智能体看的说明。搬过去的是"这份能力是什么"，不是"这份能力怎么跑"。

演练也顺手暴露了两处真实缺口，都写进了报告而不是抹平：本机实例 `decide` 返回 **`503 token_secret_missing`**（没配 `FACET_ABILITY_TOKEN_SECRET`，属配置缺口不是裁决结果）；`base-workspace-assembly` 的 `skillRefs` 在稀疏检出下解析不到，bundle 落出 0 个 skill 文件——报告记 `refsMissing`，不静默通过。

这两条的规矩：**失败要留在报告里，不许静默跳过；单次结果不写成对外承诺。** 重件能不能导出，看 0002 的技术根据，不看某一次跑绿。

## §13.28 动作表的第二个真相来源：裁决层（2027-01-02 补）

§13.26 把动作收进 `ability-actions/1` 之后，本机实例的 `/cloud-access/self` 与 `/actions`
仍返回：

```json
{"ok":false,"error":"not_allowed","code":"ability_action_not_allowed",
 "action":"ability.cloud_access.actions","resource":"ability-actions:*",
 "reason":"unknown_action：未知 action：ability.cloud_access.actions（fail-closed）"}
```

原因不是权限没配，而是 `lib/rbac-decision.js` 里还有一份**手写** `CLOUD_ACCESS_ACTIONS`（12 条），
缺后来加的 `self` / `actions` / `metering`。裁决器先查「动作是否在已知集里」，不在就直接 fail-closed
判 `unknown_action`——于是新面在**任何配了 authorizer 的部署上永远打不开**，且错误文案让人以为是策略问题。

修法是断掉第二个真相来源：`CLOUD_ACCESS_ACTIONS` 改为从 `ABILITY_ACTIONS_LIST` 派生
（`Object.freeze(ABILITY_ACTIONS_LIST.map(e => e.action))`），`KNOWN_ACTIONS` 因此自动含全 15 条。
回归测试 `test/ability-actions.test.mjs` 加一条：派生结果必须等于表、且每条动作过 `evaluate()`
不得出现 `unknown_action`。

这条经验值得记住的形状：**「唯一出口」不能只改调用方，还要改判定方。** 路由收口只解决了"名字怎么写"，
判定层的白名单是另一个入口；只要它还手写，新动作就永远是"未知动作"。

全量回归 **122/122**（121 + 本条回归 1）。

修完的**现场证据**（同一份代码起在 `127.0.0.1:3199`，loopback 无登录 = 本机 owner 身份，走的是同一条 gate）：

| 面 | 修前 | 修后 |
| --- | --- | --- |
| `GET /cloud-access/actions` | `403 ability_action_not_allowed` + `unknown_action` | `200`，`schema ability-actions/1`，`count=15` |
| `GET /cloud-access/self` | `403` 同上 | `200`，`self.subject=owner@local`，`schema ability-cloud-self/1` |
| `GET /cloud-access/metering/report` | 未测（动作同样在旧清单外） | `200` |
| `GET /cloud-access/catalog` | `200`（动作本来就在旧 12 条里） | `200` |

线上 `GET /api/abilities/cloud-access/actions` 匿名仍 `401 ability_login_required`（门在工作），
镜像 `facet-debe51b` 已滚 prod 并通过健康 + 401 双探针。

## §13.29 用测试账号真登一次：目录从 0 条到 2 条（2027-01-02）

前面几节的能力读面一直有个隐含前提没被满足：**没有任何一次验证是用真账号登录后做的**。
本机 loopback 的 `owner@local` 与受限的 `rbac1` 服务令牌都不是「客户」，前者绕过了登录门，
后者进不了能力门（`ability_login_required`）。这一节把这条缺口补上。

### 13.29.1 登录到底认什么（踩坑记录）

| 尝试 | 结果 | 结论 |
| --- | --- | --- |
| 直接 `POST` Logto `/oidc/token`（client_credentials）查账号 | `400 invalid_request` | facet 那个 app 不是 M2M，拿不到管理 API，此路不通 |
| facet 登录页填邮箱 | `The username is invalid` | 该租户的登录标识是 **username**，不是 email；邮箱形态直接判非法 |
| `craw.finddatatech.cloud/login` 找「Sign in with FindData account」 | 找不到按钮 | 真实文案是 **Sign in with SSO**，且它是个 `<a>`（不是 button），`getByRole("button")` 永远 0 命中 |
| 直连 `auth…/sign-in?app_id=…` 填表 | 输入框 20s 等不到 | 不经 OIDC 授权端点直连 sign-in 拿不到合法的 app 会话，必须从业务站 `/auth/login` 进 |

正路：Logto 库里读出测试账号的 `username`（`logto` 库 `users.username`），从业务站 `/auth/login`
进 OIDC，用户名 + 密码两步。

### 13.29.2 登录后拿到的第一手事实

同一浏览器上下文里 `fetch` 四个读面（登录态即 cookie 会话）：

| 读面 | 状态 | 关键字段 |
| --- | --- | --- |
| `GET /api/abilities/cloud-access/actions` | 200 | `schema ability-actions/1`，`count=15` |
| `GET /api/abilities/cloud-access/self` | 200 | `subject=aloadtree@gmail.com`（真主体，不是 `owner@local`），`devices=0`、`grants=0` |
| `GET /api/abilities/cloud-access/catalog` | 200 | 修前 `count=0`、`skipped=102` |
| `GET /api/abilities/cloud-access/metering/report` | 200 | `ability-metering-report/1`，`sampleCount=0` |

`count=0` 不是 bug，是口径：目录只列**声明了驻留档**的能力，而公有态 105 条能力里一条都没声明
（`ability_residency_undeclared`，reason「manifest 未声明 hostProfile：云端不承诺承担」）。
换句话说：**云端托管的承诺当时一条都没有**，客户登录后只能看见空目录。

### 13.29.3 首批两条声明（让承诺变成可核清单）

落仓 + 发布器 + 回归：

- `config/ability-cloud-residency/facet-cloud-runner.json`：`batch` 面，工具 `echo / describe / count / fail / sleep`，
  `residency: on-demand`（`warm: cold`，`idleReleaseSec: 120`），`auth: device-identity`，`degrade: fail-closed`。
- `config/ability-cloud-residency/facet-registry-dataset.json`：`data` 面，工具 `dataset.list / dataset.query`，
  `dataBoundary.exportMode: results-only`（数据面只出结果，不承诺导出整库）。
- `scripts/ability-cloud-residency-seed.mjs`：只走 `store.publish()`（不手写 SQL），发布后立刻用
  `hostedVersionsFrom` + `buildCloudCatalog` 复算目录，**对不上就非零退出**。
- `test/ability-cloud-residency-seed.test.mjs`（3 条）：声明过 `ability/1` + `ability-service/1`；
  每个工具名必须落在云端执行体 `scripts/ability-worker.mjs` 的真实工具表（声明面与实现面各写一份清单必须对得上，
  这条挡的是"承诺了但跑不起来"）；同 digest 重复发布幂等。

两类声明共同的前提是**云端真能跑**：`fd-prod` 里 `FACET_ABILITY_WAKE=1`、
`FACET_ABILITY_WORKER=/app/scripts/ability-worker.mjs`，worker 的 `TOOLS` 恰好就是这两条声明的工具面。

真发布（在 pod 内跑 seed，走的是线上同一个 `packs` schema）：

```
kubectl -n fd-prod cp scripts/ability-cloud-residency-seed.mjs <pod>:/tmp/seed.mjs
kubectl -n fd-prod exec <pod> -- node /tmp/seed.mjs --dir /tmp/residency --store-module /app/lib/ability-store.js
```

发布结果：`facet-cloud-runner@1.0.0` digest `1454624396f92eb3…`、`facet-registry-dataset@1.0.0` digest `eb67e6533a0280dc…`。
**同一登录态**再读目录：

| 字段 | 值 |
| --- | --- |
| `count` / `heavyCount` | **2 / 2** |
| `skipped` | 102 条，仍带 `ability_residency_undeclared`（不是静默消失） |
| `facet-cloud-runner` | `heavy=true`、`serviceFace=batch`、`residency=on-demand`、`tools=[count,describe,echo,fail,sleep]`、`loginRequired=true` |
| `facet-registry-dataset` | `heavy=true`、`serviceFace=data`、`dataBoundary=results-only`、`tools=[dataset.list,dataset.query]` |

这就是「云端承担」第一次以**客户能自己核对的清单**出现：版本、摘要、工具面、要不要登录，都在目录里。

## §13.30 真调用路径在 PG 后端下必崩：漏 await 把整个 gateway 带走（2027-01-02 补）

§13.29 之后想再走一步——用登录态走完「配对 → 授权 → 换令牌 → 真调用」。
结果是 `/token` 直接 502，紧接着 `kubectl get pods` 显示 `facet` 容器 `RESTARTS 1`。日志：

```
[gateway] uncaught exception: TypeError: Cannot read properties of undefined (reading 'includes')
    at file:///app/facet/ability-cloud-access-routes.js:231
```

根因：`cloud-access` 的 store 在 prod 是 **PG 后端**（`lib/ability-cloud-access-store.js` 的 PG 实现，
每个方法返回 Promise），而 `/token` 写的是

```js
const grant = store.getGrant({ subject, abilityId });   // ← 没 await，拿到的是 Promise
const outside = requested.filter((t) => !grant.tools.includes(t));   // ← Promise.tools 是 undefined
```

`unhandledRejection` 再被 `gateway/process-guards.js` 判成"状态不可信"→ `process.exit`。
代价不对等：**一个租户换令牌，全平台掉线。**

这不是一处笔误，是一个模式：

- `/token`、`/decide`、`/wake`、`/invoke` 四处都用同步写法读 store（`getDevice` / `getGrant` / `getUsage` / `bumpUsage`）；
- `/self` 更隐蔽：`usageOf` 是**同步回调**（`buildAbilityCloudSelf` 里同步调），把 Promise 塞进去不会崩，
  只会把"用了多少"算成错的（静默错数，比崩溃更难发现）。

修法三件：

1. **17 条路由统一 await** store 读取（`pairDevice` / `revokeDevice` / `getDevice` / `getGrant` / `setGrant` /
   `revokeGrant` / `recordMeteringSample` / `getUsage` / `bumpUsage`）；
2. `/self` 改成**先取齐用量再组投影**：授权列表逐个 `await getUsage` 填进缓存，
   `usageOf` 退化为纯缓存读（同步回调里不许再碰异步 store）；
3. 新增请求域错误网 `route(method, path, handler)`：处理器抛错回 `500 code=ability_cloud_route_error`，
   **不**把进程带走。这不是放宽兜底纪律——`installProcessGuards` 的判据是"状态是否坏了"，
   而"某一条请求的路径上有 bug"不等于进程状态坏了，用整进程陪葬是错的代价。

回归 `test/ability-cloud-access-async-store.test.mjs`（2 条）：把内存 store 的**每个方法都包成 async**
以模拟 PG 形状，断言①配对→授权→换令牌全 200，工具越界仍 `403 ability_tool_not_granted`（不放宽）；
②故意让 `getGrant` 抛错，该请求回 `500 ability_cloud_route_error`，**同一实例下一次请求仍正常**。
全量回归 **126/126**（124 + 2）。

一句话记住的形状：**"同步/异步 store"必须是同一种契约，不能让某条路由自己猜。** 本地 SQLite 测不出来，
只有真后端会把这类漏 `await` 变成线上崩溃——这也是"必须在真环境跑一次真账号"的价值。
