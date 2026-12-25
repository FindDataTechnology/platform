# Review + Verify 记录 · 2026-12-16 · 卡 bl-platform-single-node-unpin--review-verify（第 91 轮）

- 波次：backlog-1797378259916-p5tqg2
- 基线：a7a30cad149fa4c6733ed2f72b68f110eb2df47c · 分支 drive/platform-singl · HEAD b0fb2fc73
- 结论：**REVIEW = fail（block）**；VERIFY 见同轮 tide-regate 输出
- 探针时刻：2026-12-16T00:17–00:25Z（08:17–08:25 CST）
- 全程只读（kubectl get/--raw/describe、git status/diff/show、openspec validate），未改代码、未勾选、未提交；新增文件仅本 notes 页

## ① spec 一致性（逐条对拍）

本 change `skip_specs: true`（`.openspec.yaml`）、无 `specs/` delta 与 `design.md`；`openspec validate --strict` rc=0（INFO: skip_specs）。契约 = proposal.md 的 What Changes/判据 + tasks.yaml 的 acceptance。

| proposal 条目 | 本轮实测 | 判定 |
|---|---|---|
| What Changes ② 根治：nodeSelector 改标签选择器 + 至少两节点 | live `kubectl --context cheap get deploy -n fd-prod platform -o jsonpath='{.spec.template.spec.nodeSelector}'` → `{"kubernetes.io/hostname":"cheap-7"}`；`affinity` 空；源 `/Users/chengsishi/finddata/fd-infra-deploy/all-services/prod/platform.yaml:63-64` 原样钉死（检出 lane-hi-reader-probes@87eb28eb） | **未实施** |
| What Changes ① 止血（清盘） | nodefs 83.7%（26,919,682,048/32,144,076,800 B，avail 4.87 GiB，stats/summary 实测）；无 prune 痕迹；00:16 OOM 后 pod 重建（age 13m@08:17） | **零执行痕迹** |
| What Changes ③ image-gc 阈值重定 | live configz：`imageGCHigh=88`、`imageGCLow=82`、`evictionHard={"imagefs.available":"5%","memory.available":"200Mi","nodefs.available":"8%"}` 原样 | **未实施** |
| 判据「cheap-7 taint 时调度到其他节点（drain 演练）」 | 无法成立：selector 钉死 + affinity 空 + replicas=1，taint 再临必 Pending；pod `platform-5778658d4f-9c2sl` 2/2 Running @cheap-7 单点 | **未满足** |
| 判据「公网面 502→200」 | `curl https://platform.finddatatech.cloud/` → **200**（0.36s）；`/api/config` → 200。仅证 pod 在跑，与解钉无蕴含 | 非解钉证据 |

交付物：`git diff a7a30cad1..HEAD` = tasks.md(+27/−3) + notes×6，**零功能代码**；4 个 checkbox 全未勾（0 `[x]` / 4 `[ ]`），无假勾。

## ② 判据零判别力（约束① criterion-must-fire-on-real-data，本轮活体负例）

1. **2.1 ACC1 `jsonpath nodeSelector`（kind=command-succeeds）**：钉死态下命令原样 rc=0 并输出钉死值 —— 本轮输出即活体负例；判据只在 API 不可达时红，不判别解钉。判据文本：`tasks.yaml::tasks[2].acceptance[0].command`。解除：断言输出为空或不含 `hostname`。
2. **1.2/3.1 ACC2 `-l app=platform`**：live `No resources found in fd-prod namespace.` rc=0（0 命中）；真实标签 `app.kubernetes.io/name=platform` 下 `platform-5778658d4f-9c2sl 2/2 Running @cheap-7`（age 13m）。判据无法区分「pod 在跑」与「pod 没了」。解除：换真实标签 + 非空断言 + `spec.nodeName != cheap-7`。
3. **1.1 `grep -v 'disk-pressure'`**：live describe 95 行、`grep -c 'disk-pressure'`=0 ⇒ 滤 0 行、rc=0；注入负例（真 taint 行 + 3 行非匹配，`/usr/bin/grep -v`）仍 **rc=0** —— 判据在要判的事为真时照样绿。注：本机 `grep` 被 shell 快照函数包装，首测 rc=1 为包装产物，已用 `/usr/bin/grep` 复核定性。

## ③ 五条硬约束

- ① 判据必须在真实数据触发：**违例**（上节三条，活体负例）。
- ② 验证链到判官：**未到** —— 三条 gate 停在 rc=0，真判官（调度行为 / 部署源改动）从未被判定；CI 侧前轮 regate 为 queued/unknown，本轮见 tide-regate 输出。
- ③ 闭环探针+定时读者：`fd-prod/cell-disk-pressure-reader` CronJob 存在（`*/15 * * * *`，last 2026-12-16T00:15:00Z），但 command 尾部**无条件 `exit 0`**（本轮读 spec 原文确认）⇒ 量测失败与健康不可分、无可见错误态，半闭环。
- ④ 抓取走平台：N/A。
- ⑤ 一个任务一个子项目：**违例** —— 实现面在独立仓 `fd-infra-deploy/all-services/prod/platform.yaml:63-64`，本卡白名单仅 `openspec/changes/platform-single-node-unpin/tasks.md` ⇒ 需调度岗重分簇。

## ④ 词汇（CONTEXT.md Language）

契约文档（proposal.md / tasks.yaml）扫 _Avoid_ 反名 0 命中；日志正文「集群」为 k8s 可调度成员组义（CONTEXT 机群条 _Avoid_ 明确该义归「集群」），不判违例。

## 环境门

- 1.1 稳定窗口：conditions 四项 lastTransition 均 `2026-12-15T23:57:03Z`，`SystemOOM`×5@23:57:43Z、`NodeHasNoDiskPressure`@23:57:43Z ⇒ 窗口起点 07:57 CST，距今 ~21min；≥24h 最早 **2026-12-17 07:57:03 CST**。
- 台账两项（review-state wave_reviews 行 + tide-regate byRole=verifier 证据）本轮按卡执行。

## 解除条件（承前，未变）

1. 调度岗把 `fd-infra-deploy`（platform.yaml:63-64 + 第二节点亲和/数据落点）重分簇到可写该仓的实施卡（约束⑤）。
2. 调度岗修三条判据：1.1 → 断言 `spec.taints` 不含 disk-pressure 且 `DiskPressure=False`；1.2/3.1 → `-l app.kubernetes.io/name=platform` + 非空断言 + `spec.nodeName != cheap-7`；2.1 → 断言 nodeSelector 为空或含多节点标签。
3. 发布岗授权 → containerd prune + WAL checkpoint（勿 rm WAL）留宿主台账；`cell-disk-pressure-reader` 补可见错误态（非恒 exit 0）。
4. 稳定窗口 ≥24h 且期间 0 次 `NodeHasDiskPressure`/`EvictionThresholdMet`/`RegisteredNode`。
