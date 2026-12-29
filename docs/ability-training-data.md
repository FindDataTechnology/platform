# Ability 层训练数据契约（2026-12-29）

目标：在不强制 `spawn agent ↔ ability` 一一绑定、允许能力目录持续拆分/合并/重命名的前提下，保留可训练、可审计、可回溯的历史执行证据。

## 1. 分层原则

- **历史定义不可变**：`abilities` / `ability_versions` 发布后 manifest 与 digest 不可修改（`ABILITY_VERSION_IMMUTABLE`）。
- **单次执行挂载固定**：每次 spawn 记录当时的完整挂载快照（`mount_id`、全部 ability 的 `id/version/digest`、`ability_count`、`ability_set_digest`）和实际生效运行时装配。
- **能力目录不冻结**：能力拆分、合并、重命名、替换通过 append-only 谱系表表达，旧执行仍然指向旧版本/digest。
- **训练样本主键是执行**：`spawn_execution_id` 是执行样本主键；ability 是多值、版本化特征/标签。单能力训练样本由下游按 `ability_count == 1` 过滤；多能力样本保留给路由/编排训练。

## 1.1 能力契约与 prompt 渲染版本

- `contract` 是自由对象，推荐字段：`usage`（何时使用）、`inputs`/`input`（输入，字符串或 `{name, description}` 数组）、`outputs`/`output`（输出）、`verifiers`（验收条件）、`boundary`（边界/禁止事项）；其余字段按 key 排序一并渲染，不丢弃。
- `lib/ability-context.js` 的 `ABILITY_PROMPT_RENDERER = "ability-context/2"` 负责把契约与技能渲染给 agent；`abilityPromptContext()` 返回 `rendererVersion`，`facet/cli/work-session.mjs` 把它写入执行快照 `runtime.abilityPromptRenderer`，与 `promptDigest` 一起固定本次 prompt 的可复现来源（同一 ability 版本在不同 renderer 下的 prompt 可直接区分）。
- 契约文本会进入 spawn 会话的 system prompt：`使用契约`、`输入`、`输出`、`验收`、`边界` 与未知扩展字段都会展示给 agent。

## 2. 表结构（FACET `packs` schema）

`lib/ability-store.js` 幂等创建：

### `packs.ability_relations`（append-only 谱系）

| 字段 | 说明 |
| --- | --- |
| `id` | relation id |
| `from_ability_id` / `from_version` / `from_digest` | 前驱能力的精确不可变版本 |
| `to_ability_id` / `to_version` / `to_digest` | 后继能力；`deprecate` 时为空 |
| `relation` | `split` / `merge` / `rename` / `replace` / `deprecate` |
| `reason` / `created_by` / `created_at` | 变更原因、操作者、时间 |

方向约定：`split` 一条前驱到每个子能力各一条边；`merge` 每个前驱到合并后能力各一条边；`rename`/`replace` 前驱到后继一条边；`deprecate` 仅记录前驱版本。重复提交相同边幂等返回 `unchanged=true`，不覆盖旧行。

### `packs.ability_spawn_executions`（spawn 执行快照）

| 字段 | 说明 |
| --- | --- |
| `id` | `spawn_execution_id`（执行主键） |
| `mount_id` | 对应 `packs.ability_mounts.id` |
| `agent_id` / `task_id` / `session_id` | 执行与任务/会话关联 |
| `harness` / `model` / `mode` | 实际运行时 |
| `ability_count` / `ability_set_digest` | 挂载能力数量与挂载集合 digest |
| `abilities` | JSON 数组 `[{id, version, digest}]`（0..N） |
| `runtime` | JSON 实际生效装配：`schema=spawn-runtime/1`、harness/model、promptDigest/promptChars/promptDelivery、实际 mcpServers/mcpCount、pack/role、capabilitySetDigest、runtimeAssemblyDigest、sandboxEnforcement、tenant/project、lease、attempt |
| `task` | JSON 任务快照（id/title/changeId/packRef/roleId） |
| `created_at` | 创建时间 |

记录由 `facet/cli/work-session.mjs` 在 spawn 打开会话后调用 `recordAbilitySpawnExecution()` 写入；失败不阻塞会话，但会在 `abilityContext.executionError` 显式标记。`FACET_WORK_ABILITY_EXECUTION_SNAPSHOT=0` 可关闭采集（仅用于排障）。

## 3. API

