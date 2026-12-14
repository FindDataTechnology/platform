# Review — steel-cells-cold-data-to-rustfs

- reviewer: tide-reviewer（只读审查：未改业务代码、未勾任务、未提交、未合并）
- at: 2026-12-13
- baseline: 46269d738ad56bbbce7650e0ffdf1759c1459592（HEAD == 基线，0 commits）
- verdict: pass

## 结论

PASS。全部 13 条 Scenario 在真实/模拟负载上已复核通过，前轮 BLOCK A/B 已修复并回归测试覆盖。

## 逐条对拍：spec delta 13 Scenario ↔ 实现与测试

| Req | Scenario | Test | 实现要点 | 结果 |
|-----|----------|------|----------|------|
| 冷区白名单 | 热 SQLite 即使 mtime 很老也不是候选 | L77 | `COLD_AREAS` 不含 `data/data/`；planner 只扫三冷区 | ✅ |
| 冷区白名单 | 冷区内符号链接不被归档 | L89 | `walkFiles` 标记 `symlink:true`，`planColdFiles` 计入 `skipped` | ✅ |
| 归档落地以 listing 为判据 | 真 RustFS 上归档被 listing 确认 | L177 | `archiveCellColdData` → PUT + `s3ListObjects` 验证 `verified:true` | ✅ |
| 归档落地以 listing 为判据 | PUT 200 但 listing 查不到 | L213 | `verify_failed`，阻断 prune | ✅ |
| 归档落地以 listing 为判据 | 远端不可达不等于没有冷数据 | L196 | `offsite_unavailable`，不伪造空归档 | ✅ |
| 本地删除只删已验证覆盖的精确选集 | 未验证归档阻断删除 | L213 | `pruneLocal` 要求 `verified:true`，否则 `archive_not_verified` | ✅ |
| 本地删除只删已验证覆盖的精确选集 | 窗口 0 什么都不删 | L232 | `days<=0` → `retention_disabled`，不删 | ✅ |
| 本地删除只删已验证覆盖的精确选集 | 只删这次归档覆盖的那批 | L177/L125 | `selection` 精确载荷；`realpath` 包含性守卫 | ✅ |
| 冷读面四态 | 远端连不上时报不可达 | L358 | status 0 → `offsite_unavailable`（非 `absent`） | ✅ |
| 冷读面四态 | 404 是终局 | L358 | 404 → `absent`，不重试 | ✅ |
| 冷读面四态 | 对象存在时字节与校验和可核 | L358 | `present` + `body` + sha256 一致 | ✅ |
| 容量水位闸 | 真实满盘判 over | L296 | freeRatio 0.083 → `over`，触发归档 | ✅ |
| 容量水位闸 | 健康节点不触发 | L296 | freeRatio 0.6 → `ok`，不跑 | ✅ |

## 前轮 BLOCK 项复核（已修复）

### A. 冷区根是 symlink → prune 删掉根外文件（BLOCK）
- **修复点**：`opt/platform/cell-cold-data.js:148` `walkFiles` 先 `lstat(areaRoot)`，symlink 整区拒收并计入 `skipped`；`pruneLocal:335-340` 对 `f.abs` 做 `realpath` 包含性校验（必须位于 `cellRoot` 内）再 `unlink`。
- **回归测试**：L100 "a symlinked cold-area ROOT is refused as a whole, not followed (review BLOCK A)" + L125 "pruneLocal refuses selection entries that resolve outside the archived cell root"。

### B. 不可读目录 → skipped=0、ok:true（BLOCK）
- **修复点**：`walkFiles` 三处 catch（readdir:116、lstat:126、area root lstat:145）均产出哨兵 `{skipped:true}`，`planColdFiles` 累加 `skipped`。
- **回归测试**：L149 "an unreadable subtree counts into skipped, never reads as 'no cold data' (review BLOCK B)"。

## 同轮修正（should-fix 已落地）

1. CLI `--cell` 校验 `/^[0-9a-f]{16}$/`（cli.mjs:57），拒绝路径穿越。
2. CLI `--days` 校验 `Number.isFinite && >=0`（cli.mjs:59），拒绝 NaN/负数。
3. `CELL_COLD_RETENTION_DAYS=""` 视为未设，回退默认 14 天（cell-cold-data.js:56）。
4. CI 车道补齐：`scripts/unit-shard.mjs:133` 登记 `opt/platform`，`node --test scripts/test-unit-shard-coverage.mjs` 8/8 pass；摘掉登记后 fail 1 并点名该测试文件（红路径实证）。

## 真实设施复核证据（可复跑）

1. **单测**：`node --test opt/platform/cell-cold-data.test.mjs` → 23/23 pass。
2. **strict**：`openspec validate steel-cells-cold-data-to-rustfs --strict` → valid，rc=0。
3. **真 RustFS**（platform pod `platform-54464f84b-5gz8p`，仓库 `lib/s3.js` 只读拷入 pod）：
   - `s3ListObjects(prefix="cell-cold-data/drill97079919262/2026-12-12/")` → 200，keys 命中 `20261212T1251Z.tar.gz`，size=85437。
   - 负向对照：`prefix="cell-cold-data/does-not-exist/"` → 200，keys=0（listing 判据有区分度）。
   - `s3GetObject` 该 key → 200、85437B、sha256 `4bbe69cc1e616340e0423665a3ecc3f9054d22d20e22009df7331d84dc63ad42`；`tar -tzf` 3 条真 fixture。
   - `readColdObject`：真 404 → `absent`（不重试）；`http://127.0.0.1:1` → `offsite_unavailable`（status 0）。
4. **真数据**（同 pod）：`planColdFiles` 扫 `/data/cells` → 12 cell、5,003 个 >14d 冷文件、312,989,996 B；`classifyDiskPressure("/data")` → `near`（freeRatio 0.1775；当日 12:41Z 曾 0.083 判 over）。
5. **全链演练**：`tmp/cold-drill/run.mjs` 在 pod 内跑通（Steel session → screenshot → 真 cell 转录+截图+导出 fixture → archive verified → read-back sha256 match → disk pressure 分类）。
6. **进程四约束**：`git rev-list --count <base>..HEAD` = 0；暂存区空；改动文件全部在白名单内（`.facet-acp-sessions.json` 为框架噪声，非实施改动）。

## 限制与说明

- 本会话无 fd-memory MCP（`memory_write_page` 不可用）；台账已落 `tide review-state`（本卡 FINAL STEP）。
- CI 只有基线 `46269d738` 的快照 run；uncommitted change 无 CI，CI 号码不能当本 change 的证据。
- 真端点复核全程只读：pod 内只写 `/tmp` 临时文件（已删），bucket 只做 GET/ListObjectsV2。
- 调度未接线（CronJob 留给部署面）、镜像未含 `/app/opt`（部署面解决）、`readColdObject` 大对象缓冲（should-fix 6，不阻断合并）。

## 交付物

- `verdict: pass` 已写入 `tide review-state`（exit 0）。
- `notes/review.md` 本页为审查留痕，供主理人复盘。