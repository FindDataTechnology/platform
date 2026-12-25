# Design: steward-watch-act

## 授权模型（三重门）

1. **能力门**：只有持有 `watch.act` 的岗位可执行；能力矩阵里仅 `steward` 持有。
2. **策略门**：`~/.facet/data/steward-duty/act-policy.json`（`STEWARD_ACT_POLICY_PATH` 覆盖）显式开启 `mode:"act"` 并把动作类型列入 `allowedActions`；文件缺失/坏 JSON/未知 schema → `mode:"advise"`。
3. **运行门**：调用方显式传 `--act`（`runStewardDutyRound({act:true})`）；未传时一律不执行写动作。

任何一门不满足 → 只把 `escalate.suggestedAction` 写入报告并升级，不调用外部命令。

## 策略文件

```json
{
  "schema": "steward-act-policy/1",
  "mode": "act",
  "allowedActions": ["tide-requeue", "tide-pool-resume"],
  "deniedActions": [],
  "maxActionsPerRound": 2
}
```

`mode` 枚举 `advise|dry-run|act`；`deniedActions` 优先于 `allowedActions`；`maxActionsPerRound` 默认 1、上限 5。

## 动作目录（闭集，`execFile("tide", argv)` 无 shell）

| type | argv | target 规则 |
| --- | --- | --- |
| `tide-requeue` | `["requeue", target, "--reason", reason, "--json"]` | taskId `^[A-Za-z0-9._:-]+$`，长度 ≤ 128 |
| `tide-pool-resume` | `["pool", "resume", target, "--json"]` | changeId `^[a-z0-9][a-z0-9-]*$`，长度 ≤ 96 |
| `tide-pool-promote` | `["pool", "promote", target, "--json"]` | taskId 同上 |

`reason` 清洗到单行、≤ 200 字符；不允许出现在 argv 之外的任何参数。硬编码拒绝清单（即使策略文件写了也拒绝）：`psql`/`sql`/`git-merge`/`pool-pause`/`pool-drain`/`cancel`/`kill`/`sudo`/`edit-file`；任何 `target` 不符合对应正则（含空白、`;`、`|`、`$`、反引号、`/`、`..`）直接 deny。

## 判定与审计

`decideWatchAction({action, policy, actor, state})` 返回：

- `{decision:"deny", reason}`：策略未开启、不在白名单、在拒绝表、actor 无 `watch.act`、target 非法、已超 `maxActionsPerRound`。
- `{decision:"advise", reason}`：`mode:"advise"`（缺省）。
- `{decision:"dry-run", argv}`：`mode:"dry-run"`，记录将执行的 argv 但不调用 exec。
- `{decision:"execute", argv}`：`mode:"act"` 且全部通过。

`executeWatchAction` 对 `execute` 调用注入的 `exec(file, argv, {timeoutMs})`（默认 `execFileSync("tide", argv, {timeout: 15000})`），返回 `{action,type,target,argv,decision,ok,exitCode,stderr?,at}`；异常/超时/非 0 退出都记 `ok:false`，不抛出。

## 报告接线

`steward-duty-report/1` 新增可选 `watchAct`：

```json
{
  "enabled": true,
  "mode": "act",
  "decisions": [{ "type": "tide-requeue", "target": "abc123", "decision": "execute", "reason": "allowed" }],
  "executed": [{ "type": "tide-requeue", "target": "abc123", "argv": ["requeue","abc123","--reason","...","--json"], "ok": true, "exitCode": 0, "at": "..." }]
}
```

- `--act` 关闭：`watchAct = {enabled:false, mode:<policy.mode>, decisions:[], executed:[]}` 或省略 `executed`；不读策略也可。
- 仅当报告契约通过且 `status="issue"` 且 `escalate.suggestedAction` 存在时进入判定；`healthy`/`unknown`/契约失败不执行。
- `validateDutyOutput` 对可选 `escalate.suggestedAction` 校验 `type` 为非空字符串、`target` 为非空字符串、`reason` 为非空字符串；形状不对算契约失败（退出 1），不静默忽略。

## 能力矩阵更新

`packs/facet-steward-team/manifest.json` 与 `docs/fleet-templates/facet-steward-team.seed.json`：`steward` 的 `serving.card.skills` 追加 `watch.act`；其他四岗不变。`test/steward-team-duty.test.mjs` 的“首版不得有 watch.act”断言改为“仅 steward 持有 watch.act，其余岗位不持有”。

## 安全边界自证（测试）

- 注入 `exec` 断言调用次数：advise/无策略/未传 `--act` 时为 0。
- argv 中不出现 `shell:true`；target 注入例（`"abc; rm -rf /"`、`"$(whoami)"`、`"../../etc"`）全部 deny 且 exec 0 次。
- 非 steward actor（planner）→ deny。
- 同轮超过 `maxActionsPerRound` 的后续动作 → deny 并留 reason。
- 策略文件写 `allowedActions:["psql"]` 仍被硬编码拒绝表/闭集拦下。