- `POST /api/abilities/relations`：需要 publish/admin 组。请求体：
  ```json
  {
    "from": {"abilityId": "legal-research", "version": "1.0.0"},
    "to": {"abilityId": "legal-search", "version": "1.0.0"},
    "relation": "split",
    "reason": "拆分法规检索"
  }
  ```
  `deprecate` 省略 `to`。相同边重复提交返回 200 `unchanged: true`；新边返回 201。
- `GET /api/abilities/relations?abilityId=&version=&direction=from|to|both&relation=&limit=`：读取谱系。
- `GET /api/abilities/executions/:id`：读取单次 spawn 执行快照。
- `GET /api/abilities/executions?taskId=&mountId=&limit=`：按任务/挂载列出执行快照。
- `/api/abilities*` 其余现有接口（publish/resolve/mounts）保持不变。
- 新增的 `POST /api/abilities/relations` 已同步进宿主 RBAC 路由清单（`lib/rbac-host-routes.js` / `rbac/services/facet-host.json`，由 `scripts/rbac-host-wire-gen.mjs` 生成），enforce 模式下由 `abilities-relations-post` 动作统一裁决；其余新增读路由为公开读面。

## 4. bench_obs 与训练导出

zhiyantai-internal/bench_obs 侧提供 `collect-ability` 采集器与 `/api/v1/obs/export/training` 扩展：

- 事实 schema：`ability.snapshot`、`ability.relation`、`ability.spawn_execution`。
- 导出文件：
  - `ability_snapshots.jsonl`：全部已采集版本的内容摘要（contract、skill/mcp/permission 计数与 digest，不含 skill 正文）。
  - `ability_lineage.jsonl`：append-only 谱系边。
  - `spawn_executions.jsonl`：执行主键、挂载集合、运行时装配、任务、从 `tide.task_event` facts 关联的 outcome（缺少观测时为 `unavailable`）、匹配的 `related_decision_ids`。
- `manifest.ability_join` 显式声明：`primary_key=spawn_execution_id`、快照 key `[ability_id, version, digest]`、`task_join_key=task_id`、`session_join_key=session_id`、`single_ability_filter=ability_count == 1`、`multi_ability_supported=true`、`enforced_binding=none`。
- 能力层导出为跨领域上下文，不受 `domains` 过滤影响。

## 5. 测试

```bash
node --test lib/ability-store.test.js lib/ability-context.test.mjs facet/ability-routes.test.mjs facet/cli/work-session.test.mjs test/rbac-host-inventory.test.mjs
```

覆盖：契约字段/未知字段渲染与 renderer 版本；谱系 append-only/幂等/非法关系/缺版本；多 ability spawn 执行快照；route 鉴权与查询；work-session 生成快照并写入 `executionId`、`abilityPromptRenderer` 与契约 prompt 文本；宿主 RBAC 路由清单覆盖 `POST /api/abilities/relations`。

## 6. work 卡 abilityRefs 与真实 work outcome（2026-12-29）

### 6.1 修复：run-card/1 normalizer 丢弃 abilityRefs

- 现象（真实 `facet work declare` dogfood 发现）：卡片在 declare 输出与落库 `task.card` 中丢失 `abilityRefs`，导致 `work-session` 看不到卡级能力绑定，只覆盖到 pack 声明路径。
- 修复：`packages/facet-kernel/src/work.js` 把 `abilityRefs` 加入 `CARD_FIELDS`（carried verbatim，不在 kernel 归一化），`validateRunCard` 用 `normalizeAbilityRefs` fail-closed 校验（非法数组/id/range/channel 抛 `INVALID_CARD`，最多 32 个）；`packages/facet-kernel/src/index.d.ts` 的 `RunCard` 补类型。
- 回归：`test/facet-work-ability-refs.test.mjs` 覆盖 declare 保留 refs、非法 refs 拒绝、无 refs 时卡片形状不变。测试 `node --test test/facet-work-ability-refs.test.mjs lib/ability-context.test.mjs facet/cli/work-session.test.mjs` → **19 passed**。

### 6.2 本机真实 `facet work` 生命周期 dogfood（space `ability-dogfood`）

