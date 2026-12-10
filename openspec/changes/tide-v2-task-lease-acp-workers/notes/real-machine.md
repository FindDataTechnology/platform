# 真机对照与回滚验收（⑦）

日期：2026-12-08（Asia/Shanghai）
仓库：`/Users/chengsishi/finddata/paas-tide`，分支 `integrate/tide`，本轮 HEAD `88a42ad45`。
真实 runner：本机 `claude-code-acp` 0.16.2（Claude Agent SDK 的 ACP 入口），Claude Code CLI 2.1.325；模型端点由本机 `~/.claude/settings.json` 的 `env` 提供（脚本只传递、不落盘、不打印密钥）。
任务：`t-real-1`，同一条 prompt，同一 cwd（临时目录），先手跑一次，再经 `registerTideCard → offerTask → dispatchTask → AcpTaskRunner` 跑一次。

## 命令

```bash
cd /Users/chengsishi/finddata/paas-tide
node scripts/test-tide-real-runner.mjs
```

前置：`/tmp/tide-acp/node_modules/.bin/claude-code-acp` 可执行（`npm install @zed-industries/claude-code-acp@0.16.2`）。脚本不接受假 agent；ACP 进程真实启动、真实 `session/prompt`。

## 真实输出（2026-12-08 17:47 左右，完整 JSON）

```json
{
  "ok": true,
  "dir": "/var/folders/rp/2v4sddsn10vg4z9sljcz87sh0000gn/T/tide-real-AEP56a",
  "db": "/var/folders/rp/2v4sddsn10vg4z9sljcz87sh0000gn/T/tide-real-AEP56a/fleets.db",
  "waveId": "w-real-1796723208101",
  "manual": {
    "token": "TIDE-ECHO-OK-42",
    "text": "TIDE-ECHO-OK-42",
    "usage": null
  },
  "tide": {
    "ok": true,
    "status": "done",
    "attempt": 1,
    "token": "TIDE-ECHO-OK-42",
    "text": "TIDE-ECHO-OK-42",
    "openSessionsAfterRun": []
  },
  "duplicate": {
    "winner": { "attempt": 1, "status": "done" },
    "loser": {
      "stage": "claim",
      "code": "busy",
      "constraint": "SQLITE_CONSTRAINT_UNIQUE",
      "holder": {
        "agent": "tide-race-a",
        "role": "worker",
        "attempt": 1,
        "claimId": 2,
        "startedAt": 1796723270078,
        "leaseExpiresAt": 1796723360078
      }
    },
    "runnerCalls": 1,
    "finalStatus": "done"
  },
  "stale": {
    "attempt1": 1,
    "reaped": [{
      "claim": {
        "claimId": 3,
        "taskId": "t-stale-1",
        "attempt": 1,
        "agent": "tide-stale-a",
        "status": "closed",
        "closeReason": "lease_expired",
        "startedAt": 1796719670083,
        "leaseExpiresAt": 1796719760083,
        "closedAt": 1796723271094
      },
      "taskId": "t-stale-1",
      "attempt": 1
    }],
    "statusAfterReap": "ready",
    "attempt2": 2,
    "events": [
      "task.created", "task.transition", "task.transition", "task.claimed",
      "task.transition", "lease.expired", "task.transition", "task.transition",
      "task.claimed"
    ]
  }
}
```

## 7.1 单任务对照差异

| 维度 | 手跑（`adapter.turn`） | tide 派发（`dispatchTask` + `AcpTaskRunner`） | 差异 |
|---|---|---|---|
| 输出 token | `TIDE-ECHO-OK-42` | `TIDE-ECHO-OK-42` | 无 |
| 退出判定 | turn 正常返回 | `ok=true`，task `status=done` | 无 |
| attempt | 不适用（手跑无台账） | `1` | 不适用 |
| session 释放 | `releaseSession` 后停止 adapter | `openSessionsAfterRun=[]`，finally 已排空 | 无泄漏 |

结论：同一任务两条路径结果一致，差异为空。`AcpTaskRunner.runTask` 的 finally 在真实 ACP 上确实删掉了 session（adapter 返回空列表）。

## 7.2 重复派发

两个不同 agent（`tide-race-a` / `tide-race-b`）并发 `dispatchTask` 同一 `t-dup-1`：
- 一胜一败；败者 `stage=claim`、`code=busy`、`constraint=SQLITE_CONSTRAINT_UNIQUE`，holder 指向胜者 claim；
- `runnerCalls=1`：败者没有进入 runner；
- 最终 task `status=done`，`active` claim 最多一条（partial unique index 在存储层仲裁）。

## 7.3 过期回收后重派

`claim1` 在 1 小时前的时钟领取 → `reapStaleTasks` 把 claim 单向关闭为 `lease_expired`、task 回 `ready` → 重新 `offerTask` → `claim2` 成功，`attempt=2`。事件序列含 `lease.expired` 与第二次 `task.claimed`。

## 7.4 回滚演练

```bash
cd /Users/chengsishi/finddata/paas-tide
node scripts/test-tide-ledger-rollback.mjs
```

真实输出（节选）：

```json
{
  "ok": true,
  "forward":  { "wave_ledger": 1, "wave_clusters": 1, "wave_claims": 0, "task_ledger": 0, "task_claims": 0, "task_events": 0 },
  "rolledBack": { "wave_ledger": 1, "wave_clusters": 1, "wave_claims": 1, "task_ledger": 0, "task_claims": 0, "task_events": 0 },
  "reapplied": { "wave_ledger": 1, "wave_clusters": 1, "wave_claims": 1, "task_ledger": 1, "task_claims": 0, "task_events": 1 },
  "waveRowIntact": true
}
```

- `TIDE_TASK_LEDGER_DISABLED=1` 时 task API 抛 `TIDE_TASK_LEDGER_DISABLED`，不写新表；
- 同开关下旧路径 `claimCluster` / `releaseCluster` 成功，写的是 `wave_claims`（旧表 +1，`task_claims` 仍 0）；
- 直接 `DROP` 三张新表后旧 wave 行仍可读；重新打开默认模式，新表空表重建、旧数据不动。

## 环境选型说明

- `agent-runner-c` pod（`agent-runner-c-859cd676fc-pkmjd`）是生产镜像，不含本分支代码，且容器内无 `claude-code-acp` / `ANTHROPIC_API_KEY`；不能拿它跑本分支对照。
- 本机 `dsh headless` 缺 `DEEPSEEK_API_KEY`（`MISSING_CREDENTIAL: llm-deepseek`），无法作为对照 runner。
- 因此使用本机真实 `claude-code-acp`（Claude Agent SDK ACP）+ 本机 Claude 凭据；它不是假 agent，session/prompt 走真实模型。选型偏差已记录，未用 fake 结果冒充真机。
