# 任务：platform-single-node-unpin

- [ ] 1.1 清盘止血（发布岗）：cheap-7 containerd prune + WAL 处置（platform 恢复后 checkpoint）。**注意：死 pod 清理≠服务恢复**——platform 现为 SchedulingFailed（nodeSelector 钉 cheap-7 + disk-pressure taint），taint/selector 未解前 pod 不会起来；公网 502 持续 — **verify**: node Taints 无 disk-pressure，platform pod Running，公网 200（三者齐备才算完成）
- [ ] 1.2 nodeSelector 解钉死（fd-infra-deploy values）：**先加第二节点 nodeAffinity/label 选择、再撤 cheap-7 selector，一次改完**（别经历都选不到的窗口） — **verify**: 驱逐 cheap-7 上 platform，pod 在其他节点 Running；platform-state-offsite CronJob 同步恢复
- [ ] 1.3 cheap-7 image-gc 阈值重定 — **verify**: CronJob 生效，盘维持 <80%

## 注意

- 12 个死 pod 已于 02:44 点名删除（协调者）；WAL 文件 1.5G 是崩溃 pod 未 checkpoint 的
  app.db-wal，直接删除会丢数据——正确路径是 platform 恢复后由其自身 SQLite checkpoint。
