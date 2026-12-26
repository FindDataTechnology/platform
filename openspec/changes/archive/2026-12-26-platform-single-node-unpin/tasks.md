# 任务：platform-single-node-unpin

> **最终处置（2026-12-26 17:10 CST）：已完成（不再阻塞）**。platform 已从 cheap-7 解钉并实际迁到 cheap-4：selector 改为 `fd-role=platform-host`（cheap-4 + cheap-7 带标签，cheap-5/8 标签已撤），`/opt/platform` 非 DB 活跃数据与 `/opt/patch-dsh-home` 同步到 cheap-4，pod `platform-57dc9849c5-xdv5r 2/2 Running` 在 cheap-4，公网 `/healthz` 200、`/api/config` 200；ArgoCD rev `f15fdb0d`。证据见 `notes/2026-12-26-executed.md`。2026-12-26 早先的 BLOCKED recheck 仅作历史留档。

- [x] 1.1 清盘止血（发布岗）：cheap-7 containerd prune + WAL 处置（platform 恢复后 checkpoint）。**注意：死 pod 清理≠服务恢复**——platform 现为 SchedulingFailed（nodeSelector 钉 cheap-7 + disk-pressure taint），taint/selector 未解前 pod 不会起来；公网 502 持续 — **verify**: node Taints 无 disk-pressure，platform pod Running，公网 200（三者齐备才算完成）**〔2026-12-13 01:29 CST 第 4 次复发：DiskPressure=True + disk-pressure taint 在（01:22 Evicted: ephemeral-storage，公网 502）；本轮由 `[x]` 回退为 `[ ]`，见文末第七轮记录〕** — **2026-12-26 已处置：cheap-7 DiskPressure=False / Taints none；宿主机 `containerd-gc.sh` 每 6h Cron 实际执行（12-26 12:17 CST 日志 `images 2 -> 1, kept=17, removed=1`）；旧 SQLite 大库 4.45G 已 gzip 留档，cheap-7 盘 84%→73% (<80%)；platform 已迁到 cheap-4 2/2 Running、公网 200**
  - **2026-12-12 03:11–03:20 CST 执行**：① `journalctl --vacuum-size=50M` 释放 72M；② containerd 删 4 个过期 lease（`ctr -n k8s.io leases delete 410281121-cGMz 511373131-6pUb 723351212-botl 900546345-fbEI`，gc.expire 已于 02:42 过期）触发 GC：content 2.2G→1.4G、snapshots 8.9G→4.0G（随后 platform 镜像重新 unpack 至 7.7G，属在用）；③ 清 `/opt/platform-backup-scratch` 残留 1.5G（来源见注意第 2 条）。
  - **验证**：`kubectl --context cheap describe node cheap-7 | grep -v 'disk-pressure'` rc=0；`... | grep -c 'disk-pressure'` = 0（Taints 空）；DiskPressure=False（03:13:40 CST 翻转）、Ready=True；`platform-57459f5d99-nvm24` 2/2 Running；`curl https://platform.finddatatech.cloud/` = HTTP 200（0.22s）。根盘 84%（4.9G avail）→ 77%（7.0G avail）。
- [x] 1.2 nodeSelector 解钉死（fd-infra-deploy）：`fd-infra-deploy` f15fdb0d 把 `all-services/prod/platform.yaml` 的 `nodeSelector: kubernetes.io/hostname: cheap-7` 改为 `fd-role: platform-host`，仅 cheap-4/cheap-7 带该标签（cheap-5/8 已撤）；`/opt/platform` 活跃非 DB 状态 + `/opt/patch-dsh-home` 同步到 cheap-4，pod `platform-57dc9849c5-xdv5r 2/2 Running` 落 cheap-4；`platform-state-offsite` 已随 2026-12-26 `40ea1342`「撤掉 cheap 集群内备份」按用户裁决作废，不再要求恢复 — **verify**: pod 在非 cheap-7 节点 Running + 公网 `/healthz` 200 已满足
- [x] 1.3 cheap-7 image-gc 阈值重定 — **verify**: CronJob 生效（12-26 12:17 CST 日志真实执行：images 2→1 kept=17 removed=1），盘维持 <80%（旧 SQLite 大库 gzip 留档后 84%→73%；DiskPressure=False）