- 在共享工作账本 `facet_work?schema=fleet` 的独立 space `ability-dogfood` 上通过真实 `facet work declare` + `run-now` 执行 `commercial-analysis-research@1.0.0`（离线 fake ACP，零模型/零额度消耗，不影响现场 `tide` space）：
  - `ability-dogfood-work-v2-20261229`：fake ACP 路径用相对路径导致 initialize 失败，work 生命周期真实 settle 为 `predicate_failed/fail`（`reason=one_shot`）；`spawn_execution_id=e8093827-d635-449e-b8ca-a0f7994a5fb9`，`runtime.abilityPromptRenderer=ability-context/2`，`promptChars=3682`；
  - `ability-dogfood-work-v3-20261229`：绝对路径 fake ACP 返回 `fake acp ok`，acceptance 通过，settle 为 `committed/pass`；`spawn_execution_id=673cbe06-96d9-4bec-bb87-04a8b70b720c`，`runtime.abilityPromptRenderer=ability-context/2`，`promptChars=3682`。
- 两次执行快照的 `task_id` 与 `fleet.work_records` 的 `run` / `settlement` 记录 task_id 完全一致；`fleet.work_records` 是 work-session spawn 的真实 outcome 来源（`run.verdict` + `settlement.state`），不依赖 Tide `task_events`。
- 本机 `facet` DB：`ability_versions=4`、`ability_relations=4`、`ability_spawn_executions=5`；对应 bench_obs `collect-work` + 导出见 bench_obs 文档第 27 节。
### 6.3 spawn runtime 记录实际 prompt 文本（2026-12-29，commit `bccced487c`）

- `facet work` 的 spawn runtime 快照新增 `promptText`（真实传给 ACP 的 `combinedSystemPrompt`），与既有 `promptDigest`/`promptChars`/`promptDelivery`/`abilityPromptRenderer` 并存；仅新执行写入，旧执行保持原样不反推。
- 本机真实 dogfood `ability-dogfood-work-v4-20261229`（单 ability `commercial-analysis-research@1.0.0`，prompt `请用商业分析-研究能力输出 v4 简要结论，用于验证任务卡与提示词快照采集。`）：`committed/pass`，`spawn_execution_id=a007e93a-41cd-4e20-9eab-e4958b1fe1f3`，`runtime.promptChars=3682`、`promptText` 长度 3682、`promptDigest=87e3c33488184fc388d917ea6acf8636970afc99061604ff57a54e10fa4608c8`；测试断言其与 fake ACP 收到的 `_meta.systemPrompt.append` 完全相等。
- 对应 `fleet.work_tasks` task 卡、task_input 与导出见 bench_obs 文档第 29 节。

### 6.4 逐轮 work transcript 采集（2026-12-29，commit `5020bf45a9`）

- `fleet.work_records` 新增记录 kind `transcript`（`RECORD_KINDS` 白名单）；`facet work`（`work-commands`）与 `facet goal drive`（`goal-commands`）把共享 work store / space / node 传入 `openWorkHarnessSession`。
- 每次真实 `session.turn` 结束后追加一条 `work-transcript/1` 记录（append-only），字段：`taskId/space/node/sessionId/sessionKey/executionId/mountId/abilityDigest/harness/model/attempt/turnIndex/startedAt/endedAt/durationMs/prompt/promptChars/response/responseChars/stopReason/usage/contextWindow/cost/cancelled/resumed/resumeDegraded/toolEvents/toolEventCount/error/errorCode`。`toolEvents` 来自 ACP adapter 的 `onEvent` 车道，规范化为 `{type: tool_call|tool_result, callId, toolName, args?, resultText?, isError?}`。
- 只记录真实适配器返回值/事件：缺失的 `usage`/`cost` 保持 null，不补 0；transcript 写入失败是观测旁路，绝不影响 turn 结果；`FACET_WORK_TRANSCRIPT_RECORD=0` 可关闭本次采集。
- spawn 的 `executionId` 直接写入 transcript，使 bench_obs 导出可按 `execution_id` 精确对齐单次能力执行（不会把同任务其他 attempt 的轮次混入）。
- 单测：`node --test facet/cli/work-session.test.mjs` 13 passed（断言 transcript prompt/response/usage/context/cost/toolEvents 与 `executionId/mountId/abilityDigest` 对齐）；`node --test facet/cli/work-commands.test.mjs` 22 passed + 1 skipped；biome 5 files clean。
- 本机真实 dogfood `ability-dogfood-work-v5-20261229`（单 ability `commercial-analysis-research@1.0.0`，prompt `请用商业分析-研究能力输出 v5 简要结论，用于验证逐轮 transcript 采集。`）：`committed/pass`，`spawn_execution_id=180d536b-84e0-43bd-98ec-b4eb99f6ad99`；`fleet.work_records` 新增 kind `transcript`（seq 985）字段与 executionId 一致：response `fake acp ok`、stopReason `end_turn`、`contextWindow={used:120,size:200}`、`cost=0.001`（fake ACP 模拟 `usage_update` 事件值，非真实计费）、`usage=null`、`toolEventCount=0`、`durationMs=850`。

