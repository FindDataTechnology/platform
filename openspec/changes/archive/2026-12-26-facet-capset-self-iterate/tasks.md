# Tasks: facet-capset-self-iterate

> 机器可读的任务来源是 `tasks.yaml`；本文件是人读投影 + 勾选进度。
>
> 执行说明（2026-12-26）：本轮无 token 开波次，MainAgent 在 worktree `facet-capset-formalize-20261225-wt`
> 直接手工实现 3 张实现卡并逐条跑 `tasks.yaml` 验收命令，未派 Tide 卡、未建 wave、
> 未写入 task_ledger（如实说明，不伪造 done 行）。

## 1. 实现

- [x] 1.1 真实入口自动装配（手机派单）
  - `facet/mobile-work-routes.js`：新增 `assembleCapabilitiesForMobileWork`（goal 缺省 prompt，可选 role/profile；
    packs 目录优先级参数 > `FACET_PACKS_DIR` > `../packs`；目录缺失/空抛 `INVALID_CATALOG`；profile 按 id/文件名加载，
    多角色缺 role 抛 `PROFILE_ROLE_REQUIRED`；无 profile 走 `resolveCapabilitySet`，权限空即 fail-closed）；
    `POST /api/facet/mobile/work` 在 `engine.declare` 前装配 `card.capabilitySet` 并消费已应用校准；
    响应与 `viewTask` 返回 `capabilitySet` 摘要/`profile`/`verificationCalibrations[]`；装配类错误结构化 400 不落卡。
  - `facet/web/public/mobile-work.html`：任务详情显示「能力集」与「验收校准」行。
  - `scripts/test-facet-mobile-work.mjs`：新增端到端用例（真实 packs 自动装配 + 临时 packs/profile/账本覆盖
    role/profile/多角色错误码/非法目录 fail-closed/校准进入卡与结算记录）。
  - 证据：`mobile-auto-suite-green`（4/4 PASS）、`mobile-auto-wired` PASS。
- [x] 1.2 验证体系校准消费到新卡
  - 新增 `lib/capability-calibration.js`（`verification-calibrations/1`）：读取 `capability-revisions/1` 中 `applied` 且
    `target=verification-system` 的 `application.calibration.acceptanceGuide`；`applyAcceptanceCalibrations` 写
    `card.verificationCalibrations` 并对 `llm-judged` 验收追加一次 `[验收校准 <revisionId>] <guide>`（按 revisionId 幂等，
    `command-succeeds` 不变）；无校准原样返回。
  - `packages/facet-kernel/src/work.js`：`CARD_FIELDS` 加 `verificationCalibrations`，`validateRunCard` 校验非空数组/对象/
    非空 acceptanceGuide/revisionId 非空字符串；结算把 `{calibrations:[{revisionId,acceptanceGuide}]}` 写入 evidence/ledger。
  - `facet/cli/work-commands.mjs`：`cmdDeclare` 对任何声明应用校准并在输出附 `verificationCalibrations`。
  - `lib/capability-calibration.test.mjs`：4 用例（lib 幂等/llm-judged vs command-succeeds/真实 workMain declare/内核结算）。
  - 证据：`calibration-suite-green`（22 pass / 1 skip：`FACET_WORK_STORE_TEST_URL not set — postgres not exercised`，既有 PG 门控用例）、`calibration-wired` PASS。
- [x] 1.3 定时自迭代 tick + CLI + tide-drive 接线
  - 新增 `lib/capability-loop-tick.js`：策略文件 `<root>/capability-loop-policy.json`（`FACET_CAPABILITY_LOOP_POLICY_FILE` 覆盖）
    `{schema,enabled,allow,by,minIntervalMs}`；缺省/停用 disabled 不读库；非法策略 `INVALID_LOOP_POLICY`；状态文件
    `<root>/capability-loop-tick.json` 节流；到期读 7 天 `readCapabilityLoop` 后 `autoApplyRevisions` 只放行 allowlist；
    自动决策 `method:"auto-policy"`/策略 actor；`--dry-run` 不写；显式 allow 覆盖策略（默认不节流）。
  - `facet/cli/capability-commands.mjs`：新增 `tick` 子命令与 usage。
  - `scripts/tide-drive.mjs`：main 接入 best-effort `runCapabilityLoopTick`，有 applied/planned/failures 打印
    `tide drive: capability-loop 自迭代 → …`，失败只 warn；`scripts/test-tide-capability-loop-wire.mjs` 增接线断言。
  - `lib/capability-loop-tick.test.mjs`：4 用例（策略/停用节流 dry-run/真实 autoapply 白名单+验证体系跳过+状态/CLI dry-run）。
  - `docs/facet-work-nodes.md`：手机派单参数/响应与自动装配说明。
  - 证据：`tick-suite-green`（9/9 PASS）、`tick-wired` PASS。
