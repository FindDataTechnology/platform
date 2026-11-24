# Proposal

## Why

舰队这条线在服务端是 **30 个文件、约 400 KB**，其中两个文件承担了全部入口：

```
server/routes/fleets.js      231 KB / 4,680 行   <- 列表、成员视图、成员 PATCH、舰队 PATCH、
                                                   编队器、驾驶舱视图、发布、审批、委托触发…
server/routes/fleets-db.js   164 KB / 3,713 行   <- 表结构、迁移、全部 SQL
server/fleet-*.js            × 28（共约 397 KB）
```

**具体症状，不是「不好看」**：

1. `server/routes/fleets.js` 单独 import 就要 **2.2 秒**（实测，热机），而它被 `server.js` 在顶部静态 import——`server.listen` 因此推迟（见 `unblock-boot-critical-path`）。它是整个 boot 图里最贵的一个模块。
2. `fleet-run-concurrency` 的 2.4 / 2.5 两项任务都指向 `fleets.js:4373` 与 `fleets.js:4164`——**在 4,680 行的文件里按行号找写入面**。下一个候选 `fleet-run-workbench` 要在同一处再插两列。第三个 change 时这个文件会变成冲突高发区。
3. 并行的 `fleet-run-concurrency` 会话在独立 worktree 里改的正是 `server/routes/fleets-db.js` 与 `fleet-model.js` / `fleet-template.js`——今天动它安全，越晚越贵。

## What Changes

**只拆，不改行为。** 三刀，每刀都有逐字节等价的验收：

- **刀 1（写面分离）**：把 `server/routes/fleets.js` 里的成员 PATCH 与舰队 PATCH 抽到 `server/routes/fleets-write.js`，`fleets.js` 只保留读面视图与路由装配。判据：两条 PATCH 的请求/响应逐字节不变（e2e + 一条对拍测试）。
- **刀 2（视图分离）**：`memberView` 与驾驶舱视图构造抽到 `server/fleet-views.js`。判据：`GET /api/fleets/:id` 的 JSON 深相等（快照对拍）。
- **刀 3（数据库文件按域拆）**：`fleets-db.js` 拆为 `fleets-db/` 下的 `members.js` / `fleets.js` / `runs.js` / `index.js`（barrel 保持对外导出面不变）。判据：导出的符号集完全一致（脚本比对新旧 `Object.keys` 并集），且全量 SQL 文本逐条在同一事务语义下可重放。

**明确不做**：不改路由名、不改 API 形状、不改数据库 schema、不合并 `FleetPage`（本机运行时）与 `FleetsPage`（智能体团队）——它们是两条产品线，见「非目标」。

## Capabilities

### New Capabilities
（无）

### Modified Capabilities
（无 —— 纯内部重组，对外契约逐字节不变。但在写本 change 时发现 **`app-navigation` 的既有规定必须被尊重**：`/fleet` 是本机运行时、slug `fleet` 与 testid 不得改。这条不是本次新增，是本次的边界。故置 `skip_specs: true`。）

## Impact

- `paas/server/routes/fleets.js`（−约 2,500 行，成为装配 + 读面）
- `paas/server/routes/fleets-write.js`（新）、`paas/server/fleet-views.js`（新）
- `paas/server/routes/fleets-db.js` → `paas/server/routes/fleets-db/`（4 个文件，barrel 保持导出面）
- `server.js` 的 import 行（1 处），若刀 1 成功可顺带把 `fleets-write.js` 改为惰性 import（只影响 boot，见相关 change）
- **与并行会话的冲突面**：`fleet-run-concurrency` 正在 `fleets-db.js` 加两列。本 change 的刀 3 必须**在其合并之后**做，或按「先合并它的两列，再拆」。这是硬顺序，写进 tasks。

## 非目标

- **不改 `/fleet` 的路由、slug 或 testid**。`app-navigation` 的 scenario 已裁定：「the entry formerly labelled 机群 SHALL read 本机运行时 while keeping the slug `fleet` and its testid」以及「regrouping SHALL NOT rename any route」。`/fleet` = 萬星本机机群控制台，`/fleets` = 壹座智能体团队，两者名字像、语义不同，**不是重复不是歧义**，不合并。
- 不拆 `web/src/pages/FleetsPage.tsx`（2,622 行）。前端拆分有独立的收益与风险（e2e 156 个 spec 里有一条 testid 契约的历史事故），应在服务端拆分验收完成后再单独立项。
- 不动 28 个 `server/fleet-*.js` 的业务逻辑。