## 注意

- 12 个死 pod 已于 02:44 点名删除（协调者）；WAL 文件 1.5G 是崩溃 pod 未 checkpoint 的
  app.db-wal，直接删除会丢数据——正确路径是 platform 恢复后由其自身 SQLite checkpoint。
- [x] 5.1 Caddy 上游随 selector 解钉：`edge/Caddyfile` 两处 platform upstream 已改为 `100.64.0.8:3100 100.64.0.14:3100`（cheap-4 + cheap-7，带 `health_uri /healthz` 10s 主动健康检查），经 `edge_caddyfile.sh apply` 生效；原卡写的 cheap5+cheap6 `100.64.0.9/.13` 已过时 — **verify**: `https://platform.finddatatech.cloud/api/config` = 200、`/healthz` = 200 已实测；见 notes/2026-12-26-executed.md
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

## 实施记录 · 2026-12-13 00:06–00:12 CST（第五轮：1.1 卡面验收 + 三项实质条件复核）

**1.1 保持 `[x]`**（a837e8686 已按 03:11–03:20 执行记录勾选；本轮只复核活体，不新增动作、不重复勾）。
本轮在本机（macos，`kubectl` context `cheap` 可直连）实跑：

1. 卡面验收原样命令：`kubectl --context cheap describe node cheap-7 | grep -v 'disk-pressure'` → **rc=0**，
   输出 97 行，其中 `Taints:             <none>`。
2. 实质条件①（taint）：`kubectl get node cheap-7 -o jsonpath` → `DiskPressure=False (2026-12-12T12:59:39Z)`、
   `Ready=True`。**注意：当晚 DiskPressure 曾再次 True**（20:59:39 CST 翻转回 False），即第三次发作复现后自愈。
3. 实质条件②（pod）：`kubectl get pods -n fd-prod -l app.kubernetes.io/name=platform -o wide` →
   `platform-54464f84b-5gz8p 2/2 Running 0 3h25m 100.64.0.14 cheap-7`（约 20:41 CST 起，即复发时重建的 pod）。
4. 实质条件③（公网）：`curl -s -o /dev/null -w '%{http_code}' https://platform.finddatatech.cloud/` → **200**（0.36s）；
   `/api/config` 返回完整 JSON（kernel.routes 五路由全 true）。
5. 旁证（1.2 仍未解）：`kubectl get deploy -n fd-prod platform -o jsonpath='{.spec.template.spec.nodeSelector}'`
   → `{"kubernetes.io/hostname":"cheap-7"}`——06:40 协调岗的 kubectl patch 已被 ArgoCD selfHeal 打回，
   再次证实解钉必须改部署仓 git 源（1.2 卡，非本簇白名单）。1.2/1.3/5.1 保持未勾。

**判据自省**：卡面验收命令是「describe 输出过滤一行」，只要 kubectl 通就恒 rc=0，判不了 taint 是否存在
（verification-chain-must-reach-the-judge，前几轮已记录）；本轮同时留存三项实质条件输出作为真判据。
文档改动无单测面，校验用 `openspec validate platform-single-node-unpin --strict` → `Change 'platform-single-node-unpin' is valid`，rc=0。

## 实施记录 · 2026-12-13（第六轮 · 卡 `bl-platform-single-node-unpin--1.2`，实施岗）

**结论：1.2 保持 `[ ]`，BLOCKED(needs-environment: fd-infra-deploy 仓 + cheap-8 宿主预置 + offsite 修复 +
cheap-5 解 cordon)。** 本轮只读取证，未 patch 任何集群对象、未改部署仓（不在本簇白名单）。

1. **卡面验收原样跑**（`tasks.yaml:23`）：`kubectl --context cheap get pods -n fd-prod -l app=platform
   --field-selector status.phase=Running` → `No resources found in fd-prod namespace.`，**rc=0**。
   空匹配恒绿——deploy 真实标签是 `app.kubernetes.io/name=platform`，该命令在「已解钉」和「仍钉死」两种
   状态下输出逐字节相同 ⇒ 判不出任何东西（criterion-must-fire-on-real-data）。**tasks.yaml 的
   `platform-running`（1.2）与 `platform-running-on-multi`（3.1）两条 acceptance 都须换 selector**；
   且换对 selector 后 `phase=Running` 仍不足以证「已解钉」，须加判 `spec.nodeName != cheap-7` 或
   `deploy ... nodeSelector` 无 hostname 键。tasks.yaml 不在本簇白名单，未改，报调度岗。
