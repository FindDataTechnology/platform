# Tasks

> **开工前置**：记录基线 `git log -1 --format=%H -- server/routes/fleets.js server/routes/fleets-db.js`。
> 若开工后这两个文件的 HEAD 又动过，必须 rebase 并**重跑全部对拍**（对拍夹具的数据也需重新存档）。

## 1. 对拍基建（先建，再拆）

- [x] 1.1 `scripts/capture-fleet-surface.mjs`（新增，实际文件名）：驱动进程内真 server，对三支夹具舰队（多出边 / 目标已失效 / 空舰队）抓 9 个端点（3 个 GET + 2 个 PATCH + 2 个拒绝路径 + 写后再读）。夹具用**真 store API 建**，不是手写 JSON。

  **原计划是「抓真舰队」，改成夹具**：真舰队会让基线随生产数据漂移，对拍就失去意义。夹具走真 API 建对象，形状仍由代码产出。

- [x] 1.2 `--compare`（默认模式）：按 JSON 路径逐条打印差异。

  **这段基建自己出了两个 silent bug，都由「喂两个已知不同的对象」抓到**：
  - `diff(a,b,at,out=[])` 递归时每次新建数组，子层的发现全丢 → **任何两个对象都比成相同**。对拍器从第一天起是哑的。
  - `canonical` 不遮时间戳 → 同一份代码两次运行报 36 处差异（`createdAt`/`sortKey`/`sampledAt`），真差异被淹没。

  两个函数已抽到 `scripts/lib/fleet-surface-compare.mjs`，配 11 条回归（`scripts/test-fleet-surface-comparator.mjs`）。反向验证：把旧 bug 塞回去 → 3 红；修好 → 11 绿。

- [x] 1.3 导出符号集基线 → `scripts/fixtures/fleet-surface-export-baseline.json`（fleets-db 23 / fleets 6 / fleet-orchestration 17 / fleet-model 14）。

- [x] 1.4 基线落 `scripts/fixtures/fleet-surface-baseline.json`（**不是** `evidence/`——本仓 `.git/info/exclude` 排除 `evidence/`，放那儿别人拿到 change 跑不了对拍）。

## 2. 刀 1 — 写面分离

- [ ] 2.1 抽 `paas/server/routes/fleets-write.js`：成员 PATCH（`fleets.js:4373` 附近）、舰队 PATCH（`fleets.js:4164` 附近）、发布/审批/编队器写入。验证：`fleets.js` 行数减少但 `server.js` 的 `createFleetRoutes` 对外行为不变。
- [ ] 2.2 `fleets.js` 顶部保留一张映射注释表（原行号区间 → 新文件），供按行号引用的后续 change 定位。
- [ ] 2.3 对拍：1.2 的 `--compare` 全绿；两条 PATCH 的请求/响应逐字节相同。
- [ ] 2.4 e2e：fleet 写面相关 spec 不改一字而全绿。

## 3. 刀 2 — 视图分离

- [ ] 3.1 抽 `paas/server/fleet-views.js`：`memberView`、驾驶舱块投影、`GET /api/fleets/:id` 的组装。
- [ ] 3.2 对拍：1.2 的 `--compare` 全绿（这是本刀唯一判据，必须零差异）。
- [ ] 3.3 确认 `fleets.js` 剩余体量与 1.1 的基线对比，记录到 `evidence/after-knife2.txt`。

## 4. 刀 3 — DB 按域拆（**前置：`fleet-run-concurrency` 已并 main**）

- [ ] 4.1 校验前置：`grep -c concurrency server/routes/fleets-db.js` 与 `fleet-run-concurrency` 的预期一致，且其 change 已归档或已在 main。
- [ ] 4.2 拆为 `server/routes/fleets-db/{fleets,members,runs,index}.js`；`index.js` 为 barrel，导出面与 1.3 基线**逐符号相同**。
- [ ] 4.3 迁移：`ALTER TABLE` 那七条（外加并行 change 新增的）按原顺序留在 `index.js` 的 init 路径，顺序不得调整。
- [ ] 4.4 验证：空库从零建到最新 schema 成功（`PLATFORM_DATA_DIR` 指一个临时目录跑一次）。
- [ ] 4.5 对拍：1.2 全绿 + 导出符号集比对全绿。

## 5. 收口

- [ ] 5.1 记录 `fleets.js` 拆分前后行数（4,680 → ?），落 `evidence/sizes.txt`。
- [ ] 5.2 若刀 1 成功，评估把 `fleets-write.js` 改为惰性 import 的收益（应在 `unblock-boot-critical-path` 里做，不在本 change 顺手改）。
- [ ] 5.3 `npm run lint` / `typecheck` / `test:unit` / e2e fast 全绿。