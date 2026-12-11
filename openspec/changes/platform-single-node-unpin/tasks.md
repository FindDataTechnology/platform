# 任务：platform-single-node-unpin

- [x] 1.1 清盘止血（发布岗）：cheap-7 containerd prune + WAL 处置（platform 恢复后 checkpoint）。**注意：死 pod 清理≠服务恢复**——platform 现为 SchedulingFailed（nodeSelector 钉 cheap-7 + disk-pressure taint），taint/selector 未解前 pod 不会起来；公网 502 持续 — **verify**: node Taints 无 disk-pressure，platform pod Running，公网 200（三者齐备才算完成）
  - **2026-12-12 03:11–03:20 CST 执行**：① `journalctl --vacuum-size=50M` 释放 72M；② containerd 删 4 个过期 lease（`ctr -n k8s.io leases delete 410281121-cGMz 511373131-6pUb 723351212-botl 900546345-fbEI`，gc.expire 已于 02:42 过期）触发 GC：content 2.2G→1.4G、snapshots 8.9G→4.0G（随后 platform 镜像重新 unpack 至 7.7G，属在用）；③ 清 `/opt/platform-backup-scratch` 残留 1.5G（来源见注意第 2 条）。
  - **验证**：`kubectl --context cheap describe node cheap-7 | grep -v 'disk-pressure'` rc=0；`... | grep -c 'disk-pressure'` = 0（Taints 空）；DiskPressure=False（03:13:40 CST 翻转）、Ready=True；`platform-57459f5d99-nvm24` 2/2 Running；`curl https://platform.finddatatech.cloud/` = HTTP 200（0.22s）。根盘 84%（4.9G avail）→ 77%（7.0G avail）。
- [ ] 1.2 nodeSelector 解钉死（fd-infra-deploy values）：**先加第二节点 nodeAffinity/label 选择、再撤 cheap-7 selector，一次改完**（别经历都选不到的窗口） — **verify**: 驱逐 cheap-7 上 platform，pod 在其他节点 Running；platform-state-offsite CronJob 同步恢复
- [ ] 1.3 cheap-7 image-gc 阈值重定 — **verify**: CronJob 生效，盘维持 <80%

## 注意

- 12 个死 pod 已于 02:44 点名删除（协调者）；WAL 文件 1.5G 是崩溃 pod 未 checkpoint 的
  app.db-wal，直接删除会丢数据——正确路径是 platform 恢复后由其自身 SQLite checkpoint。
- [ ] 5.1 Caddy 上游随 selector 解钉（b7 定位到行）：`fd-infra-deploy/edge/Caddyfile` 的 platform 块 `reverse_proxy 100.64.0.14:3100`（cheap7，已离线）改为多活 `100.64.0.9:3100 100.64.0.13:3100`（cheap5+cheap6；cheap7 剔除）；经 `edge_caddyfile.sh check → apply` 生效 — **verify**: `curl -o /dev/null -w '%{http_code}' https://platform.finddatatech.cloud/api/config` = 200
- **1.1 执行备注（2026-12-12 03:20）**：
  - `1da519d4c1c0bf89.app.db-wal` 实为 platform-state-backup CronJob 的 `/scratch` 暂存残留
    （fd-infra-deploy `all-services/prod/platform-state-backup.yaml:296-306`：`.backup` 到
    `/scratch/<cell>.app.db`，第 301 行 UPDATE 该暂存库产生 -wal，处理完 `rm -f`）。
    取证：WAL header `ckpt_seq=0`（新库首个 WAL，活库经多次 checkpoint 不会为 0）、无伴生 db、
    无进程占用、387214 整帧 + 尾部 656B 不完整帧（写入中途被杀）。故非活库唯一数据（发布岗坐标
    里「崩 pod 未 checkpoint 的 WAL」假设不成立）；活库 `cells/1da.../data/data/app.db` 已 02:17
    checkpoint、WAL-aware `PRAGMA quick_check` = ok、platform 重启后正常读写。已按该 job 自身
    `rm -f "$scratch-wal"` / `rm -rf /scratch/*` 语义清除（1.5G）。
  - cheap-7 宿主 GC cron 失效：`/usr/local/bin/containerd-gc.sh` 以裸名调 `crictl`/`ctr`，
    cron PATH 下 not found（`/var/log/containerd-gc.log` 21 条 "command not found"，且仍打印
    `images 0 -> 0` 的假成功行）——8.9G 快照泄漏的直接原因。**1.3 的「CronJob 生效」判据
    必须验到该脚本真执行**（如日志出现非 0 清理量或改为绝对路径调用）。
  - 1.2 的 tasks.yaml 判据 `-l app=platform` 与实际 pod 标签不符（实际
    `app.kubernetes.io/name=platform`），空匹配恒过——1.2 开卡前须修正 selector。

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
