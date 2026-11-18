## 1. 服务端聚合读面

- [x] 1.1 新建 `server/owner-inbox.js`：车道分发表（读 / 归类 / 后果 / 动作 / 证据）与 `buildInbox(user, { lanes, table })` 纯函数骨架；`node --test scripts/test-owner-inbox.mjs` 覆盖空集合、未知车道 id 返回结构化错误
- [x] 1.2 舰队拍板车道：`route=owner` 的 open + 已裁定未闭环；归类区分 waiting / inflight / context，并显式处理 deputy-triage、过期、来源岗位已删除三个边界；用例断言 triage 不落 waiting、过期不计 waiting 但仍可读
- [x] 1.3 后果文本派生：`config-change` / `carrier-change` / 默认拍板 / 未知类型四条分支；用例把「文本提到的字段」与批准回调读取的字段逐项对齐（未知类型必须输出未知）
- [x] 1.4 输入请求、技能候选、人格候选、迭代链、团队调用授权五条车道的读取与归类；用例各断言一条真实行落到正确页签
- [x] 1.5 挂 `GET /api/inbox`：失败只降级该车道、支持 `?lanes=` 过滤；用例断言某车道抛错时其余车道仍返回且整体 200
- [x] 1.6 `/api/config` 的 `capabilities` 增加 `ownerInbox: true`；用例断言字段存在且为布尔

## 2. 计数口径统一

- [x] 2.1 `server/routes/fleets.js` 的 `GET /:id` 与 `GET /:id/decisions` 的 `openDecisions`/`openCount` 改用 `countOwnerOpenDecisions`，`deputyOpenCount` 保持；用例断言 26/40 场景下两处读 26
- [ ] 2.2 web 侧栏徽标、舰队详情按钮、抽屉标题三处显示同值；手工验收：造 1 条 deputy 路由项后三处数字不变

## 3. `detail` 上读面（web）

- [x] 3.1 `web/src/pages/FleetsPage.tsx` 的 `DecisionItem` 补 `itemType` / `detail`；`npm run web:build` 通过
- [x] 3.2 审批抽屉渲染 `detail.changes` 摘要与 `detail.diff`（折进 `<details>`），无证据时不渲染空块；单测断言一条带 diff 的条目能看到 diff 文本

## 4. 共享读模型（packages/core）

- [x] 4.1 新建 `packages/core/src/inbox.ts`：类型、`fetchInbox()`、`groupByLane()`、`runAction()`、`runBatch()`（`allSettled` 逐条回执），导出进 `index.ts`；`node --test` 覆盖 `runBatch` 部分失败仍返回全部回执
- [x] 4.2 `runAction` 只接受服务端响应里的 action（不接受客户端自造 endpoint）；用例断言自造动作被拒

## 5. web 收件箱页

- [x] 5.1 新增 `web/src/pages/InboxPage.tsx` + 路由 `/inbox`：等你 / 在途两页签、按车道分组、每行后果文本与动作按钮、证据可展开；`npm run web:build` 通过
- [ ] 5.2 车道读取失败时该组显示错误说明且其余组照常；手工验收：停掉某车道读取后该组降级、整体不报错
- [x] 5.3 批量处置 UI：多选 → 同一动作 → 逐条回执展示（成功/冲突原因）；手工验收：并发改一条后批量结果显示该条冲突、其余成功

## 6. 导航入口

- [x] 6.1 `packages/core/src/lib/surfaces.ts` 的 `NAV_SURFACES` 首位加 `inbox`，`NAV_FAMILIES` 不变；`node --test` 断言工厂预设可见入口为十三（web）/十四（含 fleet）
- [x] 6.2 侧栏在 standalone `inbox` 上渲染「等你」徽标，值取 `/api/inbox` 的 `counts.waiting`；手工验收：徽标与页面内页签计数一致
- [x] 6.3 `web/src/locales/*/common.json` 补 `nav.inbox` 与收件箱页文案（zh-CN / en / ja / es / fr）；构建通过且无缺失 key

## 7. 评测自动排队

- [x] 7.1 `server/skill-evolution-routes.js` 的 `propose` 成功后登记待评测（不阻塞响应）；用例断言 propose 响应在评测未完成前即返回且候选状态为未评测
- [x] 7.2 评测 runner 消费待评测标记，复用既有日预算与去重闸；用例断言超预算时候选保持「未评测（超预算）」且不被删除
- [x] 7.3 人格候选同形改造（`server/persona-evolution-routes.js`）；用例同 7.1/7.2
- [x] 7.4 `/tuning` 的评测按钮改为「重跑」，且「未评测」不渲染为待接受；手工验收：无报告候选的接受按钮不可用并说明证据缺失
- [x] 7.5 提供环境变量把评测触发关回人工（回滚开关），用例断言关闭时 proposal 不入队

## 8. 原生移动端（Expo）

- [x] 8.1 `app/src/app/(tabs)/inbox.tsx` 新 tab，用共享 `fetchInbox`，等你/在途两段 + 后果文本 + 动作；`npm -C app run typecheck` 通过
- [x] 8.2 tab 壳顺序为 待办/对话/定时任务/资源库/智语，待办徽标取 `counts.waiting`；手工验收：徽标随裁定即时变化
- [x] 8.3 无 diff 结构化渲染时以文本呈现摘要与 diff，动作集合不变；手工验收一条带 diff 的配置改动项
- [x] 8.4 未自报 `capabilities.ownerInbox` 的实例渲染诚实缺席态；用老实例（或伪造 `/api/config`）验收

## 9. 小程序（Taro）

- [x] 9.1 `miniapp/src/pages/inbox/index.tsx` 新页 + `app.config.ts` 注册，入口放历史抽屉（与指挥台同路）；`npm -C miniapp run typecheck` 通过
- [x] 9.2 就地裁定复用既有确认门语义（提交后续待服务器确认、失败原样回显、超时不冒充成功）；沿用 `ConfirmGate` 用例
- [x] 9.3 404（老 cell）→ 显示「该实例暂无待办面」，不显示空队列；用例覆盖该分支
- [x] 9.4 无图形化 diff 时以可读文本呈现，可用动作不变

## 10. 验收与回归

- [ ] 10.1 端到端验收：造 1 条 config-change、1 条普通拍板、1 条输入请求、1 个已评测候选，web/原生/小程序三端各看到同样四条与同样后果文本
- [ ] 10.2 逐车道断一路（停掉某车道读取），验收该车道只降级自身，其余照常，整体不报错
- [ ] 10.3 批量验收：对 5 条提交同一动作，其中 1 条预置为已被裁定 → 逐条回执显示 4 成功 1 冲突，且 4 条各有一条独立审计
- [x] 10.4 `openspec validate add-owner-inbox --strict` 通过；`node --test scripts/test-owner-inbox*.mjs` 与 web/app/miniapp 的 typecheck 全绿
