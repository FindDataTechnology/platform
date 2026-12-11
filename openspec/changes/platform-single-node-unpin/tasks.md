# 任务：platform-single-node-unpin

- [ ] 1.1 清盘止血（发布岗）：cheap-7 containerd prune + WAL 处置（platform 恢复后 checkpoint）。**注意：死 pod 清理≠服务恢复**——platform 现为 SchedulingFailed（nodeSelector 钉 cheap-7 + disk-pressure taint），taint/selector 未解前 pod 不会起来；公网 502 持续 — **verify**: node Taints 无 disk-pressure，platform pod Running，公网 200（三者齐备才算完成）
- [ ] 1.2 nodeSelector 解钉死（fd-infra-deploy values）：**先加第二节点 nodeAffinity/label 选择、再撤 cheap-7 selector，一次改完**（别经历都选不到的窗口） — **verify**: 驱逐 cheap-7 上 platform，pod 在其他节点 Running；platform-state-offsite CronJob 同步恢复
- [ ] 1.3 cheap-7 image-gc 阈值重定 — **verify**: CronJob 生效，盘维持 <80%

## 注意

- 12 个死 pod 已于 02:44 点名删除（协调者）；WAL 文件 1.5G 是崩溃 pod 未 checkpoint 的
  app.db-wal，直接删除会丢数据——正确路径是 platform 恢复后由其自身 SQLite checkpoint。
- [ ] 5.1 Caddy 上游随 selector 解钉（b7 定位到行）：`fd-infra-deploy/edge/Caddyfile` 的 platform 块 `reverse_proxy 100.64.0.14:3100`（cheap7，已离线）改为多活 `100.64.0.9:3100 100.64.0.13:3100`（cheap5+cheap6；cheap7 剔除）；经 `edge_caddyfile.sh check → apply` 生效 — **verify**: `curl -o /dev/null -w '%{http_code}' https://platform.finddatatech.cloud/api/config` = 200
## 发布岗坐标（b5 取证 03:08，派发时追加）

- 解钉死最小改动点：`fd-infra-deploy/all-services/prod/platform.yaml:63-64`
  `nodeSelector: kubernetes.io/hostname: cheap-7` → label 选择（给 cheap-5/8 打
  `fd-role=platform-host` 后 selector 多节点取值）。**fd-infra-deploy 当前有 UU
  冲突（另一会话在动），必须用独立 worktree 改**。
- 权衡：cheap-7 84% 且 crictl prune 空手（无浅层可回收）；深清有数据风险。
  解钉死到 cheap-5/8 是「不动数据恢复服务」的最短路径——但 platform 用
  hostPath /opt/platform（6.1G 数据），换节点必须 rsync 数据或改 PVC，
  不是纯 YAML 改动。发布岗按此权衡。
- cheap-7 上唯一可安全回收的大件：/opt/platform-backup-scratch 的 1.5G
  app.db-wal（崩 pod 未 checkpoint 的 WAL，**先 sqlite3 checkpoint 不可 rm**）。
