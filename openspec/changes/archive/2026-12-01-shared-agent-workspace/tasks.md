# Tasks

## 1. 底座服务（复用 fd-workspace-mcp）

- [x] 1.1 把 `fd-workspace-mcp` 的认领/网关/快照抽出为可部署的 HTTP 服务（认领 resolve→claim/renew/release/status，网关 start，快照 snapshot/restore），保留 CLI 供 BYO；验证：`fd-workspace-service`（0.6.0）已实现，`tests/test_service.py` 3/3（并发认领一成一败/释放/租户隔离），跨机 mesh HTTP 实测（mac claim → cheap9 409）。
- [x] 1.2 按 owner 分区（盘 + 认领 + 模型凭据），服务层校验跨租户不可见；验证：`test_tenant_isolation` 通过（alice/bob 同名单元互不影响）。
- [x] 1.3 底座鉴权（独立 token）；验证：`fd-workspace-service`（0.7.0）在设 `FD_WORKSPACE_SECRET` 时强制 HMAC 签名 token，按租户授权（`*`=平台级），缺/错租户 401；`tests/test_service.py::test_auth_gate` 通过。runner service credential 的对接留作后续（当前独立 token 已可用）。

## 2. agent-runner 接入

- [ ] 2.1 data-workspace descriptor 增加 `shared` 变体，成员落到同一权威目录而非私有 home；验证：两成员写读同一文件；未声明 shared 的部署通过既有等价测试（逐字节）。
- [ ] 2.2 runner 代成员持认领、续心跳、完工释放；认领不可得时报告且不执行 gated 写；验证：冲突认领被拒、崩溃成员租约到期后可夺、正常完工立即可再认领。
- [ ] 2.3 共享工作区沿用既有 quota guardrail（超限报 meter + fleet event，不删数据不挡回合）；验证：超限场景。

## 3. agent-fleet-orchestration 接入

- [ ] 3.1 orchestration 段增加可选共享工作区引用，声明同该工作区的岗位视为共享盘；未声明逐字节等价；验证：两岗共读共写、未声明等价。
- [ ] 3.2 handoff 产物路径解析到共享工作区相对路径；非共享 handoff 行为不变；验证：共享场景下游可直接取用产物。

## 4. 萬星借用接入

- [x] 4.1 萬星经借用契约消费工作区服务（2026-12-01）：接入点是 **agent-runner**（萬星对它是借用边界，facade 不直接写共享盘故不需自认领）；runner 读契约名 `WORKSPACE_SERVICE_URL`/`WORKSPACE_SERVICE_TOKEN`（保留 `FD_*` 别名），认领生命周期已在组 2 完成。契约见 `fd-wanxing/.../borrow-shared-agent-workspace`。验证：env 名对齐的测试通过。

## 5. 验收

- [x] 5.1 端到端（2026-11-30 实测）：Mac(claude) + cheap9(claude，经 mesh 网关) + windows(qwen) 三方；Mac/cheap9 各认领一单元并**并发真跑 LLM 往同一共享盘写报告**（两份均落地）；windows 抢 Mac 持有的单元 **denied**（修复 fdmac 的 FDMAC_ROOT 硬编码后）。发现并修复 `fdmac` root 不可配的真缺陷（0.7.1）。
