# Tasks

## 1. 底座服务（复用 fd-workspace-mcp）

- [x] 1.1 把 `fd-workspace-mcp` 的认领/网关/快照抽出为可部署的 HTTP 服务（认领 resolve→claim/renew/release/status，网关 start，快照 snapshot/restore），保留 CLI 供 BYO；验证：`fd-workspace-service`（0.6.0）已实现，`tests/test_service.py` 3/3（并发认领一成一败/释放/租户隔离），跨机 mesh HTTP 实测（mac claim → cheap9 409）。
- [x] 1.2 按 owner 分区（盘 + 认领 + 模型凭据），服务层校验跨租户不可见；验证：`test_tenant_isolation` 通过（alice/bob 同名单元互不影响）。
- [ ] 1.3 底座鉴权（复用 runner service credential 或独立 token，见 design Open Questions）；验证：未授权请求被拒。（**待定**：目前服务未加鉴权层，需与 runner service credential 对齐后补）

## 2. agent-runner 接入

- [ ] 2.1 data-workspace descriptor 增加 `shared` 变体，成员落到同一权威目录而非私有 home；验证：两成员写读同一文件；未声明 shared 的部署通过既有等价测试（逐字节）。
- [ ] 2.2 runner 代成员持认领、续心跳、完工释放；认领不可得时报告且不执行 gated 写；验证：冲突认领被拒、崩溃成员租约到期后可夺、正常完工立即可再认领。
- [ ] 2.3 共享工作区沿用既有 quota guardrail（超限报 meter + fleet event，不删数据不挡回合）；验证：超限场景。

## 3. agent-fleet-orchestration 接入

- [ ] 3.1 orchestration 段增加可选共享工作区引用，声明同该工作区的岗位视为共享盘；未声明逐字节等价；验证：两岗共读共写、未声明等价。
- [ ] 3.2 handoff 产物路径解析到共享工作区相对路径；非共享 handoff 行为不变；验证：共享场景下游可直接取用产物。

## 4. 萬星借用接入

- [ ] 4.1 萬星经借用契约（HTTP + env 可重指）消费工作区服务，不做进程内耦合；验证：wanxing-facade/runner 经契约取得认领与网关地址，无本仓代码路径改动到服务内部。

## 5. 验收

- [ ] 5.1 端到端：一台宿主 + 至少两台异构成员（跨 OS/harness）在共享工作区上并发迭代一个需求，认领互斥、改动全部落地、模型经网关统一接入；验证：三机 claim 一成一败、合并后测试全绿、跨 Python/OS 版本一致。
