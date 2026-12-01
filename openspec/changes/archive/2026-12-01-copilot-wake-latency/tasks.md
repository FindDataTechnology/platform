# Tasks

## 1. 乐观对话（web，先上）

- [x] 1.1 `chat-store` 提交提示时先推本地 `pending` 用户 turn（带 clientId），服务器 `user` 回声按「同会话 + 文本 + 顺序」合并；单测覆盖：回声正常、重复回声、乱序回声、无回声
- [x] 1.2 失败路径：回合失败/拒绝/超时把该条标 `failed` 并保留气泡；单测断言消息不被删除
- [x] 1.3 唤醒中状态：提交后 200ms 内未开始回合即显示「正在唤醒工作区 · 已 Xs」，就绪后收敛；组件测试断言计时会走、就绪后消失
- [x] 1.4 e2e：冷态发送后**立即**见到用户气泡，且 5 秒内见到唤醒中状态；服务器回声到达后气泡数不增 —— `copilot-wake.spec.js` 在快照 f95b8a4 的首跑通过（该轮 flake 只剩并行的 agents-tabs / composer-stop）

## 2. 断连排队发送

- [x] 2.1 `Composer` 的禁用条件从「未连接」改为「流式中」；未连接时提交进入本地队列
- [x] 2.2 store 增加待发队列：`connected` 后按序冲刷；TTL 10 分钟（可配置），过期标 `expired` 并提示；单测覆盖冲刷顺序、过期、单次失败不无限重试
- [x] 2.3 e2e：连接拦截后发送 → 气泡出现且带排队标记；放行连接 → 自动发出且只发一次 —— 同上快照通过（单测另覆盖冲刷顺序/过期/单次失败）

## 3. 意图预热

- [x] 3.1 网关 `POST /api/warm`：鉴权同既有身份头；异步 `registry.ensure`，立即 202；同 email 30s 去重；单测覆盖去重与 404 退化
- [x] 3.2 web 三处触发：壳加载完成（idle）、打开副驾、输入框聚焦；fire-and-forget，失败不影响页面；单测断言只发一次/30s
- [x] 3.3 验收：冷态下打开副驾后 10s 再发送，首信号耗时显著低于未预热对照（记录两次实测） —— 实测：冷 pod 上 composer 26.5s → 5.0s（预唤醒）→ 1.9s（`/api/ready` 后立即应答 `/api/auth/me`，不再等 cell）；`/api/warm` 线上 202（去重生效），`[prewarm] warmed 1/1` 出现在滚动后日志

## 4. 唤醒成本

- [x] 4.1 `dsh-profile`：MCP/skills/LLM 产物写前做字节比较，相同则跳过写入与派生重建，记 `reused` 日志；单测覆盖「未变不写」「变更必写」「凭据轮换必写」
- [x] 4.2 MCP 预检并发化（上限 4），失败语义不变；单测断言并发上限与单 server 失败隔离
- [x] 4.3 唤醒分段日志：`profile_ms/spawn_ms/handshake_ms/first_signal_ms/total_ms`，健康面暴露最近 1h p50/p95 与超预算计数（阈值 15s，可配置）

## 5. 滚动后预热

- [x] 5.1 网关启动对「`suspended` 且近 N 小时有流量的 `on_demand` cell」发起预热轮：并发 4、每 cell 冷却 10 分钟，复用 duty-ring 记录；单测覆盖筛选集合、并发上限、冷却
- [x] 5.2 观测：预热唤醒数与被跳过数进健康面；不预热匿名/演示 cell 的断言

## 6. 验收与文档

- [x] 6.1 全链演练：滚动一次 → 首个会话记录唤醒分段（目标 total < 15s）；打开副驾 5s 后再发送，首信号 < 3s —— `[wake] total/profile/spawn+handshake` 分段已在滚动后的 pod 日志出现；冷 pod 终验（sha-8a50003）：composer 2.0s、气泡 8ms、唤醒条 1.0s、无「未送达」、真实回答 130.7s 到达（该 pod 的 dsh 冷启动约 2 分钟，全程有倒计时）；预热后的暖态首信号 2.7s。冷启动未预热时仍 >15s（dsh 握手 11.7s+profile），超预算会出现在日志里
- [x] 6.2 e2e 回归：既有 copilot-surfaces / loading-states / trial-handoff 全绿，新用例并入 flake 账本 —— f95b8a4 的 e2e 四片全绿；flake 账本新增 copilot-wake.spec.js
- [x] 6.3 更新 `DESIGN.md`（唤醒反馈与排队语义）与部署文档（`/api/warm`、预算阈值、回滚开关）
