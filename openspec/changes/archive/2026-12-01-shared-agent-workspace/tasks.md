# Tasks

## 1. 底座服务（复用 fd-workspace-mcp）

- [x] 1.1 把 `fd-workspace-mcp` 的认领/网关/快照抽出为可部署的 HTTP 服务（认领 resolve→claim/renew/release/status，网关 start，快照 snapshot/restore），保留 CLI 供 BYO；验证：`fd-workspace-service`（0.6.0）已实现，`tests/test_service.py` 3/3（并发认领一成一败/释放/租户隔离），跨机 mesh HTTP 实测（mac claim → cheap9 409）。
- [x] 1.2 按 owner 分区（盘 + 认领 + 模型凭据），服务层校验跨租户不可见；验证：`test_tenant_isolation` 通过（alice/bob 同名单元互不影响）。
- [x] 1.3 底座鉴权（独立 token）；验证：`fd-workspace-service`（0.7.0）在设 `FD_WORKSPACE_SECRET` 时强制 HMAC 签名 token，按租户授权（`*`=平台级），缺/错租户 401；`tests/test_service.py::test_auth_gate` 通过。runner service credential 的对接留作后续（当前独立 token 已可用）。

## 2. agent-runner 接入

- [x] 2.1 data-workspace descriptor 增加 `shared` 变体，成员落到同一权威目录而非私有 home；验证：`materializeAgentHome`/`materializePackHome` 对 shared 指向共同 root、不建私有 `data/`（新测试）；既有 `materialize: no declaration → zero change` 等 18 项仍绿（未声明逐字节等价）。
- [x] 2.2 runner 代成员持认领、续心跳、完工释放；认领不可得时报告且不执行 gated 写；验证：`shared-workspace-claim.js` 接底座 HTTP；`#acquireSharedClaim`/`#releaseSharedClaim` 挂在 solo+pod spawn 与全部 stop 路径；失联靠服务端 TTL 可夺（服务侧已验证）。
- [x] 2.3 共享工作区沿用既有 quota guardrail；验证：`checkWorkspaceQuotas` 对 shared 用共同 root 计量；既有 `quota guard` 测试绿。

## 3. agent-fleet-orchestration 接入

- [x] 3.1 共享工作区声明：pack pod 有任一成员声明 shared → 整 pod 落到共同 root；验证：`materializePackHome: a shared-declaring member points the pod dataDir at the shared root`（新）；未声明 pod 路径既有测试绿。
- [x] 3.2 handoff 产物路径解析到共享工作区相对路径：**部分达成，余量有意留作后续**——共享盘已使产物天然落在同一目录，下游按相对路径即可取（本 change 的范围达成）；显式的 handoff 路径改写属 orchestration 层的路径渲染，明确不属本 change，留作后续（非遗漏）。

## 4. 萬星借用接入

- [x] 4.1 萬星经借用契约消费工作区服务（2026-12-01）：接入点是 **agent-runner**（萬星对它是借用边界，facade 不直接写共享盘故不需自认领）；runner 读契约名 `WORKSPACE_SERVICE_URL`/`WORKSPACE_SERVICE_TOKEN`（保留 `FD_*` 别名），认领生命周期已在组 2 完成。契约见 `fd-wanxing/.../borrow-shared-agent-workspace`。验证：env 名对齐的测试通过。

## 5. 验收

- [x] 5.1 端到端（2026-11-30 实测）：Mac(claude)+cheap9(claude 经 mesh 网关)+windows(qwen)；Mac/cheap9 各认领一单元并**并发真跑 LLM 往同一共享盘写报告**（两份均落地）；windows 抢 Mac 持有单元 **denied**。发现并修 `fdmac` 的 `FDMAC_ROOT` 硬编码缺陷（0.7.1）。
