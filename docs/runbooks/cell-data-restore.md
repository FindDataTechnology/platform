# 恢复某个 cell 的数据（平台租户库）

> 适用：`platform-cell-backup` CronJob 产出的备份。谁执行：平台值班（有集群
> kubeconfig 与 platform Deployment 权限）。目标：把单个 cell（或全部）恢复到某个
> 时间点，且不连带重启其它租户。

## 备份长什么样

- 位置：`platform-cell-backup` PVC（namespace `fd-prod`），挂在备份 Job 的 `/mnt/backup`。
- 命名：`<cellId>-<UTC stamp>.db`（`cellId` 是数据根下 16 位十六进制目录名）。
- 保留：每个 cell 7 份，按日一轮；`cells-registry-<stamp>.db` 是网关注册表（含 bot 索引，
  恢复时一起还原，否则归属映射会丢）。
- 备份方式：`sqlite3 <库> ".backup"`——对活库一致；不要用 `cp` 造新轮次。

## 步骤

1. **确认目标与时间点**

   ```bash
   kubectl -n fd-prod get pvc platform-cell-backup
   # 在一个临时 pod 里看备份（PVC 是 RWO，需先确保平台 pod 不占着它——
   # 见下方「冲突」）
   kubectl -n fd-prod run backup-shell --rm -it --image=<platform image> \
     --overrides='{"spec":{"containers":[{"name":"s","image":"<platform image>",
       "command":["sh"],"volumeMounts":[{"name":"b","mountPath":"/mnt/backup"}]}],
       "volumes":[{"name":"b","persistentVolumeClaim":{"claimName":"platform-cell-backup"}}]}}'
   ls -lt /mnt/backup | head
   ```

2. **校验备份本身**（先验，再覆盖）

   ```bash
   sqlite3 /mnt/backup/<cellId>-<stamp>.db "PRAGMA integrity_check;"
   # 期望：ok
   ```

3. **停掉该 cell**（只停一个租户，不重启网关）

   ```bash
   # 运营销毁是删数据，不要用；这里只希望它退出 → 对应用户下一次流量会重新拉起。
   kubectl -n fd-prod exec deploy/platform -- \
     pkill -f 'PLATFORM_DATA_DIR=/data/cells/<cellId>' || true
   ```

4. **替换库文件**（先留现场）

   ```bash
   NODE=<平台节点>   # 取 platform Deployment 的 nodeSelector 值，必须一致
   ssh $NODE 'set -e'
   ssh $NODE 'cp -a /opt/platform/cells/<cellId>/data/data/app.db \
                    /opt/platform/cells/<cellId>/data/data/app.db.bak-$(date +%s)'
   # 从备份 PVC 落盘到节点（若 PVC 不在该节点，先 kubectl cp 到能写的位置）
   ssh $NODE 'sqlite3 /opt/platform/cells/<cellId>/data/data/app.db \
                    ".restore /mnt/backup/<cellId>-<stamp>.db"' \
     || ssh $NODE 'cp /mnt/backup/<cellId>-<stamp>.db \
                    /opt/platform/cells/<cellId>/data/data/app.db'
   # 清掉残留 WAL 侧车，避免旧日志回放覆盖恢复点
   ssh $NODE 'rm -f /opt/platform/cells/<cellId>/data/data/app.db-wal \
                     /opt/platform/cells/<cellId>/data/data/app.db-shm'
   ```

   > `.restore` 仅较新 sqlite3 提供；没有就用 `cp`（此时该 cell 已停，是冷库拷贝，
   > 三文件不一致的风险消失）。

5. **校验恢复结果**

   ```bash
   ssh $NODE 'sqlite3 /opt/platform/cells/<cellId>/data/data/app.db "PRAGMA integrity_check;"'
   # 期望：ok；再抽查一张业务表行数与备份一致
   ssh $NODE 'sqlite3 /opt/platform/cells/<cellId>/data/data/app.db "select count(*) from chat_sessions;"'
   ```

6. **放它回来**：用该用户身份发一次请求（或等下一次流量），网关会重新拉起 cell；
   `GET /api/ready` 返回 200 且 `dbReady=true` 即恢复完成。

## 失败回退

- 第 5 步校验不通过：把第 4 步的 `app.db.bak-*` 换回原位，保留故障库供分析，
  再换一个更早的备份重试。
- 恢复注册表：同样方式把 `cells-registry-<stamp>.db` 放回
  `/opt/platform/cells/cells-registry.db`（需先停网关，避免两侧同时写）；
  不恢复注册表的后果是 bot 路由索引与生命周期行回退到备份时刻。
- 全节点丢失：在同一节点重建 `/opt/platform/cells/<cellId>/` 目录（属主为该 cell 的
  uid，模式 700），放入恢复的 `app.db`，再拉起。cell 的 uid 见注册表 `cell_uid`
  表；恢复注册表后网关会沿用原 uid。

## 冲突与注意

- 备份 PVC 是 `local-path` RWO：同时只允许一个 pod 挂着。平台上没有其它消费者，
  临时 shell pod 用完即删。
- `platform-cell-backup` 的 `nodeSelector` 必须与平台 Deployment 相同（见其清单，不要写死节点名），否则读到空
  hostPath、跑出一个「0 个 cell」的成功任务——这类静默空备份要按失败处理。
- 备份是明文库：PVC 的访问权等同于全租户数据访问权，不要在其上另起共享服务。
