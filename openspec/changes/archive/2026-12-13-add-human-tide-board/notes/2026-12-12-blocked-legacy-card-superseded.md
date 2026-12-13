# BLOCKED — bl-add-human-tide-board（legacy 卡，已被 plan 波取代）

- verdict: **BLOCKED**（不实现、不勾选、不提交）
- by: backlog-claude, wave `backlog-1797072409125-kapg44`, attempt 1
- at: 2026-12-12T11:25Z
- 对应约束：② verification-chain-must-reach-the-judge（本卡的判据与交付面都到不了真正的判定环；夹带跨卡冲突事实）

## 事实（可复跑）

1. **本卡基线早于 change 载体。** `task_ledger.bl-add-human-tide-board.base_sha = 39434bb52`，
   而 `git cat-file -e 39434bb52:openspec/changes/add-human-tide-board/tasks.yaml` → 不存在；
   载体由 `a4471cda4`（父提交正是 39434bb52）加入。派发时 worktree 尚未 ff，驱动走了
   legacy 单卡路径（`scripts/tide-run-backlog.mjs:1729` 无 tasks.yaml → one card + ticks 验收）。

2. **白名单是解析 verifier notes 的错误文本得来的幽灵路径。**
   卡片 `file_whitelist = ["ADDED/MODIFIED/REMOVED/", "openspec/changes/add-human-tide-board/"]`。
   `whitelistFor` 会 walk change 目录下全部 `.md`（`scripts/tide-run-backlog.mjs:2093-2101`），
   对 list-item 行跑 `DIR_RE`（:2129, :2156）。复现：
   `notes/verify-1797071924488.md:11`（连同 1981849 / 2221179）含
   `(## ADDED/MODIFIED/REMOVED/RENAMED Requirements)` → 抽出 `ADDED/MODIFIED/REMOVED/`。
   该目录不存在（`ls` → No such file or directory）。

3. **change 自己的实现文件一个都不在白名单内。** 用 `server/tide-convergence.js::fileInWhitelist`
   逐条判 `tasks.yaml` 1.1/2.1 的 17 个文件 → 全部 OUT（如 `facet/tide-human-board.js`、
   `facet/tide-intervention-routes.js`、`facet/web/src/HumanBoardView.tsx`）。
   交付提交按卡片台账白名单过滤（`scripts/tide-run-backlog.mjs:3034-3038`；越界即
   `planDeliveryCommit` :532 `outside_whitelist`），所以就算写完全部代码，commit 里也只会剩
   change 目录的文档——交付到不了分支。

4. **本卡的验收（ticks）被 change 自己宣告为非判据。** `tasks.md:3`：
   「机器判据在 `tasks.yaml`；勾选不是交付判据，gate 才是。」本卡 `acceptance` 只有
   `ticks → tasks.md 含 "- [x]"`，与 tasks.yaml 的 9 条实现判据（projections-unit-green 等）无关。
   当前 `tasks.md` 中 `- [x]` 计数 = 0，且本轮没有完成任何 task，不能勾。

5. **正确的重派已经存在并在跑。** 新波 `backlog-1797074168057-k056hm` 的
   `bl-add-human-tide-board--1.1`：status=running，lease_owner=`backlog-doubao`，
   heartbeat 2026-12-12T11:22:58Z（检查时 2 秒前），白名单为 tasks.yaml 的 6 个真实文件。
   **同一 worktree** 里已有它的在途改动：`facet/tide-human-board.js`（新）、
   `facet/tide-overview-routes.js`、`lib/wave-ledger.js`、`scripts/tide.mjs`（改）、
   `scripts/probe-human-board.mjs`（新）。此时再动这些文件＝覆盖并行 worker
   （AGENTS.md「多会话并发写同仓」；persona ⑤ 不改共享工作树）。

6. **本轮已判超时，本卡所在波已关。** `task.settled` 11:06:49.897Z reason=incomplete
   (turn_timeout)；`task.wave_forced_closed` 11:06:55.595Z。卡现为 ready、无 lease。

## 本回合跑过的验收命令

```
$ openspec validate add-human-tide-board --strict
Change 'add-human-tide-board' is valid            rc=0

$ node scripts/tide-regate.mjs bl-add-human-tide-board --role verifier   # 最近一次留痕
verdict: block — acceptance: fail（1 item: ticks）; ci: unknown（无 39434bb52 的 CI run）; openspec: pass
```

## 未做（有意）

- 未改任何实现文件（白名单外，且与 1.1 在跑 worker 冲突）。
- 未勾 `tasks.md`（无实际完成项，勾即假绿）。
- 未 `git add` / commit。

## 请求调度岗处置

1. 把本 legacy 卡 `bl-add-human-tide-board` 判为 **superseded** 并关闭，避免它再被反复 re-offer
   （已试跑一轮超时；判据永远到不了 tasks.yaml 的实现判据）。
2. 由 `backlog-1797074168057-k056hm` 的 1.1 / 2.1 / 3.1 / 4.1 / merge 卡承载本 change。
3. 若确需重派本卡，必须从含 tasks.yaml 的树派成 plan 分卡（per-task 白名单），不要 legacy 单卡。
