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

## 实施记录 · 2026-12-12 05:02–05:05 CST（lane `bl-platform-single-node-unpin--1.1`）

证据全文：`notes/recon-0500.md`（本文件同目录）。

**1.1 — BLOCKED(needs-environment: cheap-7 主机 + 发布岗)**，保持未勾。
- 实测三项当前齐备：`describe node cheap-7` → `Taints: <none>`、`DiskPressure False`（04:23:32 转好），
  验收命令 rc=0；pod `platform-57459f5d99-7mzg2 2/2 Running`（cheap-7）；`https://platform.finddatatech.cloud/` 200。
- 但 1.1 要求的 containerd prune 与 WAL checkpoint **动作未在本轮执行**，也无法从本机证明已由发布岗完成 ⇒ 不勾。

**1.2 — BLOCKED(needs-environment: 二节点数据 + 部署仓干净工作树)**，保持未勾；STEP4/STEP0 有意未执行。
- label 已就位（幂等命令返回 `not labeled`）：cheap-5、cheap-8 均带 `fd-role=platform-host`。
- 危险链：cheap-5/8 的 `/opt/platform` 只有 88M/197M 且**无 `data/app.db`**；cheap-7 为 6.1G（cells 5.1G + data 925M）。
  `hostPath type: Directory` 目录存在即挂载成功 ⇒ 切 selector 后 pod 会**静默空库** Running，
  而 1.2 的验收 `status.phase=Running` 照样绿（criterion-must-fire-on-real-data）。
- 且 STEP0 单独推 main 就够触发：ArgoCD `all-services-prod` `automated.selfHeal=true`（gitee main，
  github→gitee 镜像每 30 分钟）；仓库自述 `platform-state-backup.yaml:192`「换节点只会得到空目录」。
- 另：`platform-state-offsite` 自 `2026-12-06T18:26Z` 起无成功，今日 02:25 作业 `DeadlineExceeded` ⇒ 1.2 的
  「CronJob 同步恢复」前提本身不成立。
- 解除条件：①先在 cheap-5/cheap-8 预置 `/opt/platform`（6.1G；free 仅 7.7G/6.4G，需清盘或换盘），
  用离机快照恢复或改 PVC；②或先加 initContainer 哨兵 `[ -s /data/data/app.db ] || exit 1` 再切 selector；
  ③先修 `platform-state-offsite`（它是唯一离机副本来源）。

## 实施记录 · 2026-12-12 05:09–05:18 CST（第二轮同 lane：收到「切 selector」指令，复核后仍未执行）

证据全文：`notes/patch-abort-0510.md`（本文件同目录）。本轮 operator note 要求把 nodeSelector
换成 `fd-role=platform-host`、起不来才回滚、全绿勾 1.2。**执行前复核发现回滚触发器在真实故障上不触发，
故未 patch、未勾 1.1/1.2。**

- acceptance 仍绿：`kubectl --context cheap describe node cheap-7 | grep -v 'disk-pressure'` rc=0，
  `Taints: <none>`、`DiskPressure False`；现网 `platform-57459f5d99-7mzg2 2/2 Running`（cheap-7，56m），
  healthz 200 / readyz `ready:true` / 公网 200。
- 切 selector 的真实形态是**空库 Running**，不是 CrashLoop/Pending：hostPath 为
  `{path:/opt/platform, type:Directory}`（另 `/opt/patch-dsh-home` 同型），而 cheap-5 的
  `data/app.db` 只有 4096 B 空壳（mtime Aug 11）、cheap-8 连 `data/` 都没有，两个目录本身**都存在**
  ⇒ 挂载成功、healthz 200、`status.phase=Running`、`rollout status` 绿，但 6.1G 真库（cells 5.1G +
  1.5G WAL）留在 cheap-7。operator note 的「起不来才回滚」永远不会响（criterion-must-fire-on-real-data）。
- 卡面验收 `describe node cheap-7 | grep -v 'disk-pressure'` 只是过滤一行、恒绿，判不了「已解钉」
  （verification-chain-must-reach-the-judge）。
- 防线也薄：`platform-state-offsite` 自 `2026-12-06T18:26:11Z` 无成功 ⇒ 无恢复源；窗口期写入会写进
  错节点 hostPath，回滚即丢。
- 解除条件（同 notes 第六节）：①先加 initContainer 哨兵 `[ -s /data/data/app.db ] || exit 1` 再切；
  ②或先给 cheap-5/8 预置真数据（free 仅 5.4G/5.8G < 6.1G，需清盘/换盘 + 离机快照）；③先修 offsite。

## 实施记录 · 2026-12-12 06:00–06:12 CST（第三轮：真执行 patch + 回滚，operator note STEP1–4）

证据全文：`notes/patch-1797025970.md`（全部 stdout/stderr 原样）。**1.1 / 1.2 保持未勾。**

