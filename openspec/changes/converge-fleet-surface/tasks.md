# Tasks

> **开工前置**：记录基线 `git log -1 --format=%H -- server/routes/fleets.js server/routes/fleets-db.js`。
> 若开工后这两个文件的 HEAD 又动过，必须 rebase 并**重跑全部对拍**（对拍夹具的数据也需重新存档）。

## 1. 对拍基建（先建，再拆）

- [ ] 1.1 `scripts/capture-fleet-snapshots.mjs`（新增）：对给定的 3 支真实舰队（含一支有多出边的、一支空状态的、一支驾驶舱有块的）抓取 `GET /api/fleets/:id` 与 `GET /api/fleets` 的响应，按 id 存为 JSON 夹具。**用真数据，不用构造的假数据**。
- [ ] 1.2 同脚本支持 `--compare`：对同一组夹具重放并深比较，差异按 JSON 路径逐条打印。
- [ ] 1.3 记录 `fleets-db.js` 与 `fleets.js` 当前的**导出符号集**（`Object.keys`）为基线文件。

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