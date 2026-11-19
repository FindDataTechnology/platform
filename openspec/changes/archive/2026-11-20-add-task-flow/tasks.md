# Tasks

## 1. 引擎透传字段（零语义改动）

- [x] 1.1 在任务记录的持久化映射与 wire 映射两处各加 `flow` 透传键（与 `projectId` 同处），
      `createManualTask` 接受可选 `flow` 参数并原样落盘。
      验证：`node --test scripts/test-task-flow-passthrough.mjs` —— 写一条带 `flow` 与一条不带
      `flow` 的任务，重启（重新 init）后读回，两条都原样；带未知子字段的记录不被拒绝。
- [x] 1.2 断言引擎不解释该字段：两条除 `flow` 外完全相同的任务同时到期，出队顺序与 `flow`
      无关；且 `flow` 缺席的任务行为与引入前一致。
      验证：同一测试文件内的顺序断言 + 既有 `task-engine` 测试全绿。

## 2. 流程声明与站点解析

- [x] 2.1 流程声明存储：一张表（标识、名称、有序站点列表、可选的承接舰队），建表落在
      `server/task-flow-db.js`（新文件，镜像 `clusters-db.js` 的 `CREATE TABLE IF NOT EXISTS`
      建表范式），库文件与 `fleets.db` 同目录（`storeDir("data")`），**不**落 `app.db`
      ——design D6：流程声明是低频共享配置，任务记录是高频率写链，同库会让流程读取被任务
      写入牵连；也不进 `db.js` 的 `MIGRATIONS`（那是 `app.db` 的迁移链）。
      站点列表为 JSON 列。
      验证：`node --test scripts/test-task-flow-declaration.mjs`（2.2 同文件）——建库幂等
      （同一文件连续建两次不报错、表结构不变）；新建流程可枚举。
- [x] 2.2 声明校验函数（纯函数，无 IO）：拒绝站点标识重复、承接者类型不在
      `SUPPORTED_TARGET_TYPES`（`persona|a2a|cluster|tool`，从 `task-engine.js` 导入，
      不自抄一份）内、站点列表为空、流程标识冲突，全部结构化报错。
      验证：`node --test scripts/test-task-flow-declaration.mjs` 覆盖四类拒绝 + 一条合法通过 +
      一条把「舰队岗位」当类型名的拒绝。
- [x] 2.3 站点承接者解析：对四种引擎类型各自解析出 `{type, ref, carrier?}`；persona 承载的
      判定 SHALL 走舰队层既有的 `isPersonaBackedTargetKind()`（`auditor` 也是 persona 承载），
      MUST NOT 自写 `=== "persona"`；承载位复用 `fleet-reconcile` 的既有解析链。
      解析不到时返回结构化「未解析」并指名缺的是什么。
      验证：同一测试文件的四类命中 + 三类未解析（岗位已删 / a2a 已下线 / persona 不存在）+
      一条 `auditor` 站点被判为 persona 承载而非「未知类型」。

## 3. 验收判据

- [x] 3.1 判据定形：卡片首次派发到某站点时，把该站声明判据固化进卡片记录；后续执行不能改写。
      验证：派单后尝试改判据被拒；重读卡片判据与派发时一致。
- [x] 3.2 判据求值：复用 `normalizeAcceptance` 的断言语法，返回逐条结果并标出
      机器断言 / 判据型断言 / 无判据三态。
      验证：一条机器断言通过 + 一条判据型断言通过 → 两条分别标档；无判据站点 → 结果为
      「无判据」而非「通过」。
- [x] 3.3 判据型断言的成本闸沿用既有 `JUDGE_ASSERTION_CAP`（`BLUEPRINT_JUDGE_MAX`，
      默认 8），超限时结构化拒绝。
      验证：超过上限的站点声明被拒并指名上限值。

## 4. 改派（接管）与原位改写

- [x] 4.1 改派动作：改流程归属、站点与承接者，保持 task id / 会话 / 执行历史不变；
      改派到不可解析站点时拒绝且卡片保持原位。
      验证：`node --test scripts/test-task-flow-reassign.mjs` —— 三次历史的任务改派后 id、
      会话、历史长度全不变；改派到坏站点被拒且字段全部保持原值。
- [x] 4.2 改派留痕：每次改派落一条记录（前后位置、发起人、时刻），与卡片同生命周期可读。
      验证：读卡片可读到两次改派的两条记录。

