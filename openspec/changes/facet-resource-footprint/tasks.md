# tasks — facet-resource-footprint

## P0（用户批准全做）

- [x] 1. `server/acp-local-harnesses.js`：`INSTALL_PATHS.doubao` → 候选列表 +
  `firstExisting`；优先 `doubao_cli/app/current/doubao`，npm shim 回退。
  - 证据：源码级 `localAcpSpawnSpec("doubao").command` 指向 Mach-O 二进制。
- [x] 2. 槽位 worker 加 `--max-old-space-size`（默认 256，可 `TIDE_SLOT_HEAP_MB` 覆盖）：
  `scripts/tide-slot-supervisor.sh`、`scripts/tide-launch.sh` 两处起动点。
- [x] 3. 连接预算：`lib/tide-pg.js` 池上限读 `TIDE_PG_POOL_MAX`（默认 20），
  槽位起动处给 `2`；`ALTER SYSTEM SET max_connections = 100`（写入 auto.conf，
  重启生效，未在 sprint 中重启）。
- [x] 4. `scripts/tide-slot-worker.mjs`：`POLL_MS` 默认 5000 → 15000。

## P1（用户批准全做）

- [x] 5. `scripts/facet-service.mjs`：`.js/.mjs` 入口同进程接管（argv[1] 重写 +
  动态 `import()`）；`.sh` 保留 `spawn`（re-exec 语义）。
  - `scripts/facet-service.test.mjs` 补 2 条用例，5/5 通过。
  - 真机：goal-continue、broker 重启后单进程、健康。
  - 注意：`facet/cli/dist/` 是 gitignored 构建产物，dist 由 `npm run prepack`
    （CI / release 打包）重建，本工作树缺完整 node_modules 未重建 —— 发布时自动带上。
- [x] 6. worktree 重目录 clone 去重：新增 `scripts/lib/worktree-clone-dedupe.mjs`、
  `scripts/tide-worktree-dedupe.mjs`（默认 `openspec/specs`、`openspec/changes/archive`；
  `TIDE_WORKTREE_DEDUPE_DIRS` 可覆盖）。
  - 真机 `--apply`：107 棵零错误，可用空间 4.8Gi → 5.8Gi。
- [x] 7. 静默 7 天回收：
  - `scripts/tide-worktree-maintenance.mjs` 新增 `--retire-idle-days N`（默认 7）+
    `idleRetireCandidates`（托管登记表口径，只提出退役）。
  - 新增 `scripts/tide-worktree-idle-retire.mjs`：未托管历史树的四条硬闸回收。
  - 真机结论：今日 **0 棵**符合（82/107 脏、8 棵未合入 main、3 棵被活进程占用）。

## P2（明确不做）

- [ ] ~~8. `sq2pg-*` 临时 PG 泄漏回收~~（用户拒绝）
- [ ] ~~9. 108 个测试库（2.0GB）TTL 回收~~（用户拒绝）

## 待办（不在本 change 范围）

- PG 重启时机：`max_connections=100` 在下次重启生效；重启前建议先确认无 sprint 在跑。
- 82 棵带未收集改动的 worktree：需要「归档到 wip 分支」路径（`reclaimDecision`
  的 archive 分支已被退役）才能回收，属于独立决策，不在本次。
