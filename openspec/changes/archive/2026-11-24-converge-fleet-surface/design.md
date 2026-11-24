# Design

## 为什么拆的是这三个接缝

`fleets.js` 的 4,680 行不是均匀的杂糅，它有清晰的**三块**，彼此几乎不共享状态：

```
fleets.js
  ├── 路由装配 + 读面（GET 列表/详情、console 视图）      ~1,100 行   <- 保留
  ├── 写面（成员 PATCH、舰队 PATCH、发布、审批、编队器）    ~1,500 行   <- 刀 1 抽出
  └── 视图构造（memberView、驾驶舱块投影）                 ~2,000 行   <- 刀 2 抽出
```

这个划分来自实测证据，不是感觉：`fleet-run-concurrency` 的两条任务（2.4 成员 PATCH @4373、2.5 舰队 PATCH @4164）都落在写面；读面的 `memberView` @397 是另一个 change（`fleet-run-concurrency` 3.1）要加的块。**两个 change 要改的是两个不同的接缝**，拆开后它们互不冲突。

## D1 · 逐字节等价怎么证

三刀各有一条机器判据，不靠 code review：

| 刀 | 判据 | 实现 |
|---|---|---|
| 写面 | 两条 PATCH 的请求/响应逐字节相同 | 对同一组夹具在拆分前后各跑一次，`JSON.stringify` 后 `deepEqual`；外加 e2e 里既有的 fleet 写面 spec 不动一字而全绿 |
| 视图 | `GET /api/fleets/:id` 的 JSON 深相等 | 快照对拍：拆分前把 3 个真实舰队（含驾驶舱、含空状态）的响应存档，拆分后重放比对 |
| DB | 对外导出符号集完全一致 | `Object.keys(require(...))` 并集比对；外加一条「每个导出都是 function/object 且非空」的健全性断言 |

**不采用的方案**：给 `fleets.js` 加一层「re-export 保持导出面」。那会让两个文件都导出同一批符号，AI 与人都无法判断哪个是真源——这正是本仓已在别处吃过亏的形态（两份真源必然漂移）。

## D2 · DB 拆分的顺序（硬约束）

```
fleet-run-concurrency（并行会话）正在 fleets-db.js 加 concurrency / workbench 两列
        │
        ▼  必须等它合并进 main
本 change 的刀 3（fleets-db.js -> fleets-db/）
```

若并行会话的改动未落地就拆，两件事会在 `fleets-db.js` 里同时发生冲突，且迁移序列错位（`ALTER TABLE` 加列的既有七条迁移在文件末尾，拆分时极易漏掉一条）。因此：

- 刀 1、刀 2 **不受此约束**，可以先做（它们不碰 `fleets-db.js`）
- 刀 3 在 tasks 里明确标注「前置：`fleet-run-concurrency` 已并入 main」

## D3 · 为什么不拆前端

`web/src/pages/FleetsPage.tsx` 2,622 行，拆它的诱惑很大。不拆的理由：

1. **它不在 boot 关键路径上**——页面已是懒加载 chunk，不拖慢首屏。
2. **它有 testid 契约**：`pageshell-migration-dropped-page-anchors` 那次事故（一个重构丢掉页面根 testid，23 个 e2e 整片红）就发生在同类搬动上。前端拆分的验收成本远高于服务端，收益只是可读性。
3. 服务端拆完后，`fleets.js` 的冲突面消失，前端可留待独立立项并配专门的 testid 守护闸。

## 风险

| 风险 | 处置 |
|---|---|
| 拆分期间别处又往 `fleets.js` 加代码 | 先合并（刀 1/2 各是一次提交），并在 tasks 里写明「开工前 `git log -1 -- server/routes/fleets.js` 记录基线，拆分后若基线变了需 rebase 重跑对拍」 |
| 迁移顺序错位（刀 3） | 前置条件写进 tasks；拆分后跑一次「全新的空库能否建到最新 schema」 |
| 对拍夹具覆盖不到边角 | 夹具取**真实舰队**（生产/本机真数据），不用构造的假数据——按 `criterion-must-fire-on-real-data` 的既有约束 |
| 有人在 PR 上按行号引用 fleets.js | 拆分提交的 message 里写明行号迁移映射（`fleets.js:N -> fleets-write.js:M`），并在 `fleets.js` 顶部注释里保留一张界面表 |