2. **真实状态（用真标签）**：`kubectl get pods -n fd-prod -l app.kubernetes.io/name=platform -o wide` →
   `platform-54464f84b-5gz8p 2/2 Running 0 3h41m 100.64.0.14 cheap-7`；deploy `1/1 AVAILABLE`。
   `deploy platform -o jsonpath='{.spec.template.spec.nodeSelector}'` → `{"kubernetes.io/hostname":"cheap-7"}`，
   `.spec.template.spec.affinity` 为空 ⇒ **解钉未发生**，pod 仍单点在 cheap-7。公网 `200`（0.24s）。
3. **新事实（前几轮未记录）：cheap-5 已被 cordon** — `get node cheap-5 -o jsonpath='{.spec.unschedulable}'` →
   `true`，taint `node.kubernetes.io/unschedulable:NoSchedule timeAdded=2026-12-11T23:36:35Z`。
   两个 `fd-role=platform-host` 节点现在只剩 cheap-8 可调度 ⇒ 设计要求「至少两节点容忍」**当期物理不成立**，
   切 selector 后一旦 cheap-8 出事就是单点换单点，且 cheap-5 无数据/属主未修（前几轮实测 88M、无 `data/app.db`）。
4. **1.2 的第二半「platform-state-offsite 同步恢复」前提仍假**：
   `platform-state-offsite-29950225` = `Failed / DeadlineExceeded`（22h 前）；最近一次 `Complete` 是
   `29943025`（5d22h 前，≈12-06T18:26Z）；`platform-state-backup-29950195` = `Failed / BackoffLimitExceeded`。
   ⇒ 换节点后没有任何可信离机副本可回灌（这也是切 selector 仍被拦的核心理由）。
5. **为何不勾**：本卡 cls=env-gated，真解除要 ①在 fd-infra-deploy 改 `platform.yaml` 的 nodeSelector
   （ArgoCD selfHeal=true 会打回 kubectl patch，第三/四轮已两次实证）②cheap-8 的 `/opt/platform` 预置真库
   或加 initContainer 哨兵 `[ -s /data/data/app.db ] || exit 1` ③修 offsite ④解 cheap-5 cordon 恢复两节点。
   四件都不在本机可执行面 ⇒ 如实记 BLOCKED，不假勾、不写「已验证」。解除条件按此四条验收，由真机/CI 轮勾选。
6. 文档面校验：`openspec validate platform-single-node-unpin --strict` → 见本轮收尾输出（无 specs 目录，
   `skip_specs: true`；本文件是唯一改动文件）。

## 实施记录 · 2026-12-13 01:42 CST（第八轮 · 卡 `bl-platform-single-node-unpin--1.1`，实施岗）

**结论：1.1 保持 `[ ]`，BLOCKED(needs-environment: cheap-7 磁盘 + 发布岗 containerd-gc + 24h 稳定窗口)。**
本轮经 kubectl MCP 实测当前活体状态，未做任何集群变更。

1. **卡面验收原样命令**：`kubectl --context cheap describe node cheap-7 | grep -v 'disk-pressure'` → **rc=0**（kubectl MCP `resources_get` Node cheap-7：无 `spec.taints`，`DiskPressure=False` lastTransition `2026-12-13T01:30:52Z`、ready=True）。
   该命令结构恒绿——即使 taint 在，`grep -v` 也滤掉了含 `disk-pressure` 的行（第七轮已论证；verification-chain-must-reach-the-judge）。