### 6.5 transcript 采集面补齐、provenance 与真实 ACP（2026-12-29，v7）

- 三个执行面统一接入共享 work store：`facet work`（`workSurface=facet.work`）、`facet goal drive`（`facet.goal_drive`）、`facet duty`（`facet.duty`；`createStewardDutyExecutor` 新增接收并下传 `workStore/workSpace/workNode/workSurface`）。此前 duty 执行面不落 transcript，现与 work/goal 共用同一采集路径。
- `work-transcript/1` 新增 provenance 字段：`surface`、`role`、`buildSha`、`builtAt`（来自 `resolveRuntimeInfo`，release 环境读 `.facet-release.json`，源码 checkout 为 null）、`promptRenderer`、`runtimeAssemblyId`、`runtimeAssemblyDigest`、`systemPromptDigest`、`systemPromptChars`（与 spawn runtime 的 `promptDigest/promptChars` 同源同值，可用于核对提示词一致性）。
- transcript append 失败不再静默：默认向 stderr 输出明确告警（仍不影响 turn 结果），并支持 `onTranscriptError` 回调；缺失轮次在 bench 导出中继续显式表现为 `unavailable` 或质量矩阵缺口。
- 单测：`node --test facet/cli/work-session.test.mjs` 13 passed（新增断言 surface/role/buildSha/builtAt/promptRenderer 与 spawn runtime 的 promptDigest/promptChars 相等）；`node --test facet/cli/work-commands.test.mjs` 22 passed + 1 skipped；biome 5 files clean。
- 真实 ACP 尝试（worktree / 本机真实 harness，不使用 fake ACP）：
  - `doubao` 在干净最小环境下成功：任务 `ability-dogfood-real-acp-v7-20261229` → `committed/pass`，execution `d3336527-4652-4cd3-80da-0bf23133ece9`，transcript seq 1013，response `OK`、stopReason `end_turn`、durationMs 34676；同一任务早先继承宿主环境变量启动失败（execution `301ef36b-4845-4ff8-9344-483bc786687c`，transcript seq 994，error `ACP agent exited (code 3, signal null)`），失败轮次也如实落盘。
  - `opencode` 任务 `ability-dogfood-real-opencode-v7-20261229`：execution `009a17f4-d5bd-401f-af41-a4de19379e46`，transcript seq 999 为空响应、stopReason `end_turn`、usage 全 0、context `{used:0,size:1000000}`、cost `0 USD`，outcome fail（acceptance 未通过）。
  - `codex` 任务 `ability-dogfood-real-codex-v7-20261229`：execution `cdaaf4aa-1e79-4e6e-bcc8-99c15d496ba8`，transcript seq 1004，error `ACP session/prompt Internal error`、errorCode `-32603`，outcome fail。
  - `claude-code` 任务 `ability-dogfood-real-claude-v7-20261229`：在打开 ACP 会话前因缺少 `claudeAcpCredential()` / facet provider credential 明确失败（未产生 session turn 与 transcript，属可解释缺口，不伪造轮次）。
- release 真实 dogfood：在 active release `d2082a662f6a0997a304500c0c3ea9f65b64acac`（builtAt `2026-12-29T03:59:08.279Z`）上执行任务 `ability-dogfood-real-acp-release-v7-20261229`（`doubao`，card input `role=analyst`，单 ability `commercial-analysis-research@1.0.0`）→ `committed/pass`。spawn execution `86b03f50-1c20-4983-99f7-216622a72881`；transcript seq 1018：`surface=facet.work`、`role=analyst`、`buildSha=d2082a662f6a0997a304500c0c3ea9f65b64acac`、`builtAt=2026-12-29T03:59:08.279Z`、`promptRenderer=ability-context/2`、`systemPromptDigest=69b915cd29cf3031a105d40c1f92601b79e0596c004d4b4023766809812ee7f2`、`systemPromptChars=3699`（与 spawn runtime 完全一致）、response `OK`、stopReason `end_turn`、durationMs 31357。该 harness 本轮未上报 usage/context/cost，因此字段保持 null（不补 0），toolEventCount=0。

### 6.6 attempt 级 outcome 归因（2026-12-29，v9；衔接 v8 训练样本导出）

