# 任务：snapshot-lineage-second-source

- [x] 1.1 check-snapshot-base-lineage 多源回落（pod → 快照提交 → ArgoCD），detail 标来源 — **verify**: pod 不可达 fixture + 三源全无 fixture

  **验证（2026-12-14，本 worktree `drive/snapshot-lineage-second-source` @ `0a71b12d2`）**：

  - `node --test openspec/changes/snapshot-lineage-second-source/test-lineage-fallback.mjs`
    → `# tests 7 / # pass 7 / # fail 0`。三条 CLI 臂都真 spawn（真 git、真判据、真退出码）：
    A 仅 pod 不可达 → exit 0 且 detail `source=snapshot-commit`；
    B 三源皆无 → exit 2 且 stderr `三源都取不到`（判不出不是通过）；
    C ①/② 都断、③ ArgoCD `status.summary.images` 的 `platform:sha-*` 兜住 → exit 0 且 `source=argocd`。
  - `node scripts/check-snapshot-base-lineage.mjs --self-test`
    → 六臂全 ✓，含新增两臂：`pod 不可达→快照提交源 ✓ (source=snapshot-commit)`、`三源全无→判不出 ✓`，exit 0。
  - 真数据（不是造的）：`https://api.github.com/repos/FindDataTechnology/platform/commits?per_page=20`
    （2026-12-14 实取）→ `baseFromSnapshotCommits(...)` = `{base:"0a71b12d2", snapshotSha:"07e934d94…"}`，
    与最新快照注释 `snapshot: paas gitee/main 0a71b12d2` 一致。
  - 本机无 kubectl/gh 实跑 `node scripts/check-snapshot-base-lineage.mjs --deployed-from-pod platform --candidate HEAD`
    → `在役基线 ed93b62da ← source=snapshot-commit（本地 refs/remotes/github/main …）`、`lineage ✓`、exit 0
    （F5 的故障形态：pod 读不到仍判得出）。
  - 红绿对照：把脚本换回 `HEAD` 版跑同一测试 → `# tests 1 / # fail 1`
    （`does not provide an export named 'baseFromSnapshotCommits'`）；换回实现 → 7/7 pass。
  - `node scripts/lint-changed.mjs` → `Checked 3 files … No fixes applied`（exit 0）；
    `node scripts/test-unit-shard-coverage.mjs` → 8/8 pass（openspec 夹具不落单测车道外）。
  - `openspec validate snapshot-lineage-second-source --strict` → `Change 'snapshot-lineage-second-source' is valid`
    （`skip_specs: true`，零 delta 可接受）。
