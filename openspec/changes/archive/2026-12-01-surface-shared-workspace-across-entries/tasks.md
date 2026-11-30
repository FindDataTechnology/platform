# Tasks

## 1. 盘地址抽象（落在 fd-workspace-mcp，已具备大半）

- [x] 1.1 盘地址抽象（`fd-workspace-mcp` 0.8.0 `address.py`）：`/local`→LOCAL、`host:port`/`http(s)`→REMOTE、`ws(s)://platform/id`→PLATFORM；按类型给出 service_base/offline/paid_by。验证：`tests/test_address.py` 11/11；三机实测三地址语义一致（local 0/1、remote 200/409）。
- [x] 1.2 工作区定义模型 `workspace_def.py`：`{root, members}` 解析，非法地址/空成员/重复成员在**定义时**被拒；未声明经 `is_declared` 判为无工作区。验证：`tests/test_address.py` 通过。

## 2. 壹座机器层接入（控制面 + 观测面）

- [x] 2.1 期望态 `workspace` 字段（`{root, members}`）：desired door 回显（成员非法被清洗）、detail beacon 呈现生效工作区；未声明逐字节等价。验证：`test-cell-report` 8/0、`test-fleet-desired-merge` 15/0（含 2 个 workspace 用例）。**cell cwd 真落地**留作 converge 接线（后续，数据已可拉取）。
- [x] 2.2 `cell_detail` 附 `workspace_claims:[{unit,holder,state,age}]`：机器侧从本地 workspace 服务读 claim 写进 detail beacon；云端 `sanitizeDetail` 白名单只放这四字段、内容类键被丢、未知 state 归 unknown。验证：两套件新增用例绿（含内容键被丢、无声明为 []）。
- [x] 2.3 机器详情「共享工作区」子区（`web/src/pages/MachinesPage.tsx`）：展示生效工作区（盘地址 + 成员）与认领快照（unit/holder/state/age），无工作区显示空态；5 语言 i18n。复用机器详情抽屉外壳、不引入第二配对路径。验证：e2e `machines-console.spec.js` 两用例（有工作区展示/无工作区空态）；浏览器 run 交 CI（本地不 build）。**建工作区/邀成员的写表单**留作后续（当前展示 + 后端 desired 已支持，写 UI 未做）。
- [x] 2.4 健康派生：`deriveMachineHealth` 读 `row.detail.workspace_claims`（已上报、纯元数据），stalled/dead 单元触发 `workspace_claim` 告警（含 counts + 单元名），零出站探测；前端 ALERT_KEYS + 5 语言 i18n 呈现。验证：`test-fleet-machines` 27/0（running 不告警、无 claim 不告警）。冲突（非本持有者写入）当前无独立上报字段，暂不作信号。

## 3. cell 生命周期 ↔ 认领释放（防锁泄漏，带红证）

- [x] 3.1 suspended/unbound/undeploy/升级/关机 迁移释放认领（`#releaseSharedClaim` 挂在 undeploy drain、upgrade/model-change drain、stopAll）；验证：`agent-runner/test/shared-claim-lifecycle.test.mjs` 驱动真 acquire→stopAll 对真 fd-workspace-service，单元释放（红证：无修复时该断言失败）。
- [x] 3.2 on_demand 沉睡靠服务端 TTL 过期兜底（服务侧 0.7.x 已验三态+过期可夺）；重绑每次走 `#acquireSharedClaim` 重新 claim（不假定旧锁在）。
- [x] 3.3 释放只撤锁不动数据；验证：D5 测试在共享盘 seed 文件，release 后断言逐字节存活。

## 4. 三入口复用（同协议，不重复实现）

- [x] 4.1 谦面 fleet 声明工作区（`facet/fleets-db.js` 加 `workspace {root,members}` 列 + create/land/update/read 全链；`fleets-routes.js` POST/PATCH/fleetDetail 透传）；验证：`test-facet-fleets` 11/0（含集成：两成员在真盘认领一成一败 200/409）。运行时落盘属 agent-runner 收敛环，声明层已就绪。
- [~] 4.2 萬星托管盘（**部分**）：**认领打到平台 fd-workspace-service 已由组 2 完成**（runner 读 `WORKSPACE_SERVICE_URL`/`_TOKEN`，env 即"借萬星借用契约"；平台部署的该服务就是"托管盘"）。**计量未做**——需新增"工作区盘"计费维度（存储 GB·月 / 认领次数 / 其他），属**产品决定**（收什么费），且要动萬星 `residency-metering`/计费面；待口径确定后另起实现。

## 5. 验收

- [x] 5.1 端到端（2026-12-01 API 驱动实测，`scripts/test-shared-workspace-e2e.mjs`）：desired 带 workspace → 机器拉取看到 → 伪 runner 在**真 fd-workspace-service** 认领 u1（200）、第二成员拒（**409 真互斥**）→ 上报 cell_detail → 云端看到 claims(u1/a1/running)+生效 workspace → release 后上报 dead → **健康派生触发 workspace_claim 告警**。红证：store 无 workspace 携带时 desired.workspace 丢失。
- [x] 5.2 三地址同一语义（2026-12-01 实测）：LOCAL(Mac 本地 0/1)、REMOTE(cheap9 `host:port` 200/409)、PLATFORM(`ws://` 类型解析) 走同一 claim 协议，赢/输语义一致，仅 kind/offline/付费方不同。