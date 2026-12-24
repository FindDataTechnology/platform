# Implementer round r48 — fix-pack-memory-noop-stale-baseline

- at: 2026-12-20 (UTC+8)
- wave: backlog-1797759726838-4xmtj4
- branch: drive/fix-pack-memory-noop-stale-baseline
- baseline / HEAD: adfdaa146f77c9be9d607316085391f63a2d2610（worktree HEAD == 基线；gitee lane head 同 sha）
- feature blob: scripts/test-pack-memory-noop.mjs `5d2ba216134d491ac7eef63bc7741dfecf027134`（409 行，worktree == HEAD）
- tasks.md: 7 `[x]` / 0 `[ ]`（全部代码面既有完成，本轮零产品/测试面改动，仅新增本记录）

## 本轮复验（本 worktree 实跑）

```
$ node --test scripts/test-pack-memory-noop.mjs
✔ memory findings never fire on manifests that declare no memory
﹣ 4 条差分自跳过：the introducing commit is this export's root (no parent)
ℹ tests 5 / pass 1 / fail 0 / skipped 4   (rc=0)

$ openspec validate fix-pack-memory-noop-stale-baseline --strict
Change 'fix-pack-memory-noop-stale-baseline' is valid  (skip_specs INFO, rc=0)

$ node scripts/check-no-workspace-absolute.mjs
check-no-workspace-absolute: OK — 0 new finding(s) (baseline 306), 10 documented exemption(s)   (rc=0)
```

红绿对照（$TMPDIR 导出根草稿树 `pm-redgreen-*`，单 root commit，已删 CLEANED=yes）：
- 干净：`tests 5 / pass 1 / fail 0 / skipped 4`，rc=0
- 突变（validatePackManifest 入口 `fail(errors, "injected memory leak", "agents", "store_home_addressed")`）：
  红 rc=1，点名 `memory wiring fired on manifests without memory: minimal pack → store_home_addressed` 等
- 恢复后回绿 `1 pass / 4 skipped`，rc=0

## BLOCKED — ② verification-chain-must-reach-the-judge（第 4 关，本轮实测仍无 CI 证据）

```
$ gh run list -R FindDataTechnology/platform --branch drive/fix-pack-memory-noop-stale-baseline --limit 5 --json databaseId,headSha,status,conclusion
[]
$ gh run list -R FindDataTechnology/platform --commit adfdaa146f77c9be9d607316085391f63a2d2610 --limit 5 --json databaseId,headSha,status,conclusion
[]
$ gh api repos/FindDataTechnology/platform/contents/scripts/test-pack-memory-noop.mjs --jq '[.sha,.size]'
["084a07ed9e7b2191efc361cfdc95b38b6f2b790f",10214]   # 235 行 pre-change 旧文件
$ git ls-remote github refs/heads/main refs/heads/drive/fix-pack-memory-noop-stale-baseline
e18a32ff0ad972dad3d2a85230740abb06dcd4e0	refs/heads/main   # 无 lane 分支
$ git ls-remote origin refs/heads/main refs/heads/drive/fix-pack-memory-noop-stale-baseline
adfdaa146f77c9be9d607316085391f63a2d2610	refs/heads/drive/fix-pack-memory-noop-stale-baseline
cf76c77046b8047ced6c1225be7372e5caa530f4	refs/heads/main
```

公开 main 最新 CI run 50606534616（e18a32ff）completed/success，但它判的是 235 行旧 blob
`084a07ed`，不是交付 blob `5d2ba216`。判事的那一环 = 公开仓 CI `unit (shard N/8)` 仍从未读过
blob `5d2ba216`（409 行）。

实施岗不能自解的原因：
1. 纪律规定永不合并 main，只推分支；把私有 lane 树直接推到公开仓是 2026-11-14 事故原形
   （docs/incident-2026-11-14-private-tree-pushed-to-public-mirror.md，5812 个内部文件泄露）。
2. 合法公开面路径只有 `gitee main → make-public-snapshot → publish-ci-mirror`，属主理人合并
   + 快照发布职责。

解除条件（属主理人/主窗）：
1. 主理人把 lane（含 `scripts/test-pack-memory-noop.mjs` blob `5d2ba216`、proposal.md、tasks.md）
   合到 gitee main；走 `make-public-snapshot.mjs` + `publish-ci-mirror.mjs` 发公开快照；
2. 给出含该 blob 的 `unit (shard N/8)` 绿 CI run id + 日志行（期望该文件 `1 pass / 4 skipped`）；
3. 复跑 `node scripts/tide-regate.mjs bl-fix-pack-memory-noop-stale-baseline --role verifier`。

## 报数槽位

- changes_done: 1.1–1.7（代码面既有完成，本轮未改；仅新增本记录文件）
- branch: drive/fix-pack-memory-noop-stale-baseline
- blocker: ② verification-chain-must-reach-the-judge（CI 面零证据；解除条件见上）