- [x] 2.1 review（tide-reviewer 代审，MainAgent，2026-12-26，无 token 未派 review 卡）
  - 对拍 spec 4 条 Requirement / 8 个 Scenario：手机派单在 declare 前装配，非法目录/profile 结构化 400 不落卡，权限 fail-closed；
    校准读取账本 applied verification-system 并幂等追加 llm-judged rubric、不改 command-succeeds，内核校验并结算留痕；
    tick 缺省/停用不读库，非法策略闭锁，到期只自动应用 allowlist 结构化动作、verification-system 始终独立复核跳过，
    节流/状态/dry-run/CLI 覆盖/巡检 best-effort 接线均与测试一致；无自动改写 SKILL.md/MCP/第二套权限引擎。
  - 证据：`openspec-strict-zero`（Change is valid，0 warning）、`spec-scenario-coverage`（req=4 scenarios=8）、
    `blueprint-strict`（6 stories version 6）、`all-self-iterate-tests-green`（59 pass / 1 skipped，同 PG 门控用例）。
- [x] 2.2 verify（tide-verifier 代验，MainAgent，2026-12-26）
  - `openspec-strict-zero-verify` PASS（Change is valid，0 warning）。
  - `regression-green-verify` PASS：50 tests / 50 pass / 0 fail。
  - `runtime-broker-mobile-workbook` PASS：broker 3155 `/api/health` 200；`GET /api/facet/mobile/work?project=facet` 200 返回真实
    `facet_work.fleet` 任务 `tasks=5`；`/mobile-work.html` 200；`/api/capability/loop?days=7` 200
    （backend=postgres、packs=16、drafts=0、revisions counts 全 0）；`/api/facet/mobile/machines` 200 读到 3 个节点（其中 2 个 online）。
  - `runtime-tick-cli-dry-run` PASS：带真实 `FACET_WORK_STORE_URL`/`FACET_WORK_SPACE=tide` 执行
    `node facet/cli/facet.js capability tick --dry-run --min-interval 0 --space tide --packs-dir packs`
    → `action:"dry-run"`、`ok:true`、`policy:{enabled:true,allow:["recalibrate-cost","request-permission"],by:"tide-drive",minIntervalMs:600000}`、
    `attribution.snapshots=0`、`draftsBefore=0`、`autoApply.dryRun=true`；实跑一次（无 `--dry-run`）写
    `~/.facet/capability-loop-tick.json`（`lastRunAt=1798221348325`, `applied=0, drafts=0`）。
  - 真实环境接线：`cloud.finddata.facet-broker.plist` 与 `cloud.finddata.tide-dispatch.plist` 备份后增加
    `FACET_WORK_STORE_URL=postgres://chengsishi@127.0.0.1:5432/facet_work?schema=fleet`、`FACET_WORK_SPACE=tide`、
    `FACET_PACKS_DIR`/`FACET_PROFILES_DIR` 指向 local-wt 运行树；写 `~/.facet/capability-loop-policy.json` 启用
    `allow:["recalibrate-cost","request-permission"]`；broker 用 bootout/bootstrap 重载（PID 16326，env 已在进程中核对）；
    local-wt 补齐 mobile-work 路由与 work-plane 依赖（index.js 注册 `registerMobileWorkRoutes`），pump-wt 同步新 tick/tide-drive/CLI。
  - 说明：`cloud.finddata.tide-dispatch` 服务当前未加载（launchctl 查无服务，遵循不擅自 enable 消耗额度泵的约束），
    已更新其 plist 配置但未启动；`facet_work.fleet.work_tasks` 现有历史 28 条任务带 `capabilitySet` 为 0
    （历史任务声明于自动装配上线前），验证期间未触发真实手机派单/Windows 节点 harness 消费，首次真实派单后新卡会带快照。