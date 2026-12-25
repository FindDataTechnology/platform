---
stories: [us-capset-runtime-auto, us-capset-verify-loop]
lane: deep
---

# Proposal: facet-capset-self-iterate — 把能力闭环接进真实运行面并自动转起来

## Stories

- us-capset-runtime-auto
- us-capset-verify-loop

## Why（把「机制齐」推进到「真实运行里自迭代」）

上一轮 `facet-capset-revision-apply` 补上了修订账本的批准/应用与看板审批，但真实运行面仍有三个断点：

1. **真实执行入口不装配**：手机派单 `POST /api/facet/mobile/work`（`facet/mobile-work-routes.js`）声明的卡不带
   `capabilitySet`；`facet_work.fleet.work_tasks` 里 28 条真实任务带快照的 0 条，默认 `~/.facet/work/work.sqlite`
   也是 0 任务，`capability attribute/propose` 因此永远 `snapshots=0, proposals=0`。
2. **自迭代没有定时驱动**：`tide-drive` 每拍只做草稿告警（`scripts/tide-drive.mjs`），没有定时执行
   `autoapply` 的策略与节流；`autoapplyRevisions` 只能人或上层 agent 手调。且 broker/dispatch 的运行环境没有
   `FACET_WORK_STORE_URL` / `FACET_WORK_SPACE`，读不到真实 `facet_work` 共享账本。
3. **验证体系的校准只记账不消费**：`verification-system` 草稿批准应用后只写进账本的
   `application.calibration.acceptanceGuide` 并在看板展示；新声明的卡从不读取它，验收标准本身没有被改进入后续任务。

## What Changes

1. **手机派单自动装配（`facet/mobile-work-routes.js`）**
   - `POST /api/facet/mobile/work` 每次派单生成 `capability-set/1` 快照并挂到 `card.capabilitySet`：
     `goal` 缺省取 `prompt`；可选 `role`；可选 `profile`（从 `capability-profiles/` 按 id/文件名加载，
     多角色必须给 `role`，否则 `PROFILE_ROLE_REQUIRED`）。权限 fail-closed（`grants:{}`），
     声明了 permissions 的能力进 `excluded(reason=permission)`。
   - 目录缺失/为空抛 `INVALID_CATALOG`，在 `engine.declare` 之前返回结构化 400；不静默声明未装配的卡。
   - 响应与 `viewTask` 暴露 `capabilitySet{digest,goal,role,selected[],deferredCount,excludedCount}`、
     可选 `profile{id,role}` 与 `verificationCalibrations[]`；`mobile-work.html` 任务详情显示能力集与校准行。
   - 结算时 work 内核照旧把 `capabilitySet` 摘要/selected 写入 evidence 与 ledger。
2. **验证体系校准消费到新卡（`lib/capability-calibration.js` + work 内核 + CLI/mobile）**
   - `activeVerificationCalibrations({file,root,env})` 读取账本中已 applied 的 verification-system 校准；
   - `applyAcceptanceCalibrations(card,{calibrations})` 把校准挂到 `card.verificationCalibrations`，并给每个
     `llm-judged` 验收项的 `rubric` 追加一次 `[验收校准 <revisionId>] <acceptanceGuide>` 块（按 revisionId 幂等），
     `command-succeeds` 等确定性断言保持不变；无账本/无校准卡不变；
   - `facet work declare`（任意声明）与手机派单声明前统一消费；
   - work 内核 `CARD_FIELDS` 增加 `verificationCalibrations` 并校验非空数组/非空 acceptanceGuide；结算时把
     `{calibrations:[{revisionId,acceptanceGuide}]}` 写进 evidence 与 ledger，供「哪条校准下判的」追溯。
