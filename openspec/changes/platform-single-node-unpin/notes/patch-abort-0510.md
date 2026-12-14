# 未执行 selector 切换 · 2026-12-12 05:09–05:18 CST（lane `bl-platform-single-node-unpin--1.1` 第二轮）

本轮 operator note 要求：把 `deploy/platform` 的 nodeSelector 从 cheap-7 换成 `fd-role=platform-host`，
pod 若 CrashLoop/Pending 则回滚，全绿则勾 1.2。**结论：未执行 patch**，原因如下（均为本机实测）。

## 一、本机复测（05:09–05:17 CST）

| STEP | 命令 | 真实输出 |
|---|---|---|
| acceptance | `kubectl --context cheap describe node cheap-7 \| grep -v 'disk-pressure'` | rc=0；`Taints: <none>`；`DiskPressure False`（LastTransitionTime 04:23:32） |
| 现网 deploy | `kubectl --context cheap get deploy platform -n fd-prod -o jsonpath='{.spec.template.spec.nodeSelector}'` | `{"kubernetes.io/hostname":"cheap-7"}`；replicas=1 ready=1 |
| 现网 pod | `kubectl --context cheap get pods -n fd-prod -o wide` | `platform-57459f5d99-7mzg2 2/2 Running 56m cheap-7` |
| 健康 | `curl http://100.64.0.14:3100/healthz`、`/readyz?probe=alive`、公网 | 200；`{"ready":true,"cells":1,...}`；https 200 |

挂载语义（`kubectl get deploy -n fd-prod platform -o yaml`）：

- `volumes[data] = hostPath {path: /opt/platform, type: Directory}` → 挂到 `/data`
- `volumes[dshhome] = hostPath {path: /opt/patch-dsh-home, type: Directory}` → `/opt/dsh-home`
- `strategy: Recreate`；`hostNetwork: true`

## 二、二节点宿主盘只读实测（ssh root@100.64.0.9 / 100.64.0.15，05:11 CST）

| 节点 | `/opt/platform` | `data/app.db` | `/opt/patch-dsh-home` | 3100/9310 | / 可用 |
|---|---|---|---|---|---|
| cheap-5 | 88M（旧 facet 目录） | **4096 B 空壳**（mtime Aug 11 13:36） | 存在（598M） | 空闲 | 5.4G / 83% |
| cheap-8 | 197M | **无 `data/` 目录** | 存在（空） | 空闲 | 5.8G / 81% |
| cheap-7（对照） | 6.1G（cells 5.1G + data 925M，含 1.5G app.db-wal） | 真库 | — | — | 5.4G / 83% |

⇒ 两个 hostPath 的 `type: Directory` 在 cheap-5/8 **均满足**：目录存在，kubelet 挂载不会失败。

## 三、因果：切 selector 得到的是「空库 Running」，不是 CrashLoop/Pending

1. `Recreate` 先终止 cheap-7 上的现役 pod；
2. 新 pod 按 `fd-role=platform-host` 调度到 cheap-5 或 cheap-8，/opt/platform、/opt/patch-dsh-home 都能挂上；
3. 容器起、healthz 200、`status.phase=Running`、`kubectl rollout status` 绿；
4. 但 `/data/data/app.db` 是 4KB 空壳、`/data/cells`（5.1G）全缺 —— 公网从 502 变成 **200 的空站**。

即：operator note 的回滚触发器「起不来（CrashLoop/Pending）」**在真实故障形态上永远不触发**
（criterion-must-fire-on-real-data，第①条）；点绿了就按 note 勾 1.2，等于把静默空库记成闭环。

## 四、为什么「先切再回滚」也兜不住

- 回滚前的窗口期写入会落到 cheap-5/8 的 hostPath，回滚后即丢（状态分裂）；
- cheap-7 的 1.5G `app.db-wal` 只有在 platform 跑在这份真库上时才会被自身 checkpoint，切走即永久悬空；
- 唯一离机副本 `platform-state-offsite` 自 `2026-12-06T18:26:11Z` 起无成功（近期 Job Failed），
  **没有恢复源**；
- 卡面验收 `kubectl describe node cheap-7 | grep -v 'disk-pressure'` 只是过滤一行文本，恒绿，
  判不了「已解钉」（verification-chain-must-reach-the-judge，第②条）。

## 五、本轮未做（有意）

- 未 patch `deploy/platform`；未改 `fd-infra-deploy`；未删 WAL、未 prune；未动任何集群对象。
- 1.1 / 1.2 保持未勾。

## 六、解除条件（交调度岗 / 主理人）

1. **先加数据哨兵再切**：repo 侧给 platform 加 initContainer
   `[ -s /data/data/app.db ] || exit 1`（或校验 app.db 页数/大小阈值），让空库表现为可见
   CrashLoop → note 里的回滚触发器才在真实数据上会响；之后切 selector 才是「可试的」。
2. **或先让二节点有真数据**：cheap-5/8 现 free 仅 5.4G/5.8G < 6.1G，需清盘/换盘 + 用离机快照
   恢复（勿热拷 app.db+wal），再切 selector；或改 PVC（k3s local-path 仍单节点，需换 storageclass）。
3. **先修 `platform-state-offsite`**（DeadlineExceeded），它是 seeding 与回滚的唯一副本来源。
