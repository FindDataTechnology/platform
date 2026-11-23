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

## 2. 刀 1 — 写面分离（**实测后撤销，见 2.0**）

- [x] 2.0 **实测否掉了这一刀**。写面不是一段连续代码：41 个写路由分布在 1,191–4,721 行，每个都紧邻自己的读路由和辅助函数。按「抽写面」切等于把 4,749 行重排一遍——对拍能兜住行为，但风险/收益比不成立（收益只是文件变小）。
  改为按**能真正隔离的边界**切：纯视图函数（`memberView` 398–548，150 行）先走，见刀 2。写面留待有第二个人力时按「资源域」而不是「读写」重新划分。

## 3. 刀 2 — 视图分离（**已尝试，实测后退回，见 3.1**）

- [x] 3.1 **尝试并回滚**。`memberView` 看起来是纯视图（398–545，148 行），实测它咬住 `routes/fleets.js` 的私有符号：`memoryCharterFor`（而后者又依赖 `isPersonaBackedTargetKind` / `catalog` / `getClusterDatabase`）、`resolveTarget`（定义在 182 行，反向 import 成环）。抽出的模块靠对拍逐个补 import 时，每补一个又暴露下一个——依赖链会一直延伸下去，等于把 routes 的内部图重排。

  **对拍器在这一刀里发挥了两轮作用**：先抓到 `resolveModelChain` / `buildConcurrencyView` / `engine` / `resolveInputPolicy` 四处缺失（每次都是整页 500，`GET /api/fleets` 会直接挂），最后指出 `memoryCharterFor` 这条链无法靠加 import 了断。回滚后对拍恢复零差异。

  **结论：这两刀在当前代码形状下都不成立，且都不是「再花点时间就能做」的那种。** `fleets.js` 的 4,749 行不是「混在一起的几块」，是一张私有函数互相咬住的图；任何结构性拆分都是先抽出那批共享原语，而那批原语本身需要被设计（The split is blocked on a shared-primitives design, not on effort.）。真要做，应当另立一个 change：「抽出 fleet 读面的共享原语（resolver / charter / catalog 访问）」，产物是一个稳定接口，而不是文件搬家。

- [x] 3.2 对拍全程零差异（回滚后验证）。
- [x] 3.3 记录：`fleets.js` 仍是 4,749 行；`converge-fleet-surface` 的**唯一实际产出是对拍基建本身**（它已经证明能在一次真实拆分尝试中抓到 5 个会导致整页 500 的缺陷）。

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