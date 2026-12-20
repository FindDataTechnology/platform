# 任务：ops-controlplane-not-single-point

- [ ] 1.1 判据脚本 + 测试：`scripts/check-control-plane-ha.mjs`、`scripts/test-check-control-plane-ha.mjs`
  - `--nodes <json> --etcd <txt>`：control-plane 标签节点 ≥3、etcd 成员 ≥3；不足输出命名缺口 exit 1；现状 fixture（1/1）必红
  - `--live [--kubeconfig ~/.kube/config --context cheap]`：读 kubeconfig 证书 curl API 数标签节点，≥3 exit 0（不依赖 kubectl）
  - `--manifests <dir> --caddy <file>`：registry/auth/mcpgw 不再 replicas=1+hostNetwork+单节点 nodeSelector；Caddy mcp 块上游 ≥2 且带 health_uri
- [ ] 1.2 迁移剧本：`docs/runbooks/control-plane-ha.md`
  - 前置检查（free/df/k3s 版本）、单节点→3 server 两条分支（embedded etcd / sqlite 先 `--cluster-init`）、`k3s etcd-snapshot save`、一次加一台、quorum 确认、停 1 台演练、`etcdctl member list` 完整命令、回滚、cheap-6 无 ssh 公钥的权限前置、控制面-业务分离容量对照表（后续 change）
- [ ] 1.3 MCP registry 解绑单节点（env-gated，真源 `~/finddata/fd-infra-deploy`）
  - registry/auth-server/mcpgw 去 hostNetwork/nodeSelector → Service + replicas≥2 + 反亲和；mongodb Service 化；Caddy mcp 块上游 ≥2 + `health_uri`
  - 判据：`node scripts/check-control-plane-ha.mjs --manifests "$HOME/finddata/fd-infra-deploy/mcp-registry/prod" --caddy "$HOME/finddata/fd-infra-deploy/edge/Caddyfile"`（旧清单红、新清单绿）
- [ ] 1.4 真机扩控制面到 3 server + etcd 3 成员 + 停 1 台演练（env-gated：owner 窗口/授权）
  - 验收：`node scripts/check-control-plane-ha.mjs --live` exit 0；演练记录 `notes/drill-<ts>.md`；未做标 BLOCKED 不勾
- [ ] 2.1 验证：`openspec validate ops-controlplane-not-single-point --strict` + `node --test scripts/test-check-control-plane-ha.mjs`；逐条核对 A1/A2/A3 真证据