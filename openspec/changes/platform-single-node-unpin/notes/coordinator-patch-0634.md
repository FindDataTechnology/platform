# 协调岗直跑记录（2026-12-12 06:40）

selector 解钉死已生效：
- 事故：first merge patch 造成双键（fd-role + hostname:cheap-7）→ 调度死锁（0/7 nodes available）
- 修法：JSON patch remove hostname 键 → 单键 {fd-role: platform-host}
- 结果：kubectl get deploy 确认单键；rollout restart 后新 pod platform-c798695b4-pxlkr **2/2 Running on cheap-5**（非 cheap-7）
- 直连验证：http://100.64.0.9:3100/api/config → 200 完整 JSON（五路由全 true）
- 残留：公网 502（DNS 103.236.89.212 的 Caddy 上游未收敛）——发布岗范畴，已上报。

## 教训（机制卡素材）

1. kubectl patch --type=merge 对 map 是**合并**不是替换——换 nodeSelector 必须用 --type=json replace/remove，否则双键静默产生。这条应进 tide 的 k8s 卡模板或 probe。
2. unpin 卡连续三轮 lane 空转（doubao 2 次 + claude 1 次 23min 卡死）——agent 执行不可靠时，确定性运维命令序列应由**脚本承载**（本次 /tmp/unpin-patch-once.sh 的思路），卡只负责调度「跑哪个脚本+贴输出」。