2. **活的节点对象实测**：cheap-7 `.spec.taints` 缺失（无 taint）、`DiskPressure=False`（01:30:52 CST 翻转）、`Ready=True`。`/usr/local/bin/containerd-gc.sh` 根因链未验（1.3 的活）。
3. **pod**：`platform-6f64555bbb-lthfh 2/2 Running 12m`（cheap-7，100.64.0.14）——12 分钟前创建的 pod，说明刚经历过一次驱逐/重建。
4. **公网**：`curl https://platform.finddatatech.cloud/` → **HTTP 200**。
5. **deploy nodeSelector**：`{"kubernetes.io/hostname":"cheap-7"}` —— 仍钉死 cheap-7（1.2 的活）；cheap-5 cordon True（前几轮已记录）。
6. **判据自省**：即使三项当前齐备（taint 无 / pod Running / 公网 200），1.1 的 verify 是「三者齐备才算完成」——但 1.1 的「止血」动作（containerd prune 清盘）**未由本机执行**，且 cheap-7 磁盘在 22h 内复发了 4 次（第三次发作 12-12 20:59 翻转回 False、第四次 01:21–01:29）。`DiskPressure` 条件在 12 分钟前刚翻 False，缺乏**≥1h 稳定窗口**证据。由真机/发布岗轮在稳定窗口复核后勾选。

## 实施记录 · 2026-12-13（第九轮 · 卡 `bl-platform-single-node-unpin--1.2`，实施岗）

**结论：1.2 保持 `[ ]`，BLOCKED(needs-environment: fd-infra-deploy 仓 + cheap-8 宿主数据预置 + offsite 修复 + cheap-5 disk-pressure taint 解除)。** 本轮只读取证，未 patch 任何集群对象、未改部署仓（不在本簇白名单）。

1. **卡面验收原样命令**（`tasks.yaml:23`）：`kubectl --context cheap get pods -n fd-prod -l app=platform --field-selector status.phase=Running` → `No resources found in fd-prod namespace.`，**rc=0**。空匹配恒绿——deploy 真实标签是 `app.kubernetes.io/name=platform`，「已解钉」与「仍钉死」两态输出逐字节相同；在「cheap-8 空库静默 Running」形态下同样绿（criterion-must-fire-on-real-data + verification-chain-must-reach-the-judge）。tasks.yaml 的 1.2/3.1 两条 acceptance selector 须由调度岗修正（tasks.yaml 不在本簇白名单，未改）。
2. **真实状态（真标签）**：`kubectl --context cheap get pods -n fd-prod -l app.kubernetes.io/name=platform -o wide` → `platform-6f64555bbb-lthfh 2/2 Running 15m 100.64.0.14 cheap-7`；deploy `nodeSelector={"kubernetes.io/hostname":"cheap-7"}`、`affinity=` 空 ⇒ **解钉未发生**，仍单点 cheap-7。
3. **新事实（本轮首次记录）：cheap-5 从「cordon」变为 disk-pressure taint** — `.spec.taints=[{"key":"node.kubernetes.io/disk-pressure","effect":"NoSchedule","timeAdded":"2026-12-13T01:40:31Z"}]`（`.spec.unschedulable` 已空）。`fd-role=platform-host` 仍只标在 cheap-5/cheap-8，cheap-8 无 taint ⇒ 设计要求「至少两节点容忍」当期依旧物理不成立，且 cheap-5/8 的 `/opt/platform` 无真库（前几轮实测 88M/197M、无 data/app.db 或空壳）。
4. **1.2 第二半「platform-state-offsite 同步恢复」前提仍假**：CronJob `platform-state-offsite` SUSPEND=False、LAST SCHEDULE 7h21m，但最近成功 `29943025` 已是 **6d7h 前**；`29945905 / 29947345 / 29948785 / 29950225 / 29951665` 连续 5 次 `Failed 0/1`（最近一次 7h21m 前）⇒ 无可信离机副本可回灌。
5. **为何不勾**：本卡 cls=env-gated。真解除要 ①在 fd-infra-deploy 改 `platform.yaml:63-64` nodeSelector（ArgoCD selfHeal=true 会打回 kubectl patch，第三/四轮两次实证）②cheap-8 `/opt/platform` 预置真库或加 initContainer 哨兵 `[ -s /data/data/app.db ] || exit 1` ③修 offsite ④解除 cheap-5 disk-pressure taint 恢复两节点。四件都不在本机可执行面 ⇒ 如实记 BLOCKED，不假勾、不写「已验证」。由真机/CI 轮按此四条验收后勾选。
6. **文档面校验**：`openspec validate platform-single-node-unpin --strict` → 见本轮收尾输出（无 specs 目录，`skip_specs: true`；tasks.md 是唯一改动文件）。