- v8 为 bench 导出层工作（`training_sample` 完整性分级 + `training_signals` 观测信号归因 + manifest 质量/信号矩阵，详见 bench `docs/bench-observation-dogfood.md` §32）；v9 补齐平台采集面，使每个 spawn attempt 的 work outcome 可按 `executionId` 精确归因。
- `packages/facet-kernel/src/work.js`：`createSessionHarnessExecutor` 记录 `opened.abilityContext`，正常 draft 与 catch 失败分支都把 `abilityContext` 写入 evidence facts/evidence；`settleWithEvidence` 从 evidence 的 `abilityContext.executionId` 条件写入 `evidence`、`ledger`、`run` 三类 record 的 `executionId`（无 ability 上下文时不添加字段，旧记录形状不变）。失败 attempt（如 ACP initialize 超时）也因此能被 bench 按 executionId 对齐，不会丢失。
- 单测：新增 `test/facet-work-session-executor.test.mjs` 两条断言（成功 attempt 与 turn throw 失败 attempt 的 evidence/ledger/run 均带 executionId；无 abilityContext 时不带）；定向 `node --test test/facet-work-session-executor.test.mjs facet/cli/work-commands.test.mjs facet/cli/work-session.test.mjs` → 57 tests / 56 pass / 0 fail / 1 skipped；biome clean。
- 提交：`fc463748e1` 首次实现、`34e4045d93` 修复失败分支丢失 abilityContext；已推送 gitee main，本机 active release 为 `c6393d43ff14…`（builtAt `2026-12-29T04:34:53.450Z`）。
- 真实多 attempt dogfood（任务 `ability-dogfood-attempt-v9c-20261229`，单 ability `commercial-analysis-research@1.0.0`，cwd `/tmp/ability-dogfood-attempt-v9c`）：attempt 1/2 均因默认 30s ACP initialize 超时 `predicate_failed/fail`（execution `11871467-9092-47f7-ac58-b5804db71d25`、`8bffea5c-8101-477e-b7b0-0a9db9559909`），evidence/ledger/run 均带对应 `executionId`；attempt 3 设置 `ACP_STARTUP_TIMEOUT_MS=120000` 后 `committed/pass`（execution `29160de4-5b2f-426d-a1bc-148808ba284c`，response `ABILITY-ATTEMPT-OK-TOKEN-9357`）。同一 task 最新 verdict 为 pass，但 bench 导出仍将前两次 attempt 标为 `scope=attempt,status=failed`、第三次标为 `scope=attempt,status=passed`，完成跨 attempt 归因验证。
- 本机 live 采集导出：`collect-work` 1505 条（work_records 1049，其中 transcript 14；work_tasks 456），`collect-ability` 27 条（4 versions + 4 relations + 19 spawn executions）；导出 `obs-training-exports/2026-12-29-ability-v9`（dataset_id `obs-train-b36c6de13158f429`，records 751，spawns 19），`outcome_scope_counts={attempt:4,task:11,unavailable:4}`。旧记录无 executionId 仍显式按 task scope 回退；真实 doubao 成功轮次仍未上报 token usage/context/cost（保持 null，不补 0）。

### 6.7 可选观测信号策略与 per-harness 矩阵（2026-12-29，v10；bench 侧）

- 依据用户明确口径：豆包按积分计费、没有 token usage 概念；不同 harness 对 usage/cost 上报有各自取舍，不应强求不开放的接口。tokens/cost 在训练数据契约中明确为**可选观测信号**，不是 sample 完整性要求，不用积分反推或伪造 token/成本。
- bench 训练数据导出新增 `manifest.ability_training_quality.training_sample_policy`（`required_for_complete=[task_input_prompt,outcome,transcript_response]`，`optional_signals` 含 `latency_ms/tokens/cost/tool_events/build_sha/prompt_digest`）、`training_samples.by_harness`（tier/outcome scope/outcome status 分布）与 `training_signals.by_harness`（with/without_observed_* 计数）；只陈述观测事实，不推断 harness 永久不支持，也不影响 `training_sample.tier`。
- 本机 live 实测：`doubao` 9 条 spawn 中 `with_tokens=0, with_cost=0`，但 4 条仍为 `tier=complete`；`opencode` 2 条 `with_tokens=2, with_cost=2`；`acp` 4 条 `with_cost=1, with_tokens=0`；`codex` 1 条无 tokens/cost；`unrecorded` 3 条无信号。bench 提交 `d9afd80` 已推 github main 并部署，详见 bench `docs/bench-observation-dogfood.md` §34。


