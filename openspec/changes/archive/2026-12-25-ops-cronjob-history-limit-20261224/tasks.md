# Tasks: ops-cronjob-history-limit-20261224

- [x] 1.1 `fd-infra-deploy` 清单收紧（2026-12-24 已执行）：73 个 yaml 共 84 处字段改动 + `tools/gen_wave_extract_configmap.py` 12→3；commit `b7a55566` 推 GitHub main → 镜像 Gitee → Argo 同步
- [x] 1.2 恢复 `tailnet-upstreams-probe` CronJob 到 git（从 `1f1f30a2`；`15f87d43` 覆写丢了它）并设 failed=3；commit `75f1c6b1` 同链路到线上
- [x] 1.3 实测：157/157 CronJob 两字段全部 ≤3（(3,3)×126/(2,3)×8/(1,3)×3/(2,2)×20），`bad=0`；Job 295→235
- [x] 1.4 登记：`product-blueprints/ops.yaml` v15 修正 A2 判据措辞（k8s 无 historyLimit 字段）+ 挂本 change
- [x] 1.5 证据：`notes/evidence-2026-12-24.md`（含 A1 仍红与根因、`fd-agui-room-probe` 无 git 源）
- [x] 2.1 机检：`node scripts/check-product-blueprint.mjs --strict`；`npx openspec validate ops-cronjob-history-limit-20261224 --strict`

## 另案（不在本 change，未做）

- A1 仍红（171%）：3 台节点 NotReady + 95 个 CronJob 失败/停滞（`fd-text-pg-0` 钉 cheap-4 致 `fd-info-ship-spool` 每 5 分钟失败等）
- `fd-agui-room-probe` 线上存在（3/3 合规）但无 git 源
- `node-debugger-privileged` Argo app OutOfSync（pre-existing）
