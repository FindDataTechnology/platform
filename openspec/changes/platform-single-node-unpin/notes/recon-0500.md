# 现场侦察 · 2026-12-12 05:02–05:05 CST（lane `bl-platform-single-node-unpin--1.1`）

机器：本机（macOS）→ tailscale → k3s `cheap` 集群；kubectl context `cheap`。

## 执行了什么

| STEP | 命令 | 输出要点 |
|---|---|---|
| acceptance | `kubectl --context cheap describe node cheap-7 \| grep -v 'disk-pressure'` | `Taints: <none>`；`DiskPressure False`（LastTransitionTime `04:23:32`）；rc=0 |
| 1 | `kubectl --context cheap label node cheap-5 fd-role=platform-host --overwrite` | `node/cheap-5 not labeled`（已同值，未变更） |
| 2 | `kubectl --context cheap label node cheap-8 fd-role=platform-host --overwrite` | `node/cheap-8 not labeled`（已同值，未变更） |
| 3 | `kubectl --context cheap get nodes -l fd-role=platform-host` | `cheap-5 Ready`、`cheap-8 Ready`；两台 `DiskPressure=False` |

## 现场事实

- platform：`deploy/platform 1/1`，pod `platform-57459f5d99-7mzg2 2/2 Running`（cheap-7，49m）；
  `nodeSelector` 仍为 `{"kubernetes.io/hostname":"cheap-7"}`（`all-services/prod/platform.yaml:63`）。
- 健康：`http://100.64.0.14:3100/healthz` → 200；`/readyz?probe=alive` → `{"ready":true,"cells":1,...}`；
  `https://platform.finddatatech.cloud/` → 200。1.1 的 verify 三件（无 disk-pressure taint / pod Running / 公网 200）当前齐备，但归属发布岗且为环境门卡，本轮不勾。
- `platform-state-offsite`：`lastSuccessfulTime=2026-12-06T18:26:11Z`，最近 3 个作业 Failed；
  今日 02:25 作业 `platform-state-offsite-29950225` 的失败原因是
  `Job was active longer than specified deadline`（`DeadlineExceeded`）——1.2 verify 里「CronJob 同步恢复」前提不成立。

## 1.2 停手点：STEP4/STEP0 未执行（会静默切到空库）

ssh 逐节点实测 `/opt/platform`：

| 节点 | 体积 | `data/app.db` | 可用盘 |
|---|---|---|---|
| cheap-7 | 6.1G（`cells/` 5.1G、`data/` 925M） | 有 | 5.4G free / 83% |
| cheap-5 | 88M | **无该路径** | 7.7G free / 75% |
| cheap-8 | 197M | **无该路径** | 6.4G free / 79% |

因果链：

1. 只推 `nodeSelector: {fd-role: platform-host}`（STEP0）也会生效：ArgoCD `all-services-prod`
   `automated.selfHeal=true`、源 `gitee:fd-infra-deploy@main`、path `all-services/prod`
   （`argocd/app-all-services-prod.yaml:85-88`）；README 记 github→gitee 镜像每 30 分钟。
   即：推 main 后 ≤30 分钟内自动 Recreate，**不需要** STEP4 手工 patch。
2. `strategy: Recreate` + `hostPath: {path: /opt/platform, type: Directory}`：
   目录在 cheap-5/8 **存在但空**，kubelet 挂载不会失败 ⇒ pod 正常起、`/healthz` 200、
   `status.phase=Running` 会绿，但 `data/app.db` 与 5.1G cells 全缺。
3. 仓库自己写着同一结论：`all-services/prod/platform-state-backup.yaml:192`
   「与 platform 同节点：数据是这个节点的 hostPath，换节点只会得到空目录。」
4. 1.2 的验收 `get pods -l app=platform --field-selector status.phase=Running`
   在空库状态下**同样绿** —— 判据在真实危险上触发不了（criterion-must-fire-on-real-data）。
5. cheap-7 的 1.5G WAL 只能在 platform 跑在**这份 app.db 上**时被 checkpoint；切到空节点等于把
   真库/WAL 永久留在 cheap-7，platform 另起新库（状态分裂）。

## 解除条件（交调度岗 / 主理人）

1. **二节点数据就位**：先在 cheap-5（或 cheap-8）预置 `/opt/platform`（6.1G；当前 free 仅 7.7G/6.4G，
   需先清盘或换盘），用 `platform-state-backup` 的离机快照恢复（勿热拷 app.db+cells），再切 selector；或改 PVC。
2. **或先加数据哨兵**：initContainer `[ -s /data/data/app.db ] || exit 1`，让空目录表现为 CrashLoop
   （可见、可回滚），而不是静默空库起服务；之后再切 selector。
3. **先修 `platform-state-offsite`**（DeadlineExceeded：核对 `activeDeadlineSeconds` 与 6.1G 体量/推速）；
   它是回滚与新节点 seeding 的唯一副本来源。

## 未做（有意）

- 未 patch `deploy/platform`；未改/未 push `fd-infra-deploy`（该仓当前工作树还有 6 个 `UU` 冲突文件，
  按 `tide-repo-discipline ⑤` 不得在共享脏树上动手）。
- 未动节点 taint/label 以外的任何集群对象；未删 WAL、未 prune。
