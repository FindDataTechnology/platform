# 2026-12-26 实施与阻断记录

## 已完成（codeable）

- 1.1 `scripts/check-control-plane-ha.mjs` + `scripts/test-check-control-plane-ha.mjs`：
  - `node --test scripts/test-check-control-plane-ha.mjs` → 8 pass / 0 fail（fixture 1/1 判红点名 `control-plane-nodes=1 < 3`、`etcd-members=1 < 3`；3/3 判绿；旧 manifests 判红、新 manifests 判绿；缺 health_uri 判红）。
  - `node scripts/check-control-plane-ha.mjs --live` → `control-plane HA live: FAIL — control-plane-nodes=1 < 3`，exit 1（真实 kubeconfig cheap 证书 curl /api/v1/nodes）。
  - `node scripts/check-control-plane-ha.mjs --manifests "$HOME/finddata/fd-infra-deploy/mcp-registry/prod" --caddy "$HOME/finddata/fd-infra-deploy/edge/Caddyfile"` → 当前本机工作树（未提交的 HA 版本）exit 0；origin/main 旧清单仍是 replicas:1 + hostNetwork + 单上游，会 exit 1（已由 fixture 覆盖）。
- 1.2 `docs/runbooks/control-plane-ha.md`：含前置检查、embedded etcd / sqlite `--cluster-init` 两分支、`k3s etcd-snapshot save`、一次加一台、quorum 确认、停 1 台演练、完整 `etcdctl member list` 命令、回滚、cheap-6 无 ssh 公钥权限前置、控制面-业务分离容量表。

## 阻断 / 实况

- 1.3（旧 MCP registry 解绑）：origin/main 已把 mcp-registry 四处（registry/auth-server/mcpgw/mongodb）`replicas: 0` 下线；线上 `mcp.finddatatech.cloud` 由 `fd-mcp-gateway`（NodePort 31930，Caddy 已改 `reverse_proxy 100.64.0.13:31930`）承接；旧栈 HA 化不再执行。判据 `--manifests` 模式保留供未来检查。`fd-mcp-gateway` 当前 `1` 副本且 nodeSelector 钉 `cheap-6`，仍是单点，留后续独立 change。
- 1.4（真机扩 3 控制面 + etcd 3 成员 + 停 1 台演练）：**BLOCKED(needs-environment)**。当前 `kubectl --context cheap get nodes` 只有 cheap-6 带 control-plane,etcd 标签；cheap-6 无本机 ssh 公钥，扩节点与停 1 台演练需要 owner 授权窗口/ssh 权限。解除条件：按 runbook 完成 3/3，`node scripts/check-control-plane-ha.mjs --live` exit 0，并补 `notes/drill-<ts>.md`。
