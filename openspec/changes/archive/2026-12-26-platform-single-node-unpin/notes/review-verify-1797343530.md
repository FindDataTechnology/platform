# Review+Verify — bl-platform-single-node-unpin--review-verify（2026-12-15 22:0x CST）

## 结论

- REVIEW: **fail（打回）** — `tide review-state … --verdict fail` 已落 wave_reviews（第 1 轮，reviewer=chengsishi，rc=1=不可合语义）。
- VERIFY: gate rc=**2 unknown**（`node scripts/tide-regate.mjs bl-platform-single-node-unpin--review-verify --role verifier --db /Users/chengsishi/.facet/tide.db`）— missing: ci；本地绿≠CI 绿，unknown 不升 PASS。

## 验收判据实测（原样命令 + 输出）

1. `kubectl --context cheap get deploy -n fd-prod platform -o jsonpath='{.spec.template.spec.nodeSelector}'`
   → `{"kubernetes.io/hostname":"cheap-7"}` rc=0 — **仍钉死**。command-succeeds 判据在失败态判绿，零判别力（约束①）。
2. `kubectl --context cheap get pods -n fd-prod -l app=platform --field-selector status.phase=Running`
   → `No resources found in fd-prod namespace.` rc=0 — 0 命中，真标签 `app.kubernetes.io/name=platform` 才有 pod；与必然不存在标签逐字同输出（空洞绿，约束①）。

## 活体现场（比历史更糟）

- cheap-7 整节点 unreachable：`node.kubernetes.io/unreachable` NoSchedule+NoExecute，timeAdded=2026-12-15T13:55:02Z；MemoryPressure/DiskPressure/Ready 全 Unknown。
- 真标签 pod：`platform-f6bdb5694-wwv27` 2/2 **Terminating**（cheap-7）、`platform-f6bdb5694-svh5w` 0/2 **Pending**。
- svh5w Events：`FailedScheduling … 0/7 nodes are available: 1 node(s) had untolerated taint(s), 6 node(s) didn't match Pod's node affinity/selector` — **proposal Why 场景此刻原样复现**。

## 打回理由（同 wave_reviews）

1. 判据 1 零判别力（rc=0 但 nodeSelector 仍 cheap-7）；负向对照见第 60/62 轮四态实测。
2. 判据 2 空洞绿（0 命中 rc=0），tasks.yaml 不在本簇白名单，第 37 次报调度岗。
3. 实现面在 `fd-infra-deploy/all-services/prod/platform.yaml:63-64` 未动（`grep -E 'fd-role|nodeAffinity|platform-host'` = 0 行）；本卡 diff 只有 notes/tasks 勾选 — 约束⑤（一个任务一个子项目）。
4. 解钉/清盘/image-gc 三项实质动作均无痕迹；tasks 1.1/1.2/1.3/5.1 如实未勾，BLOCKED(needs-environment)。

## 解除条件

- fd-infra-deploy 仓真改 platform.yaml 解钉 + 数据面方案（/data 6.5G 落点或 PVC）。
- 1.1 清盘真发生（containerd imageFs 回落非 prune、imageGCHigh=88 改动可见），≥24h DiskPressure=False 窗口。
- 判据换可判别版（四态 rc=0/1/2 版本第 60/62 轮已实测）并报调度岗改 tasks.yaml。

## 备注

- `openspec validate --strict` rc=0（skip_specs 声明零 delta，valid）。
- fd-memory MCP 本轮 401（AUTH_HEADER_REJECTED），memory_write_page 不可用——留痕以本文件 + wave_reviews + task.gate 为准。