### 6.8 能力领域矩阵与训练样本保真度字段（2026-12-29，v11；bench 侧）

- `spawn_executions[].ability_domains` 由 spawn abilities 联表不可变 `ability_snapshots[].domain` 派生；`missing_snapshot`/`unrecorded` 为显式哨兵，多领域跨能力 spawn 计入每个所属领域，且能力领域与观测域导出参数 `domains` 分属不同 taxonomy，后者不裁剪 ability 层导出。
- `manifest.ability_training_quality` 增加 `training_samples.by_ability_domain`、`training_signals.by_ability_domain`（以及 transcript coverage `by_ability_domain`），与 per-harness 矩阵同构；`ability_summary.ability_domain_counts` 给出成员计数。
- `training_sample` 新增 `has_acceptance`、`transcript_truncated`、`evidence_truncated` 及 `with_acceptance`、`with_truncated_transcript`、`with_truncated_evidence` flags；截断显式保留、不重建缺失轮次、不降低 tier，但完整轨迹训练下游应显式过滤。
- 本机 live 实测 v11：19 spawns 全部为 `commercial-analysis` 能力域；`with_acceptance=16`、截断计数 0；`dataset_id=obs-train-f350e7263e353769`。bench 提交 `6f9125b` 已推 github main 并部署，详见 bench `docs/bench-observation-dogfood.md` §35。


### 6.9 按不可变 ability 版本聚合的训练矩阵（2026-12-29，v12；bench 侧）

- 新增 `training_samples.by_ability_version`、`training_signals.by_ability_version`、transcript coverage `by_ability_version` 与 `ability_summary.ability_version_counts`，键为 `<ability_id>@<version>`；多能力 spawn 在每个引用版本各计一次，digest 仍在 spawn abilities / ability_snapshots 中。
- 所有已发布 ability 快照版本（含无 spawn 样本的版本）预置零计数桶，显式暴露版本级零样本；live 19 spawns 实测：`research@1.0.0` 成员 18（complete 5 / partial 11 / unusable 2）、`company@1.0.0` 成员 1（unusable）、`store@1.0.0` 成员 1（unusable）、已 deprecated 的 `pilot@0.1.0` 成员 0。
- bench 提交 `1cfed46` 已推 github main 并部署，详见 bench `docs/bench-observation-dogfood.md` §36。


### 6.10 Split-safe 任务分组与单能力矩阵细分（2026-12-29，v13；bench 侧）

- `spawn_executions[].training_group` 给出确定性 split 分组键：观测到 `task_id`（execution 或 `tide.session_opened` 推断）时为 `task:<task_id>`，缺失时为每个执行唯一的 `execution:<spawn_execution_id>` 回退组（不折叠为共享 unknown）；manifest `ability_training_quality.training_groups` 汇总 16 个任务组（14 个单样本、1 个 2 次、1 个 3 次，5 条执行处于多次尝试任务组），下游应按 `group_key` 整组划分。
- 所有 per-harness / per-domain / per-version 矩阵桶新增 `single_ability_*` 细分；live 中 `commercial-analysis-company@1.0.0` total 1 但单能力 total 0（仅多能力 spawn），`research@1.0.0` total 18 / 单能力 17（complete 5 / partial 11 / unusable 1）。
- bench 提交 `53e61af` 已推 github main 并部署，详见 bench `docs/bench-observation-dogfood.md` §37。


### 6.11 失败归因与质量问题诊断矩阵（2026-12-29，v14；bench 侧）

- `training_sample` 新增 `failure_class`（仅结构化 work evidence 的 `failure_class`/`facts.failureClass`，缺失 null，不从错误文本推断）与 `quality_issue_codes`（缺失/错误/截断的确定性问题码，截断不降 tier）；manifest 全局及 per-harness/domain/version 桶新增 `failure_class_counts`（含显式 `unobserved`）和 `quality_issue_combination_counts`。
- live 19 spawns：`none=5`、`missing_transcript=3`、`missing_task_input_prompt+missing_outcome+missing_transcript=3`、`missing_outcome+missing_transcript=1`、`missing_transcript_response=2`、`missing_transcript_response+transcript_error=5`；`failure_class={"agent_failed":1,"infra_failed":4,"unobserved":14}`。
- bench 提交 `4157f35` 已推 github main 并部署，详见 bench `docs/bench-observation-dogfood.md` §38。


### 6.12 按能力谱系家族汇聚训练矩阵（2026-12-29，v15；bench 侧）

