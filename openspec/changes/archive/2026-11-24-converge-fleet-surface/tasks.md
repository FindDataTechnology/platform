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

## 4. 刀 3 — DB 按域拆（**实测后不做，见 4.0**）

- [x] 4.0 **量过之后否掉了**。反序列化层的边界确实比刀 1/2 干净（3177–3560，20 个函数，5 条单向耦合），但：

  ```
  抽出行数          383 / 3729  = 10%
  拆分后 fleets-db  3,376 行（-9.5%），另增一个 390 行的 serialize.js
  依赖关系          不变 —— createFleetDatabase 仍 import 那 11 个符号
  ```

  **这是纯文件搬家，不是结构改善**——和刀 1 是同一个毛病：改完之后「谁能调用谁」一条也没变，只是换了个地方看它。收益 9.5% 行数，代价是 3,700 行的 import 面重排 + 迁移顺序（`ALTER TABLE` 七条）必须逐条核对。不值得。

  **真正该做的是另一件事**：`fleets-db.js` 的 3,000 行 `createFleetDatabase` 是个单一大对象（所有 SQL 都在闭包里）。它不可拆，是因为它是**一个数据库句柄**——拆它的前提是先把「表访问」变成有名字的仓储（repository），那是设计工作，不是搬文件。这条应当写进一个独立的 change 而不是硬塞进本 change。

  已补的判据保留：`scripts/test-fleet-db-exports.mjs`（导出面 + 无 undefined 绑定），反向验证成立。它对**未来任何** DB 改动都有用。

## 5. 本 change 的实际结论

- [x] 5.0 三刀全部实测后否决。原因同一个：**`fleets.js` / `fleets-db.js` 的 4,749 / 3,729 行不是「几块混在一起」，是一张私有符号互相咬住的图；任何文件级拆分都只是搬家。**
- [x] 5.1 净产出是**对拍基建**，且它已经证明了自己：在一次真实拆分尝试中抓到 5 个会导致 `GET /api/fleets` 整页 500 的缺 import，以及两个它自己的 silent bug（哑对比、时间戳假差异）。
- [x] 5.2 对拍与导出面比对全绿（`capture-fleet-surface.mjs` 9 端点零差异；`test-fleet-db-exports` 四模块导出集逐符号相同）。
- [x] 5.3 后续方向（不在本 change 范围）：先设计「fleet 读面共享原语」与「DB 仓储」两个稳定接口，再谈拆分。该建议已写进本条，供下一个 change 引用。
- [x] 5.4 **以下三项随三刀否决而不再需要**，保留编号以说明它们为何没有对应提交：
  - 4.5 对拍的收尾（刀 1/2 已撤回，对拍本身仍在，见 5.2）
  - 拆分前后行数对比（没有拆分）
  - 把 `fleets-write.js` 惰性化（该文件未被创建）
- [x] 5.5 本 change 触及的代码全部通过 lint / typecheck；`test:unit` 与 e2e 由 CI 判（本机 8 GB 不做构建）。