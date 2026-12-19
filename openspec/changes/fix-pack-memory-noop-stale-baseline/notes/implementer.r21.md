# Implementer round r21 — fix-pack-memory-noop-stale-baseline

- at: 2026-12-20 (UTC+8)
- wave: backlog-1797708137855-53yow6
- branch: drive/fix-pack-memory-noop-stale-baseline
- HEAD: 9d43b3bf61ee15aa37b29040b43a0f6498254292 (= origin lane branch head)
- outcome: **no product change needed this round; tasks 1.1–1.5 all `[x]`; acceptance + openspec re-run green. BLOCKED on verification-chain stage 4 (parallel rewrite / main never received the implementation).**

## Re-verified this round

```
node --test scripts/test-pack-memory-noop.mjs
→ ✔ every pre-existing manifest validates identically before and after the wiring
  ✔ memory findings never fire on manifests that declare no memory
  ✔ the battery actually exercises errors (a battery of clean packs proves nothing)
  ✔ declaring memory ADDS findings and removes none
  ✔ an invalid legacy memory_scope is now refused, and that is deliberate
  ℹ tests 5 / pass 5 / fail 0 / skipped 0 (rc=0)

openspec validate fix-pack-memory-noop-stale-baseline --strict
→ Change 'fix-pack-memory-noop-stale-baseline' is valid (rc=0; skip_specs: true)

git status --porcelain -- scripts/test-pack-memory-noop.mjs lib/pack-manifest.js lib/pack-memory.js scripts/unit-shard.mjs openspec/changes/fix-pack-memory-noop-stale-baseline/tasks.md
→ （空；产品代码与本轮 HEAD 字节一致）
```

## BLOCKED — ② verification-chain-must-reach-the-judge（第 4 关 public CI 打不到）

新事实（本轮实测，比 r20 的「main 未合入」更硬）：**main 上根本没有本 change 的实现，连旧版 235 行文件都还是改动前的**。

```
git ls-remote gitee refs/heads/main refs/heads/drive/fix-pack-memory-noop-stale-baseline
→ main 574a43725909d1a0f1ea5cdb97a89ef8879e2b19（本轮期间从 f427ebfa4 → 574a43725 又动了一次）
→ lane 9d43b3bf61ee15aa37b29040b43a0f6498254292

git show gitee/main:scripts/test-pack-memory-noop.mjs | wc -l     → 235（HEAD=356）
git show gitee/main:scripts/test-pack-memory-noop.mjs | grep -c 'ACCEPTED_DRIFT\|matchAll' → 0
git show gitee/main:openspec/changes/fix-pack-memory-noop-stale-baseline/tasks.md → 仍是 `- [ ] 1.1`（HEAD 5 条全 `[x]`）
git log --oneline gitee/main -- scripts/test-pack-memory-noop.mjs        → 最后一次仍非本 change
git log --oneline gitee/main --grep=fix-pack-memory-noop                 → 84385111d / f427ebfa4 / 574a43725 三条「交付」，均只有 notes/*
```

### 成因（代码级，非猜测）

1. 交付 commit 只收「工作区此刻的脏白名单文件」：`scripts/tide-run-backlog.mjs:269`（readDirtyEntries，git status 脏集）、`:776`（planDeliveryCommit）、`:902`（`git add -A -- <pathspec>`）。实现文件在更早的 lane 分支提交里已落盘（`6390810fb` / `392a8a980` / `4df33f736` 改了 `scripts/test-pack-memory-noop.mjs`、`tasks.md`），之后的轮次里它们是干净的 → 不进交付 commit。
2. 交付前滚到 main = 对「单个交付 commit」做 cherry-pick：`lib/delivery-land.js:126`。main 被平行改写（f427ebfa4 的父链替换旧 main，`base`/`Revert base` 事故 86e10f507→34eb9af5f）后，早期含实现的 lane 提交从未出现在新 main 谱系；之后每条 cherry-pick 只带 notes 差异 → main 永远停在旧版 235 行。
3. 现成的「缺失文件探针/抢救工具」对此**恒绿盲区**：`scripts/probe-delivered-files-in-main.mjs` 只判 `git cat-file -e <ref>:<file>` 存在性（文件存在但内容是旧的），`tide-rescue-lane-files.mjs` 同样只挑 `!fileInMain(f)` 的文件 → 本 change 不在其报告里（实测 probe --json 无 `pack-memory-noop` 条目）。
4. verifier 侧同源阻断（最新笔记 `notes/verify-1797708147034.md:9`）：`ci: unknown — pushed base f427ebfa4 cannot stand for judged 9d43b3bf6: pushed base f427ebfa4 is not an ancestor of judged 9d43b3bf6 (parallel rewrite)`。
5. 实施岗侧不能靠「把白名单文件弄脏」绕过：下一交付 commit 的 diff 是相对 lane HEAD（已含实现），cherry-pick 到 main 的旧 235 行 blob 必冲突（delivery-land 会记 conflict 并停）；且实施岗纪律禁止 commit / 合并 main。

### 解除条件（主理人/收编侧动作，实施岗越界不得做）

1. 把 lane 版三个文件写到 main：`git checkout drive/fix-pack-memory-noop-stale-baseline -- scripts/test-pack-memory-noop.mjs openspec/changes/fix-pack-memory-noop-stale-baseline/tasks.md openspec/changes/fix-pack-memory-noop-stale-baseline/proposal.md`（或重置 lane 分支从当前 main 重新落 4df33f736 的改动，使 base↔judged 谱系成立）；
2. 出公开快照并让覆盖 `scripts/test-pack-memory-noop.mjs` 的 CI run 绿；
3. 复跑 `node scripts/tide-regate.mjs bl-fix-pack-memory-noop-stale-baseline --role verifier`。

## Files changed this round

- `openspec/changes/fix-pack-memory-noop-stale-baseline/notes/implementer.r21.md`（本笔记；白名单内）