## 5. 四个动词的路由

- [x] 5.1 `POST /api/flows/:id/cards`（建卡）——创建任务并带流程归属，**不入队**。
      验证：建卡后任务存在且 state 为空、无执行历史。
- [x] 5.2 `POST /api/flows/cards/:taskId/dispatch`（派单）——解析承接者并入队；未解析则拒绝。
      验证：可解析站点入队成功且出现一条执行；不可解析站点拒绝且卡片未入队。
- [x] 5.3 `POST /api/flows/cards/:taskId/accept`（收卡）——判据通过则置已完成；判据不通过
      或「无判据」则拒绝，除非请求携带 `override: {reason}`；越过落一条与自动通过可分辨的裁定。
      验证：三种路径各一条测试——自动通过 / 无理由越过被拒 / 有理由越过成功且裁定带 `override: true`。
- [x] 5.4 `POST /api/flows/cards/:taskId/return`（退卡）——带理由退回上一站或待安排，理由必填。
      验证：无理由退卡被拒；有理由退卡后卡片位置正确且留痕含理由。
- [x] 5.5 卡片依赖：`blockedBy` 声明；被挡卡片派单被拒；上游全部完成后自动解挡但**不自动派单**。
      验证：A 未完成时 B 派单被拒并指名 A；A 完成后 B 可派但未自动入队。

## 6. 流转面

- [x] 6.1 读模型接口（纯读）：按站点与执行态返回五档 + 失败/未执行两组旁路，
      含队列深度与准入拒因。
      验证：`node --test scripts/test-task-flow-board.mjs` —— 构造五种态各一卡，分档正确；
      队列深度与拒因字段存在。
- [x] 6.2 流转面页面：五档分栏、旁路两组、被挡卡片指名挡它的卡片。
      验证：`npm run web:build` 通过；页面在读取失败时呈现错误态而非空板（手工确认一次）。
- [x] 6.3 拖拽映射到既有动词：拖到执行中 = 派单，拖到待安排 = 退卡；不新增动词。
      验证：一次拖拽后落库记录与点击按钮产生的记录同形。
- [x] 6.4 执行结束落待签收、不落已完成；未执行带原因单独成组。
      验证：跑完一次执行后卡片出现在待签收；`not_executed` 卡片出现在未执行组并显示原因。
- [x] 6.5 五语文案补齐：`web/src/locales/{en,zh-CN,es,fr,ja}/common.json`
      （`SUPPORTED_LOCALES` 实为五语，非五语中的某一语系猜测）。
      验证：五份 locale 的键集合一致（缺键会让该语种回落到英文，不报错）。

## 7. 待办聚合车道

- [x] 7.1 `owner-inbox` 增加待签收车道（标识 `flow-acceptance`）：三处落点都要改——
      `LANE_IDS` 加 id、`LANE_LABELS` 加展示名、并新增该车道的 reader（读、归类、后果文本并置）。
      只读本人卡片、每条带服务端派生的「签收后会发生什么」、证据原样随事项返回、
      该车道失败只降级自身、签收动作指向 5.3 的端点。
      验证：`node --test scripts/test-inbox-dispatch-acceptance.mjs` —— 2 张待签收出现；
      签收后离开；该车道不可读时其余车道照常且整体成功；他人卡片不出现；
      `LANE_LABELS` 缺一条时该车道在读面上显示为原始 id（既有降级行为）被测试覆盖。

## 8. 收口验证

- [x] 8.1 端到端：一条两站流程，卡片从待安排 → 派单 → 执行 → 待签收 → 签收 → 已完成；
      中途改派到另一条流程并续跑，会话与历史不断。
      验证：一条可重复执行的 e2e 脚本在本地全绿。
- [x] 8.2 回滚演练：移除 `flow` 字段的读写点后，既有任务记录与调度行为不变。
      验证：改动前快照一份 `cron-store/jobs.json`，移除后任务照常执行。
- [x] 8.3 `openspec validate add-task-flow` 通过；`openspec sync` 把 delta 合入主 specs。

## Workflow follow-up

- 归档 change 前需 8.3 完成
- 流转面的移动端/小程序接入不在本变更范围，沿 `owner-inbox` 既有的三端共享读模型分层另立变更