**执行结果（三项都是新事实，前两轮未测到）：**

1. `--type=merge` 对 map 是**逐键合并**：STEP1 原样命令 `patched` rc=0，但 selector 变成
   `{"fd-role":"platform-host","kubernetes.io/hostname":"cheap-7"}`（AND）⇒ **什么都没切**。
   改用 JSON patch 删旧键后 rev=80，pod 调度到 **cheap-8**。
2. STEP2 `rollout status --timeout=150s` = **`error: timed out waiting for the condition`, rc=1**。
   真实形态 **不是空库静默绿**：`platform-66bfff4587-cpjm7 1/2 CrashLoopBackOff`，
   日志 `EACCES: permission denied, mkdir '/data/auth'` —— cheap-8 的 `/opt/platform` 是
   `root:root 755`，容器非 root 建不出子目录（cheap-5 同属主，实测）。
3. STEP3 原样回滚命令**同样因 merge 语义失灵**：`fd-role` 键残留 + cheap-7 无该标签 ⇒ 零匹配、
   新 pod Pending。补 JSON patch 删 `fd-role` 后复位，`rollout` rc=0、
   `platform-57459f5d99-jhrlt 2/2 Running`、healthz 200、公网 200、`readyz answered:1`。
4. 数据面：`app.db` 968241152 B / mtime 12-08 08:16 与执行前逐字节一致；WAL/SHM 已被 SQLite
   正常 checkpoint ⇒ 1.1 里「WAL 由 platform 自身 checkpoint」已自然完成；但 **containerd prune 未执行**，
   故 1.1 不勾。
5. kubectl patch 是**瞬态**：ArgoCD `all-services-prod` selfHeal=true、源 `platform.yaml:64` 仍钉 cheap-7、
   `ignoreDifferences` 不覆盖 nodeSelector ⇒ 真解钉必须改部署仓（1.2 的活，越本簇白名单）。

**1.1 — BLOCKED(needs-environment: 发布岗 containerd prune)**，保持未勾。taint 已解、platform 2/2 Running、
公网 200（三项验收齐备），但 prune 动作不在本簇可执行面。
**1.2 — BLOCKED(needs-environment: 部署仓 + cheap-5/8 宿主权限/数据预置)**，保持未勾；本轮 selector 实验已回滚。
解除条件（成本升序）：①`chown 1000:1000 /opt/platform` + 建 `data/`（只得到空库 Running，不够）；
②先修 `platform-state-backup` 与 `platform-state-offsite`（双双 BackoffLimitExceeded，12-06 起无成功）取得离机副本，
cheap-5/8 free 5.4G/5.2G < 6.1G 需清盘/换盘；③加 initContainer 哨兵 `[ -s /data/data/app.db ] || exit 1`
让空库/无库变可见失败；④以上就绪后在**部署仓**改 nodeSelector，而非 kubectl patch。

## 实施记录 · 2026-12-12 06:09–06:12 CST（第四轮：STEP1–STEP3 原样真跑）

证据全文：`notes/patch-1797025970.md`（本轮输出原样；第三轮全文改名保存为
`notes/patch-1797025970.round3.md`）。**1.1 / 1.2 保持未勾。**

**本轮真跑了 operator note 的 STEP1–STEP3，结果与第三轮同形态、无新分支：**

1. STEP1 merge patch：`deployment.apps/platform patched` rc=0，但 selector =
   `{"fd-role":"platform-host","kubernetes.io/hostname":"cheap-7"}`（merge 逐键合并不删旧键）⇒
   新 pod `Pending`：`0/7 nodes ... 6 didn't match selector`（cheap-7 无 fd-role 标签）。
2. STEP2 `rollout status --timeout=150s` = `error: timed out waiting for the condition` rc=1。
3. STEP3 原样回滚 merge = `patched (no change)` rc=0，`fd-role` 残留 ⇒ pod 仍 Pending；
   补 JSON patch 删 `fd-role` 后 rev=85、`platform-57459f5d99-khftw 2/2 Running`（cheap-7）、
   `rollout` rc=0、healthz 200、`readyz answered:1`、公网 200、ArgoCD `Deployment/platform Synced/Healthy`、
   `gen=obsGen=101`（无遗留 drift）。
4. **卡面验收命令恒绿**：`kubectl --context cheap get pods -n fd-prod -l app=platform
   --field-selector status.phase=Running` → `No resources found`, rc=0——deploy 真实 selector label 是
   `app.kubernetes.io/name=platform`，此命令永远空列表恒绿，判不了平台状态。
5. 未勾理由不变：解钉不在 git 源（ArgoCD selfHeal 打回）、cheap-5/8 宿主属主/数据不满足、offsite 无恢复源。
   解除条件同第三轮四条。
