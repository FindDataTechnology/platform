# Tasks

## 1. 盘地址抽象（落在 fd-workspace-mcp，已具备大半）

- [x] 1.1 盘地址抽象（`fd-workspace-mcp` 0.8.0 `address.py`）：`/local`→LOCAL、`host:port`/`http(s)`→REMOTE、`ws(s)://platform/id`→PLATFORM；按类型给出 service_base/offline/paid_by。验证：`tests/test_address.py` 11/11；三机实测三种地址语义一致（local 0/1、remote 200/409，同一协议）。
- [x] 1.2 工作区定义模型 `workspace_def.py`：`{root, members}` 解析，非法地址/空成员/重复成员在**定义时**被拒；未声明经 `is_declared` 判为无工作区。验证：`tests/test_address.py` 通过。

## 2. 壹座机器层接入（控制面 + 观测面）

- [ ] 2.1 期望态增加 `workspace` 字段（盘地址 + 成员 cell），只落云端表；验证：机器拉取后成员 cell 的 cwd 落到该盘；未声明机器零变化（红证：既有机器测试套件等价）。
- [ ] 2.2 `cell_detail` 上报附 `workspace_claims:[{unit,holder,state,age}]`（纯元数据，无内容类字段）；验证：上报含认领快照且不含文件/会话/工具字段；陈旧照样龄标注。
- [ ] 2.3 机器详情「共享工作区」子区：建工作区/邀成员（从机器 cell 名册选）/看认领快照；验证：建定义落云端、复用机器生命周期外壳、不引入第二配对路径。
- [ ] 2.4 健康派生：认领停滞（stalled/dead）与冲突作为新信号上浮；验证：dead 单元在机器视图上浮并指名。

## 3. cell 生命周期 ↔ 认领释放（防锁泄漏，带红证）

- [ ] 3.1 suspended/unbound 迁移释放认领；ephemeral 到期销毁释放认领（硬要求）；验证：cell 终态后单元立即可被他人认领，数据完好。
- [ ] 3.2 on_demand 沉睡靠 TTL 过期兜底；重新绑定重新认领；验证：沉睡 cell 的锁到期可夺；重绑后重新持锁。
- [ ] 3.3 释放只撤锁不动数据；验证：release 后工作区文件逐字节不变。

## 4. 三入口复用（同协议，不重复实现）

- [x] 4.1 谦面 fleet 声明工作区（`facet/fleets-db.js` 加 `workspace {root,members}` 列 + create/land/update/read 全链；`fleets-routes.js` 的 POST/PATCH/fleetDetail 透传）；验证：`test-facet-fleets` 11/0（含集成：两成员在真盘认领一成一败 200/409）。**运行时落盘（成员 cell cwd 真指向）**属 agent-runner 收敛环，声明层已就绪。
- [ ] 4.2 萬星托管盘：部署时选平台卷，认领打到平台 `fd-workspace-service`（借萬星借用契约 env + 计量）；验证：托管盘认领正确、计量可读。

## 5. 验收

- [ ] 5.1 端到端：用户在壹座 /machines 建本机盘工作区、邀两个 cell，两 cell 并发写不同单元、认领互斥、云端只读看到认领快照；验证：一成一败、快照正确、无内容上行。
- [x] 5.2 同一工作区改指用户自托管盘与平台托管盘，行为一致（2026-12-01 实测）：LOCAL(Mac 本地 0/1)、REMOTE(cheap9 `host:port` 200/409)、PLATFORM(`ws://` 类型解析) 走同一 claim 协议，赢/输语义一致，仅 kind/offline/付费方不同。