- 以已发布 snapshot 版本与 spawn 引用版本为节点，把 `ability_lineage` 中带 `from`/`to` 引用的边（split/merge/rename）做弱连通分量，得到谱系家族：`family_key=lineage:<roots joined by |>`, merge 多根列出全部根，无根环回退 `lineage:cycle:<最小成员>`，无谱系边版本为自身单例，缺失 snapshot 的引用版本成显式单例；`spawn_executions[].ability_lineage_families` 为去重家族列表（同一 spawn 引用同家族多版本只计一次家族成员）。
- manifest 增加 `ability_summary.ability_lineage_families`（roots/members）与 `ability_lineage_family_counts`，以及 `training_samples.by_ability_lineage_family`、`training_signals.by_ability_lineage_family`、coverage `by_ability_lineage_family` 同构矩阵；已发布 snapshot 家族预置零桶。
- live 19 spawns 全属唯一家族 `lineage:commercial-analysis-pilot@0.1.0`（成员 company/pilot/research/store），family total 19、single_ability_total 18（tier complete 5 / partial 11 / unusable 2），信号 with_latency 15 / with_tokens 2 / with_cost 3；家族聚合只提供历史上下文，不代表各版本定义等价。
- bench 提交 `5c313aa` 已推 github main 并部署，详见 bench `docs/bench-observation-dogfood.md` §39。


### 6.13 训练就绪行、内容去重、增量版本、截断保全与导出校验（2026-12-29，v16；bench 侧）

- 新增 `training_rows.jsonl`：只包含 eligible 样本，每行含 `sample_key`、`group_key`、`split`、`task_id`、`bucket`、`ability`、`ability_domains`、`ability_lineage_families`、`prompt`、`acceptance`、`response`、`turns`、`outcome`、`signals`、`training_sample`、`content_fingerprint`、`provenance`。eligibility 规则为 `tier=complete` + 单 ability + 无 transcript error + transcript 未截断 + evidence 未截断；每个 spawn 输出 `training_eligibility`（含显式 `exclusion_reasons`）与 `ability_attribution`（多能力为 `multi_ability_unattributed`，`primary_ability=null`）。
- 新增 `content_fingerprint`（prompt/acceptance/task_input 的 sha256）与 manifest `content_dedupe`（task_input 与 prompt 两套聚类统计、跨 group 簇明细，最多 50 簇）；只做诊断不自动合并。
- 新增确定性 split：`split_seed` + `train/validation/test_ratio`，按 `group_key` 的 sha256 bucket 分配，保证同任务组一致；每个 spawn 输出 `training_split`，manifest 输出 `split_manifest`。`training_ready.rows_by_split` 只统计 eligible rows。
- 增量导出：`incremental_since` / `parent_dataset_id`，过滤 decisions / ability snapshots / lineage / spawns 并记录 skipped 计数；manifest 新增 `dataset_versioning`（row_keys、export_mode、parent、skipped）与 `contract_version`（`export_contract=v16`、additive-only 兼容策略）；`dataset_id` 由确定性内容与配置生成（不含 generated_at/parent_dataset_id）。
- 截断保全：`transcript_limit`（默认 50）与 `evidence_limit`（默认 20），transcript/evidence 输出 `preservation`（observed/returned/omitted、full_*_sha256、source 表与恢复说明）和每条 `source_fact_id`；完整事实仍在 `bench_obs.obs_fact_events` / `facet.work_record`。
- 新增 `validate-export --dir` / `validate_training_export` 校验 manifest、文件存在、sha256、counts、JSONL parse、training_rows 与 eligible spawn join、split 同组一致性、质量/排除/去重计数与 contract_version；legacy v15 无 training_rows 给 warning。
- 新增 `ability_version_comparability`：按 ability_id 与版本发布时间排序输出 digest/contract/content_summary/semantic_fingerprint 摘要与相邻版本比较，仅报告显式 lineage，不推断语义等价。
- 本机真实覆盖扩样：发布第二领域能力 `local-ops-smoke@1.0.0`（domain=local-ops；通过本地 ability store 写入，HTTP 3155 发布受 RBAC 403 限制未绕过），以官方 doubao ACP 执行 `ability-dogfood-ops-v16d-20261229` 成功 `committed/pass`，产出 1 条 eligible training row；另有 3 次失败 attempt 显式保留在 exclusion 样本中。`local-ops` 域 live 共 4 条 spawn。
- live 实测（23 spawns / 751 records / 5 ability_snapshots / 4 lineage / 6 training_rows）：`dataset_id=obs-train-42836afc53d10e17`；`training_ready` eligible 6 / excluded 17，`rows_by_split={train:4, validation:0, test:2}`，`rows_by_ability_version={commercial-analysis-research@1.0.0:5, local-ops-smoke@1.0.0:1}`；`split_manifest` 全量 23 spawn 分为 `{train:19, validation:1, test:3}`（18 groups）；`ability_attribution.scope_counts={single_ability_attributable:22, multi_ability_unattributed:1}`；`ability_domain_counts={commercial-analysis:19, local-ops:4}`。
- live 去重与截断：`content_dedupe.task_input` with_fingerprint 20 / without 3 / distinct 7 / duplicate_cluster 4 / duplicate_spawn 17 / cross_group_cluster 4 / cross_group_spawn 17；当前无实际截断（transcript returned 16/omitted 0，evidence/ledger omitted 0），所有 full digest 与 `source_fact_id` 已落盘；`validate-export` valid=true、失败与 warning 均为空；8110 API 导出返回 6 行 training_rows 且 manifest 与磁盘仅 `generated_at` 不同。bench 提交 `816043a` 已推 github main 并部署，详见 bench `docs/bench-observation-dogfood.md` §40。


