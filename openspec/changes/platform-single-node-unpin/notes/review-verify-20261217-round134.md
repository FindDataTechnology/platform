# Review-Verify · 2026-12-17 02:11–02:15 CST · 波次 backlog-1797444065109-uah3pq

Change: `platform-single-node-unpin` · 卡 `bl-platform-single-node-unpin--review-verify`
基线: `3aec6e97e` · HEAD: `74856c68e` · 分支 `drive/platform-singl`

## 一、spec 一致性（BLOCK）

change `.openspec.yaml:3` `skip_specs: true`，无 specs delta；契约即 `proposal.md` 三条判据，逐条对拍：

| proposal 判据 | 实测（02:11 CST, context cheap） | 结论 |
|---|---|---|
| 「platform 在 cheap-7 taint 时仍能调度到其他节点」 | 02:02 taint 在时 `platform-6994545557-2q6z7` Pending，事件 `FailedScheduling 0/8: 1 untolerated taint, 7 didn't match selector` | 不成立 |
| 「公网面 502 → 200」 | `curl https://platform.finddatatech.cloud/` = **502** (0.24s)；`/api/config` = **502** (0.14s) | 不成立 |
| 根治项：nodeSelector 改标签选择器+两节点容忍 | 集群 deploy `nodeSelector={"kubernetes.io/hostname":"cheap-7"}`（gen=121/obs=121）；源码 `fd-infra-deploy/all-services/prod/platform.yaml:63-64` 原样，全文件无 `fd-role`/`nodeAffinity`/`platform-host` 命中 | 零实现 |

`openspec validate platform-single-node-unpin --strict` → `Change ... is valid` rc=0（skip_specs 放行，属预期）。

## 二、交付面 / 代码质量（BLOCK）

`git diff --stat 3aec6e97e..HEAD`：仅 4 个 verify notes（+14×4）+ `tasks.md`（+28/-2），**零代码、零部署配置**。
`tasks.md` 1.1/1.2/1.3 全部保持 `[ ]` —— 实施者的 BLOCKED(needs-environment) 注记本身如实（本机无 cheap-7 执行通路、实现面在外仓），但 change 交付面未成立，不满足可合条件。

## 三、工作区五条硬约束

- **①判据在真实数据上触发不了**：卡面 `kubectl -l app=platform --field-selector status.phase=Running` 实测 `No resources found` rc=0，与不存在标签对照组 `-l app=platform-doesnotexist` **逐字同输出**（第 52 次复证）；真标签 `app.kubernetes.io/name=platform` 下 3 个 pod 全非 Running（`2q6z7` Pending/ContainerCreating、`4kmwq`/`vnzc8` ContainerStatusUnknown）。`jsonpath nodeSelector` 在「钉死/解钉」两态均 rc=0，本轮输出恰是 `{"kubernetes.io/hostname":"cheap-7"}`——判据打印出「钉还在」仍算过。`grep -v 'disk-pressure'` 构造性恒绿。
- **②验证链停半途**：regate `acceptance: pass` 是机械绿；真判点（pod Running 于非 cheap-7 / 公网 200）在真实数据全红，链路没走到判定那一环。解除须由调度岗把 `tasks.yaml:9-11/21-23/43-46` 改为可判红断言（真实标签 + 断言 `spec.nodeName != cheap-7` + HTTP 200）。
- **④抓取走平台**：本 change 不涉抓取，N/A。
- **⑤一个任务一个子项目**：实现面在独立仓 `fd-infra-deploy`（`lane-hi-reader-probes`@`631eace7`，4 UU 脏树），本簇白名单仅 `tasks.md`（`tasks.yaml:6-7`）⇒ 需调度岗重分簇到部署仓并显式扩白名单。

## 四、词汇（通过）

proposal.md / tasks.yaml 对 CONTEXT.md Language `_Avoid_` 反名 grep 无命中。

## 五、Verifier 面

```
node scripts/tide-regate.mjs bl-platform-single-node-unpin--review-verify --role verifier --db "/Users/chengsishi/.facet/tide.db"
→ verdict unknown (missing: ci)
  file-whitelist: pass — 2 path(s) outside derived scope (.facet-acp-sessions.json, merge_script.sh)
  ci: unknown — no CI run for commit 3aec6e97e yet (nor for its pushed base 18c871ad7)
  acceptance: pass
  openspec: pass
退出码 = 2 (unknown)
```
task.gate 落 `task_events` id=351071，`byRole=verifier`。

## 六、结论

- **REVIEW: FAIL（block）** — 根治零实现、真判点全红、判据空心、CI 无 run。
- **VERIFY: unknown (rc=2)** — CI 结构性无 run + acceptance 机械绿，均不构成 pass。
- 解除条件：① 调度岗重分簇到 fd-infra-deploy 并按「先加第二节点 nodeAffinity、再撤 cheap-7 selector」实施；② 判据改为可判红断言；③ 推公开仓出 CI 绿 run；④ cheap-7 稳定窗口与磁盘 <80% 由真机轮复核后勾选。
