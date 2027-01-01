# facet-resource-footprint — 本机 8GB 机上 FACET/Tide 的进程、连接与磁盘占用收敛

## 为什么

用户 2027-01-01 在 Mac mini M1（8 核 / 8GB / macOS 26.5）上问「为什么有那么多同名
进程、到底哪些是不需要的」。实测基线（`ps -Ao pid,ppid,rss,command` + `df` + `pg_stat_activity`
多次采样）：

| 面 | 实测 | 说明 |
|---|---|---|
| 内存 | 已用 7.5GB/8GB，压缩 3.2–3.6GB，swap 用掉 8.9–9.6GB，空闲 134MB | 8GB 机上任何一处浪费都是致命的 |
| 磁盘 | `/System/Volumes/Data` 98%，可用 4.8–6.5GB | `~/finddata` 107 棵 worktree，单棵 openspec 116MB |
| 一个 ACP 会话 | 3 个进程 / 62–82MB | `facet chat` → `node_modules/.bin/doubao`（node 包装器）→ 真实 Mach-O 二进制 |
| 每个常驻服务 | 2 个进程 | `facet-service.mjs` 包装器 + 真正服务，11 个 plist |
| 连接预算 | 18 槽 ×（1 条 pg-sync + 池 20）= 378 > `max_connections` 300 | 理论必超卖，一半槽位连不上库 |
| 空转轮询 | 18 槽 × 每 5s 一次 = 216 次/分的纯空转库读 | 派发延迟由 CLAIM_TTL/supervisor 拍决定，不靠 5s |

## 结论（先说什么不是问题）

同名进程多**不是**根因：`postgres` 24 个进程属于 3 个孤儿实例（已在上一轮清理）；
`node` 同名是「每个服务 2 个进程 + 每个会话 3 个进程」的结构性重复；
`file_utils_host` 是豆包浏览器拖拽留下的短命辅助进程（自行回收，不动）。
真正的浪费是**三处结构性重复 + 一处超卖 + 一处从未清理的目录复制**。

## 改什么（P0 / P1；P2 明确不做）

1. **P0 会话去 shim**：`server/acp-local-harnesses.js` 的 `INSTALL_PATHS.doubao`
   由单个 shim 路径改为候选列表，优先真实二进制
   `~/Library/Application Support/doubao_cli/app/current/doubao`，shim 留作回退。
   该 shim 是 `scripts/run.cjs`：每次会话多起一个 node 进程、还要做一次更新检查
   RPC，然后 `spawn()` 真实二进制。省 1 进程 + 1 次网络检查/会话。
2. **P0 槽位堆上限**：`tide-slot-supervisor.sh` / `tide-launch.sh` 起 worker 时
   加 `--max-old-space-size=${TIDE_SLOT_HEAP_MB:-256}`。
3. **P0 连接预算**：`lib/tide-pg.js` 的池上限改由 `TIDE_PG_POOL_MAX` 控制（默认 20
   不变），槽位 worker 由启动方给 `2`；`max_connections` 300 → 100。
   预算：18×(1+2)=54 + 现有 36 ≈ 90 < 100。
4. **P0 轮询降频**：`scripts/tide-slot-worker.mjs` 的 `POLL_MS` 默认 5000 → 15000。
5. **P1 服务单进程化**：`facet-service.mjs` 对 `.js/.mjs` 入口改为**同进程接管**
   （重写 `process.argv[1]` 后动态 `import()`，各入口的
   `process.argv[1] === fileURLToPath(import.meta.url)` 守卫因此成立）；
   `.sh` 入口保持 `spawn`，因为 `tide-launch.sh` 会 re-exec 到新 release。
   11 个 plist 无需改动。
6. **P1 worktree 重目录 clone 去重**：新增 `scripts/lib/worktree-clone-dedupe.mjs` +
   `scripts/tide-worktree-dedupe.mjs`。不排除、不共享、不改写：按**目录内容摘要**
   分组后，用 APFS 写时复制把重复副本压成一份实占，每棵树仍持有独立 inode 树。
7. **P1 静默 7 天回收**：`tide-worktree-maintenance.mjs` 增加 `--retire-idle-days N`
   （托管登记表口径，只负责「提出退役」，回收仍过全部闸门）；新增
   `scripts/tide-worktree-idle-retire.mjs` 处理**未托管**的历史 worktree，
   四条硬闸（干净 + HEAD 是 origin/main 祖先 + 静默 ≥7d + 无活进程）全过才
   `git worktree remove`，分支引用保留。

## 不做什么（P2，用户明确拒绝）

- `sq2pg-*` 临时 PG 泄漏的回收；
- 108 个测试库（2.0GB）的 TTL 回收。

## 验收（真实落盘证据）

- `scripts/facet-service.test.mjs` 5/5：新增「只有 js 入口同进程接管」「接管后入口
  认为自己是 main 且拿到 release env」两条。
- 本机 `cloud.finddata.facet-goal-continue` / `facet-broker` 用新包装器重启实测：
  `pgrep -P` 为空（单进程）、broker `/healthz` 200、goal-continue 继续 tick。
- 源码级：`localAcpSpawnSpec("doubao")` 的 `command` = `…/doubao_cli/app/current/doubao`。
- clone 去重实测：107 棵树 `--apply` 零错误，可用空间 4.8Gi → 5.8Gi。
- 静默回收实测：四条闸下**今日 0 棵**符合（82/107 带未收集改动、8 棵未合入 main）
  —— 如实记录，不为了「有数字」去删带产物的树。

## 风险与回退

- `max_connections=100` 需要 PG 重启才生效，已用 `ALTER SYSTEM` 写入
  （`postgresql.auto.conf`），**没有**在 sprint 运行中重启；下次重启自动生效。
- clone 去重若内容不一致会**回滚**（备份阶段目录在 worktree 之外，
  `git status` 前后必须一致）；踩过一次「拿主仓库 working tree 当源、主树与
  worktree 不同 commit」，被该闸门拦下并已 `git checkout` 复原。
- 单进程化对 `.sh` 入口不改行为；`pgrep <releaseDir>` 对包装器进程不再命中，
  释放租约（`~/.facet/runtime/leases/*.json`）是这条路径的守卫。