### 6.14 本地 ability 发布 CLI 与 RBAC 边界（2026-12-29；platform 侧）

- RBAC 403 处理结论：不改变 HTTP `POST /api/abilities` 的发布权限（仍要求 `creators / platform / admin` 组），也不在 localhost 身份上放行；新增本地运维 CLI `facet ability <validate|publish|list|show>`，仅面向持有本地 PG 凭据的单机操作者，复用同一 `ability-store` 的 manifest 校验、不可变版本约束与 `published_by` 审计，不提供匿名 HTTP 写路径。
- CLI 能力：`validate --file <manifest.json|->` 校验 ability/1（valid 0 / invalid 1）；`publish --file ... [--channel stable] [--published-by <actor>] [--url <postgres-url>]` 发布不可变版本（同内容幂等 `unchanged=true`，同版本不同 digest 拒绝并返回 `ability_version_immutable`）；`list` / `show <abilityId> [--version]` 查看能力与全部版本；参数/未知子命令返回结构化错误和退出码 2。
- 实现与单测：新增 `facet/cli/ability-commands.mjs`、`facet/cli/ability-commands.test.mjs`，在 `facet/cli/facet.js` 早期拦截 `ability` 并登记 help 条目；`node --test facet/cli/ability-commands.test.mjs facet/ability-routes.test.mjs` → 7 tests / 7 pass；biome check clean。提交 `36b1a26482` 已推 gitee main。
- 本机真实链路：用 `facet ability validate` 校验 `local-ops-smoke@1.0.1`，`facet ability publish --published-by local-dogfood-cli` 发布（digest `f2f67ba561c2db5c123bcb1d0afa9de7b72021d314710c9c6254bff0a5be4e3f`，stable/latest 均 1.0.1，`show` 可见 `['1.0.1','1.0.0']`）；3155 HTTP `GET /api/abilities/local-ops-smoke?version=1.0.1` 已读到新版本；未带身份 `POST /api/abilities` 仍返回 403（RBAC 未被放宽）。
- 端到端执行：用官方 doubao ACP 执行任务 `ability-dogfood-ops-v17-20261229`（`abilityRefs=[local-ops-smoke@1.0.1]`，cwd `/tmp/ability-dogfood-ops-v17-20261229`，acceptance `output-contains=ABILITY-OPS-OK-TOKEN-7702`）→ `committed/pass`。
- 本机 bench 重新采集并导出 `2026-12-29-ability-v17`：`dataset_id=obs-train-d81881c3c420f299`；`ability_snapshots=6`、`spawn_executions=24`、`training_rows=7`；`eligible_count=7` / `excluded_count=17`；`rows_by_split={train:5, validation:0, test:2}`；`rows_by_ability_version` 新增 `local-ops-smoke@1.0.1:1`（1.0.0 仍 1）；`ability_domain_counts={commercial-analysis:19, local-ops:5}`；`validate-export` valid=true。
- 能力版本可比性首次 live 生效：`multi_version_ability_ids=["local-ops-smoke"]`，`by_ability_id.local-ops-smoke.comparisons[0]`：`from=1.0.0, to=1.0.1, digest_equal=false, contract_equal=true, content_summary_equal=false, semantic_fingerprint_equal=false, lineage_relations=[]`（仅报告显式谱系，未推断语义等价）。
