# 控制面 HA 迁移剧本（ops-controlplane-not-single-point 1.2）

目标：cheap 集群控制面从单节点 cheap-6（1 server + 1 embedded etcd）扩到 ≥3 个 control-plane 节点 / 3 个 etcd 成员，任一整机故障后 5 分钟内 `kubectl` 仍可用；并给出停 1 台演练、回滚与后续控制面-业务分离容量对照。

判据脚本：`scripts/check-control-plane-ha.mjs`

```bash
# 现状（单节点，必然红）
node scripts/check-control-plane-ha.mjs --live; echo "exit=$?"
# 期望：control-plane HA live: FAIL — control-plane-nodes=1 < 3，exit 1

# 3 节点后（绿）
node scripts/check-control-plane-ha.mjs --live; echo "exit=$?"
# 期望：control-plane HA live: OK — control-plane-nodes=3，exit 0
```

## 0. 前置检查与权限

- **权限前置**：cheap-6 当前没有本机 ssh 公钥（本机 `ssh root@100.64.0.13` 不可用），控制面操作由 owner 执行，或先补授权公钥；候选节点需确认 ssh/tailnet 可达。
- 候选节点：cheap-4（100.64.0.8）、cheap-7（100.64.0.14）；避开带业务 hostPath 数据/Already 高负载的节点，最终容量见文末表。
- 每台候选执行（只读）：

```bash
ssh root@<node> 'free -m; df -h / /var/lib/rancher; k3s --version; systemctl is-active k3s || systemctl is-active k3s-agent || true'
# 目标：mem 可用 >= 2Gi、根盘/var/lib/rancher 可用 >= 8Gi、k3s 版本与 cheap-6 一致 v1.36.3+k3s1
```

- 先在 cheap-6 确认当前形态与 quorum：

```bash
ssh root@100.64.0.13 'k3s kubectl get nodes -o wide; systemctl status k3s --no-pager | head -20'
ssh root@100.64.0.13 'ls /var/lib/rancher/k3s/server/db; test -d /var/lib/rancher/k3s/server/db/etcd && echo EMBEDDED_ETCD || echo SQLITE'
```

## 1. 分支选择

### 分支 A：已是 embedded etcd（`.../server/db/etcd` 存在）

1. 先取快照：

```bash
ssh root@100.64.0.13 'k3s etcd-snapshot save --name pre-ha-$(date +%Y%m%d-%H%M%S)'
ssh root@100.64.0.13 'ls -lh /var/lib/rancher/k3s/server/db/snapshots/ | tail -5'
```

2. 一次只加一台（先 cheap-4）：用与 cheap-6 相同的 `K3S_TOKEN`，以 `--server https://100.64.0.13:6443` 加入，保留原角色：

```bash
# 在 cheap-4 上（token 从 cheap-6 的 /var/lib/rancher/k3s/server/node-token 读取，勿打印到日志）
ssh root@100.64.0.8 'mkdir -p /etc/rancher/k3s && cp /etc/rancher/k3s/config.yaml /etc/rancher/k3s/config.yaml.bak-$(date +%Y%m%d-%H%M%S)'
# 清掉旧 agent 配置后以 server 模式启动（按现场实际 token 注入）：
ssh root@100.64.0.8 'read -r TOKEN < /var/lib/rancher/k3s/server/node-token 2>/dev/null || true; echo "token 从 cheap-6 拷贝，禁止写进仓库"'
```

> 操作口径：把 cheap-6 的 `/var/lib/rancher/k3s/server/node-token` 临时拷到 cheap-4（600 权限）后，执行：
> `curl -sfL https://get.k3s.io | K3S_TOKEN_FILE=/etc/rancher/k3s/token K3S_URL=https://100.64.0.13:6443 INSTALL_K3S_EXEC="server" sh -`

3. 等 cheap-4 Ready 并确认 etcd 2 成员（一次只加一台，quorum 先在 1→2，此时停一台仍会失 quorum——必须连续完成第二台）：

```bash
ssh root@100.64.0.13 'k3s kubectl get nodes -o wide'
ssh root@100.64.0.13 'K3S_KUBECONFIG_OUTPUT=/tmp/k3s-admin.yaml k3s kubectl config view --raw >/dev/null 2>&1 || true'
ssh root@100.64.0.13 'k3s etcd-snapshot save --name after-node2-$(date +%Y%m%d-%H%M%S)'
```

4. 再加 cheap-7（同样命令，`K3S_URL=https://100.64.0.13:6443`），然后确认 3/3 与 etcd 成员 3：

```bash
ssh root@100.64.0.13 'k3s kubectl get nodes -l node-role.kubernetes.io/control-plane'
node scripts/check-control-plane-ha.mjs --live; echo "exit=$?"
ssh root@100.64.0.13 'k3s etcdctl --cacert=/var/lib/rancher/k3s/server/tls/etcd/server-ca.crt --cert=/var/lib/rancher/k3s/server/tls/etcd/server-client.crt --key=/var/lib/rancher/k3s/server/tls/etcd/server-client.key --endpoints=https://100.64.0.13:2379,https://100.64.0.8:2379,https://100.64.0.14:2379 member list -w table'
```

### 分支 B：当前是 sqlite（`.../server/db/etcd` 不存在）