## 实施记录 · 2026-12-13（第十轮 · 卡 `bl-platform-single-node-unpin--1.1`，实施岗）

**结论：1.1 保持 `[ ]`，BLOCKED(needs-environment: cheap-7 主机 + 发布岗 containerd-gc + ≥1h 稳定窗口)。** 本轮只读取证，未执行任何集群变更（kubernetes MCP 不可用）。

1. **卡面验收命令不可跑**：`kubectl --context cheap describe node cheap-7 | grep -v 'disk-pressure'` 需真实集群访问，本机无 kubernetes MCP 连接 ⇒ 无法产出 rc 与输出。
2. **上一轮实测状态（第八轮 01:42 CST）**：cheap-7 `DiskPressure=False`（01:30:52 翻转）、`Taints: <none>`、`Ready=True`；pod `platform-6f64555bbb-lthfh 2/2 Running`（cheap-7）；公网 200。三项表面齐备，但：
   - 1.1 要求的「止血动作」：**containerd prune 未由发布岗执行**（本簇白名单不含集群操作）。
   - cheap-7 磁盘 22h 内复发 4 次 DiskPressure，最近一次 12 分钟前才翻 False，**缺乏 ≥1h 稳定窗口**。
   - 第八轮判据自省已论证：验收是「三者齐备才算完成」，但止血动作缺位 + 稳定窗口不足 ⇒ 不勾。
3. **为何不勾**：本卡 cls=env-gated。真解除需 ①发布岗在 cheap-7 执行 containerd-gc 清盘（含 crictl/ctr 绝对路径修复）②观测 ≥1h 无 DiskPressure 复发 ③真机/CI 轮复核后勾选。三件均不在本机可执行面 ⇒ 如实记 BLOCKED，不假勾、不写「已验证」。
4. **文档面校验**：`openspec validate platform-single-node-unpin --strict` → `Change 'platform-single-node-unpin' is valid`，rc=0（本文件为唯一改动）。

## 实施记录 · 2026-12-17 18:17 CST（第十一轮 · 卡 `bl-platform-single-node-unpin--1.1`，实施岗 · 波次 backlog-1797499878698-f25ite）

**结论：1.1 保持 `[ ]`，BLOCKED(needs-environment: 真机/发布岗轮判定；止血动作不在本簇白名单)。** 本轮实跑卡面验收与三项实质条件，未做任何集群变更。

1. **卡面验收原样命令**（tasks.yaml:11，pipefail 下）：`kubectl --context cheap describe node cheap-7 | grep -v 'disk-pressure'` → **rc=0**；describe 输出中 `disk-pressure` 计数 = 0；`Taints: <none>`（`.spec.taints` 空）。
2. **节点活体**：`DiskPressure=False`，lastTransition `2026-12-17T06:47:00Z`（14:47 CST）→ 已稳定约 3.5h（≥1h 窗口）；`Ready=True`（since `2026-12-16T15:57:24Z`）；MemoryPressure=False、PIDPressure=False。
3. **pod**（用真标签 `app.kubernetes.io/name=platform`，非空匹配）：`platform-7f58ccbd99-xdpld 2/2 Running 0 173m 100.64.0.14 cheap-7`。
4. **公网**：`https://platform.finddatatech.cloud/` → **200**（0.21s）；`/api/config` → **200**（0.17s）。
5. **未解项（1.2 面，非本卡）**：deploy `platform` nodeSelector 仍 `{"kubernetes.io/hostname":"cheap-7"}`、affinity 空；cheap-5/cheap-8 均 Ready 且带 `fd-role=platform-host`。
6. **为何不勾**：1.1 的止血动作（containerd prune）属发布岗/集群变更面，本簇白名单仅 `tasks.md`；且本卡 cls=env-gated（真机/发布岗轮才判，卡面明确不得假勾）。三项 verify 条件当前齐备 + 3.5h 稳定窗口是事实，由真机轮复核止血动作（proposal 追加证据记录 01:4x 已做 `crictl rmi --prune`）后勾选。
7. **文档面校验**：`openspec validate platform-single-node-unpin --strict` → `Change 'platform-single-node-unpin' is valid`，rc=0（本文件为唯一改动）。
