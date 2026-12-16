# steward merge — BLOCKED (no-admit)

- repo: /Users/chengsishi/finddata/paas-tide-drive-gate-snapshot--wt
- branch: drive/gate-snapshot-
- merged: (blocked — no merge performed)
- date: 2026-12-15
- round: 3 (re-run of the exact merge script; gate re-refused)

## 本轮真实输出（合并脚本 1/8 段，exit 4）

```
ok: false
missing:
  - bl-gate-snapshot-pin-discipline--2.1:gate   (unknown, ciOnlyUnknown=true)
  - bl-gate-snapshot-pin-discipline--2.2:gate   (unknown, ciOnlyUnknown=true)
  - bl-gate-snapshot-pin-discipline--2.3:gate   (unknown, ciOnlyUnknown=true)
  - review                                       (空)
  - bl-gate-snapshot-pin-discipline--3.1:verify  (block, gate=unknown)
evidence.implement:
  2.1/2.2/2.3 = ready/gate unknown (ciOnlyUnknown=true)
  1.1 = done/gate pass
evidence.verify: 3.1 = block/gate unknown
STOP(no-admit)
```

## 结论

admit 门再次拒绝（exit 4），合并未执行。own-row 例外不适用——缺的不止本卡 review 行（2.1/2.2/2.3 + 3.1 也缺）。主理人不越门开合。

## 缺段（admit missing 数组）

| 段 | 状态 | 含义 |
|---|---|---|
| `2.1:gate` | unknown, ciOnlyUnknown=true | CI 无 run 或未回写 |
| `2.2:gate` | unknown, ciOnlyUnknown=true | CI 无 run 或未回写 |
| `2.3:gate` | unknown, ciOnlyUnknown=true | CI 无 run 或未回写 |
| `review` | 空 | 本卡 review 行未填 |
| `3.1:verify` | block, gate=unknown | verify 卡 block |

## 已过门

- `1.1:gate` — pass

## 解除条件

1. **2.1 / 2.2 / 2.3**：拿到真实 CI 结论回写 gate（`ciOnlyUnknown=true` 说明门在等 CI，无 run 或未回写）。
2. **3.1 verify**：重跑 verify 出 pass 行。当前 verdict=block 且 gate=unknown，需调度岗重新放行。
3. **review**：本卡 review 行由合并完成后填写，非前置条件。
4. 以上全部消除后重跑本合并脚本（无需 own-row 前缀）。

## 2026-12-16 续跑轮复跑确认

复跑 admit（本卡续跑轮，无 own-row 例外），结论与上轮一致，rc=1，missing 完全相同：

```json
{"ok": false,
 "missing": ["bl-gate-snapshot-pin-discipline--2.1:gate",
             "bl-gate-snapshot-pin-discipline--2.2:gate",
             "bl-gate-snapshot-pin-discipline--2.3:gate",
             "review",
             "bl-gate-snapshot-pin-discipline--3.1:verify"],
 "evidence": {"implement": [
   {"taskId": "bl-gate-snapshot-pin-discipline--2.1", "status": "ready", "gate": "unknown", "ciOnlyUnknown": true},
   {"taskId": "bl-gate-snapshot-pin-discipline--2.2", "status": "ready", "gate": "unknown", "ciOnlyUnknown": true},
   {"taskId": "bl-gate-snapshot-pin-discipline--2.3", "status": "ready", "gate": "unknown", "ciOnlyUnknown": true},
   {"taskId": "bl-gate-snapshot-pin-discipline--1.1", "status": "done", "gate": "pass"}],
   "review": [],
   "verify": [{"taskId": "bl-gate-snapshot-pin-discipline--3.1", "verdict": "block", "gate": "unknown", "envGatedPending": false}]}}
```

无变化即无可合段：2.1/2.2/2.3 三个 gate 仍 `ciOnlyUnknown=true`（CI 从未回写），3.1 verify 仍 block。合并仍不开，own-row 例外仍不适用。

## 复跑命令

```sh
node /Users/chengsishi/finddata/paas-tide-drive-gate-snapshot--wt/scripts/tide.mjs \
  admit --change gate-snapshot-pin-discipline --json --db /Users/chengsishi/.facet/tide.db
```

rc=0 时执行原合并脚本。

## 2026-12-16 第 4 轮（own-row 例外已适用，卡在 2/8 worktree 清洁闸）

本轮 admit 前进：missing 只剩本卡自己的 `review` 行；implement 四卡全部 done/pass，verify 3.1 verdict 已由 block 转 pass：

```json
{"ok": false,
 "changeId": "gate-snapshot-pin-discipline",
 "missing": ["review"],
 "evidence": {"implement": [
   {"taskId": "bl-gate-snapshot-pin-discipline--2.1", "status": "done", "gate": "pass"},
   {"taskId": "bl-gate-snapshot-pin-discipline--2.2", "status": "done", "gate": "pass"},
   {"taskId": "bl-gate-snapshot-pin-discipline--2.3", "status": "done", "gate": "pass"},
   {"taskId": "bl-gate-snapshot-pin-discipline--1.1", "status": "done", "gate": "pass"}],
   "review": [],
   "verify": [{"taskId": "bl-gate-snapshot-pin-discipline--3.1", "verdict": "pass", "gate": "unknown", "envGatedPending": false}]}}
```

按任务书的 own-row 例外，以 `STEWARD_ALLOW_OWN_ROW=1` 重跑同一合并脚本：1/8 过（admit 非 0 按例外声明继续），2/8 worktree 清洁闸停，exit 3：

```
STOP(pre_existing_dirt): 未提交改动不是本回合的清理对象
```

脏树实测（`git status --porcelain | wc -l` → 574 条）：

| 状态 | 条数 | 归属 |
|---|---|---|
| `A `（暂存新增） | 245 | 其它在途 change 的交付面 / archive notes |
| `R `（暂存重命名） | 243 | 其它 change 的 archive 迁移 |
| `??`（未跟踪） | 70 | 含本 change 的 notes/verify-*.md，其余属它人 |
| `M ` / ` M` | 9 / 8 | 含 .github/workflows/ci.yml、.facet-acp-sessions.json 等 |

本轮 HEAD = 基线 501b07aee，分支 `drive/gate-snapshot-`。脚本第 3 步 `git merge --no-ff drive/gate-snapshot-` 在当前检出上是自合并，真正剩余路径是 4/8 strict → 5/8 notes → 6/8 backup+archive → 7/8 push；全部被 2/8 脏树闸挡在前面。

主理人硬规则：不 `git add -A`、不 `git reset --hard`、只允许本 change 点名的文件随合并走 —— 这 574 条不是本卡能清的，故本轮不开合并、不改脚本、不伪造通过。

## 解除条件（满足任一即可重跑原合并脚本）

1. **本工作树被其它 change 的暂存/未跟踪件清干净**（对应岗位提交或另存其交付面），使 `git status --porcelain` 为空。
2. **为本次合并单独准备一个干净检出**（同一分支 `drive/gate-snapshot-`），在干净树里跑原脚本。
3. 调度岗确认 245 `A ` / 243 `R ` 属已完成的其它交付面后先行收编提交，再重跑。

复跑命令：原合并脚本本体（admit 已只剩本卡 review 行，可带 `STEWARD_ALLOW_OWN_ROW=1`；干净树就位后无需例外前缀）。