1. 先停业务写入窗口并取快照/备份 `/var/lib/rancher/k3s/server/db`。
2. 在 cheap-6 上以 `--cluster-init` 原地迁移到 embedded etcd（先备份 k3s 配置与 db）：

```bash
ssh root@100.64.0.13 'cp -a /var/lib/rancher/k3s/server/db /var/lib/rancher/k3s/server/db.bak-$(date +%Y%m%d-%H%M%S)'
ssh root@100.64.0.13 'k3s etcd-snapshot save --name pre-cluster-init-$(date +%Y%m%d-%H%M%S) 2>/dev/null || true'
# 在 /etc/rancher/k3s/config.yaml 增加 cluster-init: true 后重启 k3s（或安装脚本 K3S_EXEC="server --cluster-init"）
ssh root@100.64.0.13 'systemctl restart k3s && sleep 20 && k3s kubectl get nodes'
ls /var/lib/rancher/k3s/server/db/etcd 2>/dev/null || ssh root@100.64.0.13 'test -d /var/lib/rancher/k3s/server/db/etcd && echo EMBEDDED_ETCD'
```

3. 之后按分支 A 的「一次只加一台」加入 cheap-4、cheap-7。

## 2. 停 1 台演练（含 etcd leader）

3/3 就绪后执行，演练输出落 `openspec/changes/archive/.../ops-controlplane-not-single-point/notes/drill-<ts>.md`（或当时在途 change notes；本行只记事实）：

```bash
# 1) 记录当前状态
kubectl --context cheap get nodes -o wide
kubectl --context cheap get ns | head
ssh root@100.64.0.13 'k3s etcdctl --cacert=/var/lib/rancher/k3s/server/tls/etcd/server-ca.crt --cert=/var/lib/rancher/k3s/server/tls/etcd/server-client.crt --key=/var/lib/rancher/k3s/server/tls/etcd/server-client.key --endpoints=https://100.64.0.13:2379 member list -w table'

# 2) 停掉一台控制面（优先停 etcd leader；演练窗口需 owner 批准，先确认该机无不可中断业务）
ssh root@<victim> 'systemctl stop k3s'
# 3) 5 分钟内反复检查 API/节点/ns（<=1 次短抖动允许）
for i in 1 2 3 4 5; do date; kubectl --context cheap get nodes --request-timeout=10s || echo "retry-$i"; sleep 20; done
kubectl --context cheap get ns --request-timeout=10s
# 4) 恢复
ssh root@<victim> 'systemctl start k3s'
```

验收：5 分钟内 `kubectl get nodes` 与 `kubectl get ns` 仍返回、故障节点 NotReady、记录附真实时间与输出。

## 3. 回滚

- 成员级回滚（还在窗口内，quorum 仍在）：在健康节点执行
  `k3s etcdctl --cacert=... --cert=... --key=... --endpoints=... member remove <MEMBER_ID>`
  （用 `etcdctl member list` 的 ID），然后目标节点 `systemctl stop k3s && systemctl disable k3s`，恢复其原 agent 配置。
- 快照恢复：`k3s server --cluster-reset --cluster-reset-restore-path=/var/lib/rancher/k3s/server/db/snapshots/<snapshot>`，恢复后重新确认 `control-plane-nodes` 与 etcd 成员数，并重跑判据脚本。
- 任何回滚后都要跑 `node scripts/check-control-plane-ha.mjs --live; echo "exit=$?"` 记录真实结果。

## 4. MCP registry 去单点（1.3 背景与现状）

- 旧 `mcp-registry/prod`（registry / auth-server / mcpgw / mongodb）已在 origin/main 处于 `replicas: 0` 下线，公网 `mcp.finddatatech.cloud` 由 `fd-mcp-gateway`（NodePort 31930 / Caddy `reverse_proxy 100.64.0.13:31930`）承接；旧栈 HA 化不再作为本 change 的交付项。
- 判据仍保留 `--manifests <dir> --caddy <file>` 模式：要求 registry/auth-server/mcpgw 各 ≥2 副本、无 hostNetwork、无单节点 nodeSelector、带 podAntiAffinity + Service，且 Caddy `mcp` 块 reverse_proxy 上游 ≥2 且带 `health_uri`。
- 后续若把 `fd-mcp-gateway` 也做多副本，需另立 change（当前它仍单副本钉 cheap-6，是控制面之外的独立单点）。

## 5. 控制面-业务分离容量对照（明确后续 change）

| 项目 | 现状 | 3 控制面后目标 | 说明 |
| --- | --- | --- | --- |
| control-plane/etcd 节点 | 1（cheap-6） | 3（cheap-6 + cheap-4 + cheap-7） | 每台 etcd 至少留 1 个 CPU / 2Gi 内存 / 20Gi 盘 |
| cheap-6 业务 Pod | 约 20 个（24%） | 逐步打 taint / 迁出 | 控制面-业务分离留后续独立 change |
| 候选节点可分配内存 | cheap-4 / cheap-7 现场 `free -m` 为准 | 每台控制面 >= 2Gi 可用 | 不足则先扩容/清盘再纳入 |
| 控制面重启影响 | 全集群 API 失联 | 容忍 1 台故障 | 5 分钟内 `kubectl` 可用；etcd 3 成员容忍 1 故障 |