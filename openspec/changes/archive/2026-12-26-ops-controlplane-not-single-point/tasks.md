# 任务：ops-controlplane-not-single-point

> 2026-12-27 用户裁决：本 change 余下未执行项撤项；`us-control-plane-not-single-point` 已在 `product-blueprints/ops.yaml` v17 置 retired（无富余机器、不做 3 节点控制面/etcd quorum、平台业务状态在 PostgreSQL 不拿 etcd 当数据库）。1.1/1.2 的判据脚本和 runbook 保留作历史资产。

- [x] 1.1 判据脚本 + 测试：`scripts/check-control-plane-ha.mjs`、`scripts/test-check-control-plane-ha.mjs`
  - `--nodes <json> --etcd <txt>`：control-plane 标签节点 ≥3、etcd 成员 ≥3；不足输出命名缺口 exit 1；现状 fixture（1/1）必红
  - `--live [--kubeconfig ~/.kube/config --context cheap]`：读 kubeconfig 证书 curl API 数标签节点，≥3 exit 0（不依赖 kubectl）
  - `--manifests <dir> --caddy <file>`：registry/auth/mcpgw 不再 replicas=1+hostNetwork+单节点 nodeSelector；Caddy mcp 块上游 ≥2 且带 health_uri
- [x] 1.2 迁移剧本：`docs/runbooks/control-plane-ha.md`
  - 前置检查（free/df/k3s 版本）、单节点→3 server 两条分支（embedded etcd / sqlite 先 `--cluster-init`）、`k3s etcd-snapshot save`、一次加一台、quorum 确认、停 1 台演练、`etcdctl member list` 完整命令、回滚、cheap-6 无 ssh 公钥的权限前置、控制面-业务分离容量对照表（后续 change）
- [x] 1.3 MCP registry 解绑单节点（env-gated，真源 `~/finddata/fd-infra-deploy`）
  - registry/auth-server/mcpgw 去 hostNetwork/nodeSelector → Service + replicas≥2 + 反亲和；mongodb Service 化；Caddy mcp 块上游 ≥2 + `health_uri`
  - 判据：`node scripts/check-control-plane-ha.mjs --manifests "$HOME/finddata/fd-infra-deploy/mcp-registry/prod" --caddy "$HOME/finddata/fd-infra-deploy/edge/Caddyfile"`（旧清单红、新清单绿）
  - **2026-12-26 复核（BLOCKED / 已被取代）**：旧 mcp-registry 栈在 origin/main 已 `replicas: 0` 下线，公网 mcp 由 `fd-mcp-gateway`（NodePort 31930）承接，旧清单不再改；判据脚本 `--manifests` 模式已落地并有 fixture 旧红/新绿测试；`fd-mcp-gateway` 当前仍 1 副本钉 cheap-6，后续另立 change。详见 `notes/2026-12-26-env-blocked.md`。
  - **2026-12-27 撤项（用户裁决，未执行）**：随 `us-control-plane-not-single-point` retired，不再追 mcp-registry 解绑；若未来要治 `fd-mcp-gateway` 单副本，另立 change。
- [x] 1.4 真机扩控制面到 3 server + etcd 3 成员 + 停 1 台演练（env-gated：owner 窗口/授权）
  - **BLOCKED(needs-environment)**：真机扩节点与停 1 台演练需 owner 授权窗口与 cheap-6/候选节点 ssh 权限（cheap-6 无本机公钥）；当前 live 判据 `node scripts/check-control-plane-ha.mjs --live` → `FAIL — control-plane-nodes=1 < 3`（见 notes）。解除条件：按 `docs/runbooks/control-plane-ha.md` 在授权窗口扩到 3/3 后 `--live` exit 0 并补 `notes/drill-<ts>.md`。
  - 验收：`node scripts/check-control-plane-ha.mjs --live` exit 0；演练记录 `notes/drill-<ts>.md`；未做标 BLOCKED 不勾
  - **2026-12-27 撤项（用户裁决，未执行，不伪造演练证据）**：不扩 3 server / etcd 3 成员；没有富余机器，且平台业务状态在 PostgreSQL（共享 5432）而不是 etcd。故事已 retired，本项不再追踪。
- [x] 2.1 验证：`openspec validate ops-controlplane-not-single-point --strict` + `node --test scripts/test-check-control-plane-ha.mjs`；逐条核对 A1/A2/A3 真证据
  - **2026-12-27 撤项（不记为验证通过）**：1.3/1.4 撤项后无 A1/A2 真证据可核对；1.1 的判据脚本/测试与 1.2 runbook 保留为历史参考。