3. **定时自迭代 tick + 策略（`lib/capability-loop-tick.js`、`facet capability tick`、`tide-drive`）**
   - 策略文件 `<root>/capability-loop-policy.json`（`FACET_CAPABILITY_LOOP_POLICY_FILE` 覆盖）：
     `{schema:"capability-loop-policy/1", enabled:true, allow:["recalibrate-cost","request-permission"], by:"tide-drive", minIntervalMs:600000}`；
     缺省/`enabled:false` → `action:"disabled"` 且不读 work book；非法 JSON/schema/非白名单 action/启用但空 allow → `INVALID_LOOP_POLICY`。
   - 节流状态 `<root>/capability-loop-tick.json` 记 `lastRunAt`；未到 `minIntervalMs` → `action:"throttled"` 不读库；
     到点读 `readCapabilityLoop`（7 天窗，透传 `FACET_WORK_STORE_URL` / `FACET_WORK_SPACE`）→ 用
     `autoApplyRevisions` 只自动批准/应用 allowlist 内的结构化动作；verification-system 永远 `requires-independent-review` 跳过；
     `--dry-run` 不写账本/状态；完成后写状态并返回 `applied/planned/skipped/failures` 与修订计数。
   - CLI 增加 `facet capability tick [--allow …] [--by …] [--dry-run] [--min-interval …] [--policy-file] [--state-file]`；
     显式 `--allow` 一次性覆盖策略。
   - `scripts/tide-drive.mjs` 巡检 best-effort 调用 `runCapabilityLoopTick`，有 applied/planned/failures 时打印
     `tide drive: capability-loop 自迭代 → …`，失败只 warn 不中断本拍。
4. **运行环境接线（运维配置，非源码）**
   - broker（`cloud.finddata.facet-broker`）与 dispatcher（`cloud.finddata.tide-dispatch`）plist 增加
     `FACET_WORK_STORE_URL=postgres://chengsishi@127.0.0.1:5432/facet_work?schema=fleet` 与 `FACET_WORK_SPACE=tide`；
     dispatcher 另设 `FACET_PACKS_DIR` / `FACET_PROFILES_DIR` 指向 local-wt 运行树，与 broker 读同一份能力目录与档案；
   - `~/.facet/capability-loop-policy.json` 启用低风险 allowlist。
5. **测试**
   - 新增 `lib/capability-calibration.test.mjs`、`lib/capability-loop-tick.test.mjs`；
   - 扩充 `scripts/test-facet-mobile-work.mjs`（自动装配 goal/role/profile、权限 fail-closed、校准消费、非法目录失败闭锁）、
     `scripts/test-tide-capability-loop-wire.mjs`（tick 接线）。

## 与既有 spec 的关系

- 既有 Requirement「proposeCapabilityRevisions 纯函数只产草稿、MUST NOT 自动应用或写文件」保持不变：草稿仍由纯函数生成；
  自动应用只在显式策略文件启用且仅限 `AUTO_APPLY_ACTIONS` 子集，验证体系始终需要独立复核 + 人写校准。
- 既有 `work declare --goal/--profile` 语义保持不变：本轮只新增所有声明卡对已应用校准的消费。

## Out of scope

- 不自动改写 `SKILL.md` / MCP 配置；不新增第二套权限引擎（mobile 派单权限 fail-closed，授予仍走既有 RBAC）；
- 不把校准文本翻译成新的可执行断言（`llm-judged` rubric 追加校准块；确定性断言保持原样）；
- 不新建定时器进程：复用既有 `tide-drive` 巡检拍与策略文件节流。

## 判据（正例 + 负例自证）

- 正例：`scripts/test-facet-mobile-work.mjs` 断言手机派单卡带 `capabilitySet` 且 tick 后 evidence/ledger 带 digest/selected 与校准；
  profile 按 id+role 解析；`lib/capability-calibration.test.mjs` 断言校准只追加到 `llm-judged` rubric 且幂等、CLI declare 真实消费；
  `lib/capability-loop-tick.test.mjs` 断言策略启停/节流/真实 recalibrate-cost 自动应用/账本 `method:"auto-policy"`/状态落盘与 CLI `tick`。
- 负例：非法目录/缺 profile/多角色缺 role → 400 且不声明卡；权限声明能力被 excluded 而非选中；
  修正体系草稿即使出现在 loop 中也不会被自动批准；策略缺失不读库不写状态；`--dry-run` 不改 manifest、不写账本/状态；非法策略 JSON/allowlist → `INVALID_LOOP_POLICY`。