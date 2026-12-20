# 事故 2026-12-19~20：cheap-6 控制面整机离线 37.7 小时——14 个公网域名 502/503、MCP registry 消失、外部哨兵静默 5 天

> 记录者：主会话只读排查（2026-12-20 20:4x–21:0x CST），按 `tide-operator` 的证据格式落盘
> 状态：**已恢复**（主人带外恢复 cheap-6 / cheap-5；12-20 20:55 CST cheap-6 重新上线、6443 可连；21:0x 8/8 节点 Ready）；残留服务见「恢复后快照」
> 相关 change（已进提案池）：`ops-external-probe-operator-cards` · `ops-sentinel-sustained-red` · `tide-operator-outage-playbook` · `ops-controlplane-not-single-point`

## 一分钟版

| | |
|---|---|
| 影响 | cheap k3s 集群**唯一控制面 + etcd** 节点 cheap-6（100.64.0.13）自 12-19 07:11:52 离线到 12-20 ~20:52（≈37.7h）；cheap-5（100.64.0.9）自 12-18 17:32:25 离线（≈51.4h） |
| 暴露面 | 44 个公网入口实测：**9 个 502**（auth / auth-admin / bastion / craw / im / lago / law-api / paas-admin / platform）、**5 个 503**（bot / demo / desk / lawbench / paas）、hook 无解析；`mcp.finddatatech.cloud` 502（registry 钉在 cheap-6:18080）→ 依赖它的发布门 fail-closed 503（岗位包 v6 因此发不出去） |
| 为什么没人知道 | 告警链全在集群内（fd-prod CronJob：node-health-alerts / edge-probe 等）→ 控制面停摆它们也不跑；外部 disk-sentinel 从 12-15 起 `ok=false` 后「状态未变不发信」静默 5 天 |
| 怎么发现 | 主人问「线上的服务好像很多都出了问题」→ 只读排查（tailscale / ssh / 公网探针 / 日志 / k8s API） |
| 恢复 | 主人带外恢复 cheap-6 → cheap-5；12-20 20:55 起 tailscale active、6443 open、mcp 302/401 恢复；21:0x 8/8 节点 Ready |

## 判据命令与真实输出（取证）

### 1) 节点在线（tailscale）

事故中（12-20 20:48:45 CST 实测）：

```
$ tailscale status | grep -E 'cheap5|cheap6'
100.64.0.9   cheap5   finddata  linux  offline, last seen 2d ago
100.64.0.13  cheap6   finddata  linux  offline, last seen 1d ago
```

恢复后（21:0x）：两条都 `active; relay "cheap1"`（`tailscale status --json` → `Online: true`）。

### 2) 控制面端口

```
$ nc -z -G 3 100.64.0.13 6443
事故中：超时 / 无响应
恢复后：Connection to 100.64.0.13 port 6443 succeeded!
```

### 3) 集群节点（经本机 `~/.kube/config` context `cheap` → `https://100.64.0.13:6443`）

事故中：API 超时（`kubectl --kubeconfig /etc/rancher/k3s/k3s.yaml --server https://100.64.0.13:6443 ...` 在 cheap1 上也 502/`connection timed out`）。

恢复后（21:0x，GET `/api/v1/nodes`）：

```
cheap-4                  Ready=True kubelet=v1.36.3+k3s1
cheap-5                  Ready=True kubelet=v1.36.3+k3s1
cheap-6                  Ready=True kubelet=v1.36.3+k3s1
cheap-7                  Ready=True kubelet=v1.36.3+k3s1
cheap-8                  Ready=True kubelet=v1.36.3+k3s1
liuliangdmh1xr0w9ryu     Ready=True kubelet=v1.36.3+k3s1
liuliangjkiimypbdzxa     Ready=True kubelet=v1.36.3+k3s1
liuliangth1zdmvyyvr0     Ready=True kubelet=v1.36.3+k3s1
```

（恢复瞬间 20:56 的快照：cheap-5 还是 `Ready=Unknown`，其余 7 台 True。）

### 4) 存活 agent 节点的 k3s-agent 日志（cheap4 / cheap7 / cheap8）

```
level=error msg="Failed to connect to proxy" error="dial tcp 100.64.0.13:6443: connect: connection timed out"
level=error msg="Failed to connect to proxy; reconnecting..."
... couldn't get configMap ... timed out waiting ...
```

（crictl 状态：cheap4 16 容器 / 15 非 Running；cheap8 21 容器 / 21 非 Running；cheap7 4 容器 / 3 非 Running。）

### 5) 边缘 Caddy 上游（cheap1 `/etc/caddy/Caddyfile:152-157`）

```
# --- MCP Gateway Registry k8s live stack (mcp.finddatatech.cloud) ---
# 2026-11-12: registry re-deployed onto cheap-6 (hostNetwork + nodeSelector cheap-6),
# so it listens on 100.64.0.13:18080 only. Do NOT add the old cheap-8 address back ...
reverse_proxy 100.64.0.13:18080
```

