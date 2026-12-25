---
stories: ["us-steward-digital-twin-brain"]
---

# Proposal: steward-watch-act — 主理人团队 `watch.act` 策略门控的最小修复执行器

## Why

- 当前主理人团队值守（`steward-duty-run.mjs` / `facet work` duty executor）只读：发现问题写 `issue` + `escalate`，所有卡点仍要用户或外部会话手工处理。用户要求把卡点全部交给主理人团队处理、真正承接定时任务职责。
- 但直接开放写权限风险高：容易绕过 Tide gate、手改 SQL/共享主树、降并发或误杀进程。需要把 `watch.act` 定义成**受委托状与显式白名单策略门控的最小修复能力**：默认只读升级；只有 owner 写好策略文件并处于 `act` 模式时，才执行固定目录里的 Tide 公开 CLI 最小修复动作，每次动作留审计、可回读、失败如实上报。

## What Changes

1. **能力声明**：`packs/facet-steward-team/manifest.json` 与 `docs/fleet-templates/facet-steward-team.seed.json` 仅给 `steward` 岗位增加 `watch.act` 能力（planner/strategist/scout/scribe 不持有）；五岗数量、全被动、既有能力保持不变；同步更新 `test/steward-team-duty.test.mjs` 与 `scripts/test-facet-steward-team.mjs` 的断言。
2. **策略与执行器库** `lib/steward-watch-act.js`：
   - `loadActPolicy({path, fs})`：读 `~/.facet/data/steward-duty/act-policy.json`（`STEWARD_ACT_POLICY_PATH` 覆盖），schema `steward-act-policy/1`：`mode: "advise"|"dry-run"|"act"`、`allowedActions: string[]`、`deniedActions?: string[]`、`maxActionsPerRound?: number`；文件缺失/非法/不可读 → 一律按 `advise`（拒绝一切执行）。
   - **闭合动作目录**（禁止开放任意命令/参数）：`tide-requeue`（`tide requeue <taskId> --reason <why> --json`）、`tide-pool-resume`（`tide pool resume <changeId> --json`）、`tide-pool-promote`（`tide pool promote <taskId> --json`）；固定二进制 `tide` + `execFile` 无 shell，target 只接受 `^[A-Za-z0-9._:-]+$`（`changeId` 用 `^[a-z0-9][a-z0-9-]*$`），reason 去控制字符。
   - `decideWatchAction({ action, policy, actor, state })`：纯函数判定 `deny|advise|dry-run|execute` 与原因；要求 actor 持有 `watch.act`（默认只有 steward），非白名单/显式拒绝/超过 `maxActionsPerRound`/非法 target 全部 `deny`；硬编码禁止 SQL(`psql`/`UPDATE`)、`git merge`/主树改动、`pool pause/drain`（降并发）、`cancel`、`kill`、`sudo`。
   - `executeWatchAction(...)`：按判定调用注入 `exec(file, argv)`；`dry-run` 只记录 argv 不执行；`act` 执行并记录 `{action, type, target, argv, ok, exitCode, at}` 审计；失败如实记录不吞。
3. **值守链路接线**：`lib/steward-duty-workflow.js` 的 duty 输出契约允许可选 `escalate.suggestedAction = {type, target, reason}`（校验形状，非法契约仍拒）；`runStewardDutyRound` 增加 `--act` 选项（默认关闭）：报告契约通过且 `status=issue` 时按策略判定并执行/审计/WRITE 到 `report.watchAct`（`steward-duty-report/1` 新增可选字段：`{enabled, mode, decisions[], executed[]}`）；不涉及写动作的 healthy/unknown/契约失败不执行任何动作。
4. **文档** `docs/facet-steward-team.md`：记录默认只读、策略文件格式、动作白名单、`--act` 用法、审计字段与人工接管方式。
5. **测试** `test/steward-watch-act.test.mjs`：策略缺省/坏文件→advise；白名单/拒绝表/非 steward actor/target 注入（如 `"x; rm -rf /"`）/超上限 → deny；dry-run 不调用 exec；act 用注入 exec 断言 argv 精确形状且无 shell；exec 失败记录；`--act` 默认关闭时零调用。

## 判据（负例自证）

- 没有策略文件或 `mode:"advise"` → 所有 suggestedAction 仅记录 `escalate-only`，exec 调用次数为 0。
- `type` 不在白名单（如 `psql`、`git-merge`、`tide-pool-pause`、`tide-cancel`）或 target 含 shell 元字符 → `deny`，不调用 exec。
- `actor` 不含 `watch.act`（planner/strategist）→ `deny`。
- `mode:"act"` 且白名单命中 → 仅执行固定 argv 的 `tide` 子命令，exit 非 0 时 `ok:false` 并保留 stderr 摘要；同一轮执行数不超过 `maxActionsPerRound`。
- `--act` 未传时，即使策略文件是 `act` 也不执行任何写动作（双重开关）。

## Stories

- `us-steward-digital-twin-brain`：主理人团队是个人数字分身的大脑（全景记忆 + 偏好 + 委托）；本 change 在委托状边界内开放受策略白名单与审计约束的 watch.act 最小修复，让主理人团队能处置卡点而不越权。

## 不做

- 不开放任意 shell/文件写/台账 SQL/git merge/共享主树编辑/杀进程/降并发；不自动审批 merge。
- 不把 `watch.act` 授予 steward 之外的岗位；不默认开启 `--act` 或写策略文件。
- 不改变 `watch.observe/report/diagnose/record/escalate` 现有只读语义。