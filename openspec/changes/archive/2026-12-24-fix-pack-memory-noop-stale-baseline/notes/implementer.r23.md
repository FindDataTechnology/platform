# Implementer round r23 — fix-pack-memory-noop-stale-baseline

- at: 2026-12-20 (UTC+8)
- wave: backlog-1797709864449-zfohjd
- branch: drive/fix-pack-memory-noop-stale-baseline
- HEAD: f6336cba315ef1ae9a2963f5a03b6e91bdd0afc7 (= remote lane head)
- outcome: **no product change needed this round; tasks 1.1–1.5 all `[x]`; acceptance + openspec green locally. BLOCKED on ② verification-chain-must-reach-the-judge (stage 4: public CI judge unreachable).**

## Re-verified this round

```
node --test scripts/test-pack-memory-noop.mjs
→ ﹣ every pre-existing manifest validates identically before and after the wiring (skipped: introducing commit is this export's root)
  ✔ memory findings never fire on manifests that declare no memory
  ﹣ the battery actually exercises errors (skipped)
  ﹣ declaring memory ADDS findings and removes none (skipped)
  ﹣ an invalid legacy memory_scope is now refused, and that is deliberate (skipped)
  ℹ tests 5 / pass 1 / fail 0 / skipped 4 (rc=0)

openspec validate fix-pack-memory-noop-stale-baseline --strict
→ Change 'fix-pack-memory-noop-stale-baseline' is valid（skip_specs INFO，rc=0）

git status --porcelain -- scripts/test-pack-memory-noop.mjs lib/pack-manifest.js lib/pack-memory.js scripts/unit-shard.mjs openspec/changes/fix-pack-memory-noop-stale-baseline/{tasks.md,proposal.md}
→ （空；实现与 HEAD 字节一致，356 行，blob 0ebb431c9d85d46a1b9b54a4f0a8e360d020fd2d）
```

本 worktree 是浅克隆（`HISTORY_DEPTH < 10`），4 条差分测试按设计自跳；不依赖 git 历史的判据
「memory findings never fire on manifests that declare no memory」仍真跑并绿（它正是 CI 导出根形状的判事面）。
全历史形状的同 HEAD 实测见 `notes/verify-20261220-033501.md`（5 pass / 0 fail / 0 skipped）。

## 负例自证（导出根形状，$TMPDIR 草稿树，已删）

`git archive HEAD lib scripts packages package.json` → `git init` 单 root commit →
- 未注入：`tests 5 / pass 1 / fail 0 / skipped 4`，rc=0
- 在 `lib/pack-manifest.js::validatePackManifest` 入口无条件注入
  `fail(errors, "injected schema-axis leak", "memory", "schema_domain_invalid")` →
  `✖ memory findings never fire on manifests that declare no memory`，
  `AssertionError: memory wiring fired on manifests without memory:` 点名 12 个非 memory manifest
  （`minimal pack → schema_domain_invalid` … `guide with three steps → schema_domain_invalid`），
  `tests 5 / pass 0 / fail 1 / skipped 4`，rc=1。恢复后绿。

## BLOCKED — ② verification-chain-must-reach-the-judge（第 4 关 public CI 打不到）

本轮实测（origin/main 已从 020d59542 再动到 `4cda8f146deb778f13817a9efa22b1a3e14426e4`，阻断形态不变）：

```
git rev-parse origin/main → 4cda8f146deb778f13817a9efa22b1a3e14426e4
git show origin/main:scripts/test-pack-memory-noop.mjs | wc -l → 235（HEAD 356）
git show origin/main:scripts/test-pack-memory-noop.mjs | grep -c 'ACCEPTED_DRIFT\|matchAll' → 0
git show origin/main:openspec/changes/fix-pack-memory-noop-stale-baseline/tasks.md | head → 仍 `- [ ] 1.1` `- [ ] 1.2`
git merge-base --is-ancestor HEAD origin/main → rc=1（lane 不在 main 谱系）
gh run list --repo FindDataTechnology/platform --commit f6336cba… --json headSha,conclusion,status,databaseId → []
gh run list --repo FindDataTechnology/platform --branch drive/fix-pack-memory-noop-stale-baseline … → []
gh api repos/FindDataTechnology/platform/contents/scripts/test-pack-memory-noop.mjs --jq '{size,sha}' → {"size":10214,"sha":"084a07ed…"}（改动前 blob）
```

成因与解除条件同 r21/r22（`notes/implementer.r21.md`、`notes/implementer.r22.md`）：
1. 交付 commit 只收工作区此刻的脏白名单文件（`scripts/tide-run-backlog.mjs:269/776/902`），实现在更早的
   lane 提交（`6390810fb` / `392a8a980` / `4df33f736`）已落盘，之后轮次干净 → 不进交付 commit；
2. 交付前滚到 main 是对单 commit 的 cherry-pick（`lib/delivery-land.js:126`），main 被平行改写后
   含实现的 lane 提交从未进入新 main 谱系；
3. 存在性探针只判文件存在（`scripts/probe-delivered-files-in-main.mjs:28` `cat-file -e`），
   本 change 文件在 main 存在但内容是旧 235 行版 → 恒绿盲区；
4. verifier 同源阻断：`ci: unknown / no-run`（`notes/verify-1797709876822.md`）。

实施岗不得越界（禁止 commit、禁止合并 main、只写本 change 命名文件）。解除动作属主理人/收编侧：
把 lane 版 `scripts/test-pack-memory-noop.mjs` + `tasks.md` + `proposal.md` 落到 main
（或从当前 main 重落 `4df33f736`），出公开快照拿到覆盖该文件的绿 CI run，
再复跑 `node scripts/tide-regate.mjs bl-fix-pack-memory-noop-stale-baseline --role verifier`。

## Files changed this round

- openspec/changes/fix-pack-memory-noop-stale-baseline/notes/implementer.r23.md（本笔记；白名单内）