### 6) 公网入口实测（15 个关键域名 + mcp）

| 域名 | 事故中（20:48–20:52） | 恢复中（20:58） | 21:05 快照 |
|---|---|---|---|
| auth-admin / auth / im / paas-admin | 502 | 502 | **502（残留）** |
| bastion | 502 | 502 | 404（已恢复） |
| craw / platform / paas | 502 / 502 / 503 | 200 / 200 / 200 | 200 |
| lago / bot / law-api | 502 / 503 / 502 | 200 / 200 / 404 | 200 / 200 / 404 |
| demo / desk / lawbench | 503 | 503 | **503（残留）** |
| hook | 000（DNS 无解析） | 000 | 000（既有） |
| mcp（根路径） | 502（Anonymous 302 之前） | 302（正常跳转） | 302 |
| `mcp.finddatatech.cloud/api/servers` | **502**（3.5s 超时） | **401**（服务已回，需鉴权） | 401 |

44 域全量事故快照：200 × ~24（baiye、bench、connector、erp、facet、juchuang、law、lex、marketing、memory、paper、qicai、router、shilun、token、wanxing、wire、yongyi、zhengxin、zhesi、zhiyu …）；301 × 2（agent、skills）；302 × 3（cms、file-console、mcp）；401 lawbench-mcp；403 file；410 jenkins；**502 × 9；503 × 5；000 hook**。

### 7) 外部哨兵（Mac LaunchAgent，每 2h）

```
$ cat ~/.finddata/disk-sentinel-state.json
{"ok": false, "at": "2026-12-15T00:37Z"}

$ tail -4 ~/.finddata/logs/disk-sentinel.log
[2026-12-20T10:19Z] gate rc=2 ok=False
[2026-12-20T10:19Z] 状态未变（ok=False），不发信
  ⚠ <整个集群>  Ready 但读不到 stats/configz——**不算通过**
  0 台读到，0 台越线，1 台判不出，0 台离线
```

`disk-sentinel-runs.log` 自 12-18 19:06Z 起每 2h `rc=1`。`state.at` 停在 12-15 08:37（本地）——之后 5 天没有一封通知。

### 8) 运维岗台账（`~/.facet/tide.db`）

```
$ sqlite3 ~/.facet/tide.db "select kind,count(*) from task_ledger group by kind"
implement|670
review|573
verify|199
（operate = 0）

$ sqlite3 ~/.facet/tide.db "select task_id,kind,status from task_ledger where change_id='tide-operator-dispatch-channel'"
bl-tide-operator-dispatch-channel--1.1|implement|ready
bl-tide-operator-dispatch-channel--2.1|implement|queued
bl-tide-operator-dispatch-channel--2.2|review|queued
bl-tide-operator-dispatch-channel--3.1|implement|queued
bl-tide-operator-dispatch-channel--3.2|verify|queued
bl-tide-operator-dispatch-channel--merge|review|queued
```

## 时间线（CST）

| 时间 | 事件 |
|---|---|
| 12-18 17:32:25 | cheap-5 离线（tailscale LastSeen） |
| 12-19 07:11:52 | cheap-6 离线（tailscale LastSeen）→ 集群控制面消失 |
| 12-19 21:45 | `tide-operator-dispatch-channel` change 建档（6 卡：1 张 ready，其余 queued；`operate` 卡 0 张，operator 从未真跑过） |
| 12-20 20:4x | 主人指出「线上服务好像很多都出了问题」→ 只读排查开始 |
| 12-20 20:48 | tailscale：cheap6/cheap5 offline；`mcp api` 502；14 个域名 502/503 |
| 12-20 ~20:52 | 主人带外恢复 cheap-6 |
| 12-20 20:55 | cheap6 `active`；6443 open；`mcp api` 401（不再是 502） |
| 12-20 20:56 | API 直连：cheap-4/6/7/8 Ready=True，cheap-5 Unknown |
| 12-20 ~20:57 | 主人告知 cheap-5 恢复中 → 随后 cheap-5 `active` |
| 12-20 21:0x | 8/8 节点 Ready；多数域名 200；残留 502 auth-admin/auth/im/paas-admin、503 demo/desk/lawbench（21:05 快照） |

## 根因链

