# 2026-12-26 实施轮取证（tide-proposer-sweep）

工作树：`/Users/chengsishi/finddata/paas-tide-pump-wt`
基线：gitee main `917731bbc94e6e355afa600967edcf18271b86e5`
（`git rev-parse HEAD` = 917731bbc9；提案轮原始取证见 `round-20261221.md`。）

## 1. 交付物

| 文件 | 说明 |
|---|---|
| `scripts/tide-proposer-gate.mjs` | 纯函数 `proposerRoundDecision`（:107）+ `carrierDirExists`（:129）+ 只读台账 CLI；`TIDE_PROPOSER_FORCE=1` 环境逃生口（:174-179）；`invokedAsScript` realpath 比较（:201） |
| `scripts/test-proposer-gate.mjs` | 17 例：纯判决 + CLI 真读 sqlite 夹具 + 负向对照（:123 / :139）+ 符号链接调用 + 环境逃生口（:193） |
| `scripts/tide-proposer-round.sh` | 回合入口（闸 :42 → 分支 `run round` :46 / `run script` :55 / `skip*` :60） |
| `scripts/tide-launch.sh:306-312` | 提案块改为一行 `maint_run proposer "bash \"$REPO/scripts/tide-proposer-round.sh\" \"$REPO\"" 7200`（:311） |
| `openspec/changes/tide-proposer-sweep/**` | 本 change 契约在本 worktree 的 live 载体（proposal/design/tasks/tasks.yaml/specs/notes） |

## 2. 单测与语法

```
$ cd /Users/chengsishi/finddata/paas-tide-pump-wt
$ node --test scripts/test-proposer-gate.mjs
ℹ tests 17
ℹ suites 0
ℹ pass 17
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 830.53075

$ bash -n scripts/tide-launch.sh && bash -n scripts/tide-proposer-round.sh
（无输出，rc=0）

$ grep -c 'maint_run proposer' scripts/tide-launch.sh
1
```

launcher 里旧的 `--force-redo bl-tide-proposer-sweep` 只留在注释（`scripts/tide-launch.sh:308`），无可执行命令行。

## 3. 判决（真实台账，只读）

PG 活台账（本机 `~/.facet/tide-pg.env` 生效，`isPgBackend()` = true）：

```
$ node scripts/tide-proposer-gate.mjs --repo . --change tide-proposer-sweep --json
{
  "run": false,
  "reason": "no_gaps",
  "mode": null,
  "eventId": 63571,
  "axis": { "gaps": 0, "depthGaps": 10, "storyGaps": 10, "evidenceGaps": 28 },
  "changeId": "tide-proposer-sweep",
  "root": ".",
  "events": 20
}

$ node scripts/tide-proposer-gate.mjs --repo . --change tide-proposer-sweep
skip no_gaps        (rc=0)
```

SQLite 快照（显式 `TIDE_LEDGER_BACKEND=sqlite`，`--db ~/.facet/tide.db`）：

```
$ TIDE_LEDGER_BACKEND=sqlite node scripts/tide-proposer-gate.mjs --repo . \
    --change tide-proposer-sweep --db "$HOME/.facet/tide.db" --json
{ "run": false, "reason": "no_gaps", "mode": null, "eventId": 23507,
  "axis": { "gaps": 0, "depthGaps": 11, "storyGaps": 10, "evidenceGaps": 17 }, … }
```

对照（人工逃生口，载体 live）：

```
$ TIDE_PROPOSER_FORCE=1 node scripts/tide-proposer-gate.mjs --repo . --change tide-proposer-sweep
run round           (rc=0)
```

## 4. 回合入口 skip 分支（夹具台账，不写真实台账）

夹具：临时目录内 sqlite `wave_events` 一条 `drive.proposal_suggestions`
`{"gaps":[],"depthGaps":[{"domain":"bench","depthGap":2}]}`；临时 WT 内放
`scripts/tide-proposer-gate.mjs` 并软链 `lib/`、`node_modules/`：

```
$ TIDE_DB=<fixture>.db bash scripts/tide-proposer-round.sh "$PWD" "$TMP/wt"
[proposer-round] gate: skip no_gaps
[proposer-round] round skipped — gate: skip no_gaps（无缺蓝图领域即不空烧）
round_rc=0
```

## 5. strict 校验

```
$ openspec validate tide-proposer-sweep --strict
Change 'tide-proposer-sweep' is valid
rc=0
```

## 6. 未做（留给下游角色）

- 2.1 审核（tide-reviewer）：逐条对拍 6 个 Scenario。
- 3.1 验证（tide-verifier）：CI 判官绿 + 真机 launcher 下一拍日志 `gate: skip no_gaps`。