1. **单点结构**：cheap-6 是 cheap k3s 唯一 server（控制面 + etcd），同时压着约 20 个业务 Pod；MCP registry 栈（registry / auth / mcpgw / mongod，hostNetwork）被 `nodeSelector` 钉死在 cheap-6（`100.64.0.13:18080`），Caddy 也只有它一个上游。
2. **整机离线**：cheap-6 ssh 22 / 6443 均不通、tailscale 掉线 37.7h（宿主层原因待云控制台日志确认，本次未取证到）。
3. **级联**：存活 agent 节点的 k3s-agent 连不上 `100.64.0.13:6443`（`Failed to connect to proxy; reconnecting`）→ 调度器 / 控制器 / EndpointSlice 冻结 → 已挂节点上的 Pod 无法重建、端点不更新 → 多上游 Caddy 轮询到死上游或健康检查全灭 → 502/503；registry 单上游直连 dead host → 502。
4. **告警与故障同命运**：`node-health-alerts`、`edge-probe` 都是 fd-prod 的 CronJob，控制面停 → 调度停 → 不告警、不生成运维卡。
5. **外部哨兵被自己的去重静默**：`disk-sentinel` 12-15 起 `ok=false`，但「只在 ok 翻转时发信」让它连续 5 天「状态未变（ok=False），不发信」。
6. **运维岗没有入口也没有手册**：`tide-operator` 只有 persona 与一份 DiskPressure/OOM 的 playbook；派发通道 change 12-19 才建档，台账 `operate` 卡 = 0；playbook 缺「控制面 / 节点整机离线」类。

## 处置步骤

### 已做（只读，未改任何配置）

- tailscale 状态；公网 44 域 HTTP 探测；ssh cheap1/3/4/7/8 只读查看 k3s-agent 日志、crictl、Caddyfile；Mac 侧 disk-sentinel 日志/状态；`~/.facet/tide.db` 台账查询；经本机 kubeconfig 直连 k8s API 复核节点与 Pod。
- 未在集群内做任何写操作（重启 / 关机 / 带外管理类操作本会话没有权限，也未被授权）。

### 恢复（主人执行，带外）

- 带外恢复 cheap-6 → cheap-5（见时间线）。

### 恢复后验证（按顺序）

1. `tailscale status | grep -E 'cheap5|cheap6'` → 均为 `active`。
2. `nc -z 100.64.0.13 6443` → succeeded。
3. `kubectl get nodes` → 8/8 Ready=True（21:0x 已验）。
4. 清 `Terminating` / `ContainerStatusUnknown` 尸体 Pod（cheap4/7/8 上的非 Running 容器应为 0 或仅瞬时状态）。
5. 复测上表 15 域名 + `mcp.finddatatech.cloud/api/servers`：残留 502 auth-admin/auth/im/paas-admin、503 demo/desk/lawbench 要逐个看到 200。
6. mcp registry 回来后重发岗位包 v6（发布门恢复）。

## 回滚方式

- 本记录无生产改动，无需回滚。
- 若恢复后需要回退节点层变更：先取 cheap6 的 etcd 快照（`/var/lib/rancher/k3s/server/db/snapshots/`），再按 k3s 官方 `k3s server --cluster-reset` 流程，且**只由人执行**（禁止 agent 在集群内盲动）。

## 结论（三行）

- **看到什么**：cheap-6（唯一控制面+etcd+registry 宿主）整机离线 37.7h → 14 个公网域名 502/503、mcp registry 502；集群内告警随之停摆；外部 disk-sentinel 静默 5 天；运维岗无卡可派（`operate`=0）。
- **做了什么**：只读取证 + 等主人带外恢复；未做任何写操作。
- **验证了什么**：恢复后 8/8 节点 Ready、tailscale active、6443 open、mcp 302/401、多数域名 200；残留 7 个域名见 21:05 快照。

## report_status（operator 契约槽位）

- `incidents_seen`: ["cheap-6 控制面整机离线 2026-12-19 07:11:52 CST → 2026-12-20 ~20:52 CST（≈37.7h）", "cheap-5 离线 2026-12-18 17:32:25 CST → 2026-12-20 ~20:57 CST（≈51.4h）", "外部 disk-sentinel 静默 5 天（state 停在 2026-12-15T00:37Z）"]
- `actions_taken`: ["只读排查：tailscale / ssh 各节点 / 公网探针 / 日志 / k8s API", "无写操作；恢复由主人带外完成"]
- `evidence_paths`: ["docs/incident-2026-12-20-cheap6-control-plane-outage.md", "~/.finddata/logs/disk-sentinel.log", "~/.finddata/disk-sentinel-state.json", "cheap1:/etc/caddy/Caddyfile:152-157"]
- `escalated`: ["主人：带外恢复 cheap-6 / cheap-5（已做）", "4 个后续 change（见下）"]

## 未完成 / 后续 change（已进 Tide 提案池）

1. `ops-external-probe-operator-cards` — 集群外探针把故障直接开成 operator 卡（不依赖集群内 CronJob）。
2. `ops-sentinel-sustained-red` — 外部哨兵持续红按 12h 节奏重发、恢复必达、发送失败不推进状态。
3. `tide-operator-outage-playbook` — operator 补「控制面 / 节点整机离线」playbook：外部判据命令、升级对象、带外动作清单、证据格式。
4. `ops-controlplane-not-single-point` — k3s 控制面 3 节点 etcd 法定人数；MCP registry 解绑单节点（多副本或多上游 + 健康检查）。