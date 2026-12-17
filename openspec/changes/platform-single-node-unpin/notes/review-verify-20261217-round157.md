# Review-Verify · 2026-12-17 12:2x CST · 波次 backlog-1797478899993-eo9wer

Change: `platform-single-node-unpin` · 卡 `bl-platform-single-node-unpin--review-verify`
基线: `97505e1c7` · HEAD: `b7f206ab0` · 分支 `drive/platform-singl`

## 一、spec 一致性（BLOCK）

change `.openspec.yaml:3` `skip_specs: true`（`openspec validate --strict` → valid, rc=0，属预期），契约即 `proposal.md` 三条判据：

| proposal 判据 | 实测（12:23–12:27 CST, context cheap） | 结论 |
|---|---|---|
| nodeSelector 改标签选择器 + 两节点容忍 | deploy `platform` nodeSelector 仍 `{"kubernetes.io/hostname":"cheap-7"}`，affinity 空，gen=122 obs=122 | 零实现 |
| taint 时能调度到其他节点 | 唯一 pod `platform-7f58ccbd99-wfzwx` 1/2 CrashLoopBackOff（restarts=45）钉在 cheap-7；`endpoints/platform` 无 ready 地址 | 不成立 |
| 公网 502 → 200 | `curl https://platform.finddatatech.cloud/` = **502** (0.86s)；`/api/config` = **502** (0.14s) | 不成立 |

`git diff --stat 97505e1c7..HEAD`：仅 `tasks.md` +28/-2 与 8 个 `notes/verify-*.md` +14×8 —— **零代码、零部署配置**；1.1/1.2/1.3/5.1 全部保持 `[ ]`（实施者 BLOCKED(needs-environment) 注记本身如实）。

## 二、交付面 / 代码质量（BLOCK）

- 服务面根因本轮刷新：`kubectl logs platform-7f58ccbd99-wfzwx -c platform` → `LogtoRequestError: Logto HTTP 502`（`server/logto-auth.js:91` → `fetchJsonWithRetry:121` → `createLogtoAuth:210` → `gateway/identity.js:34` → `gateway/index.js:117`），容器 exitCode=1；startup probe `100.64.0.14:3100` connection refused。即 platform 起不来的直接原因已不是磁盘，而是 **Logto 身份服务 502**。
- 部署仓 `/Users/chengsishi/finddata/fd-infra-deploy` 分支 `lane-hi-reader-probes` @ `631eace7`：`all-services/prod/platform.yaml:63-64` 仍 `nodeSelector: kubernetes.io/hostname: cheap-7`。

## 三、工作区五条硬约束

- **①判据在真实数据上触发不了（第 63 次报）**：`tasks.yaml:23/45` `-l app=platform --field-selector status.phase=Running` → `No resources found` rc=0，与不存在标签对照组 `-l app=platform-doesnotexist` **逐字同输出**；真标签 `app.kubernetes.io/name=platform` 下唯一 pod 非 Ready。`tasks.yaml:34` nodeSelector jsonpath 无论钉在否均 rc=0（本轮恰打印出钉死值）。`tasks.yaml:11` `grep -v 'disk-pressure'` 构造性恒绿。
- **②验证链停半途**：regate `acceptance: pass` 机械绿；真判点（pod Ready / 公网 200）全红。
- **③闭环探针/读者**：change 自身无探针；既有 `image-gc-cheap7` CronJob（*/15）与 `cell-disk-pressure-reader` 在跑，但 platform 存活无 change 级验收探针。
- **④抓取走平台**：N/A（不涉抓取）。
- **⑤一个任务一个子项目（BLOCK）**：实现面在独立仓 `fd-infra-deploy`，本簇白名单仅 `tasks.md`(`tasks.yaml:6-7/18-19`) ⇒ 需调度岗重分簇。

## 四、词汇（通过）

本轮新增行（tasks.md 第 818–842 行）对 CONTEXT.md Language `_Avoid_` 反名 grep 无命中。

## 五、新事实

- **cheap-8 已进 DiskPressure**：`DiskPressure=True@2026-12-17T04:14:22Z`（12:14 CST）+ `node.kubernetes.io/disk-pressure` taint；事件 `ImageGCFailed (88% of 29.9 GiB used, freed 0 bytes)`、`EvictionThresholdMet 21s ago`。`platform-demo-5568f898b4-7pmmq` 在 cheap-8 上 ContainerCreating 45m。两个 `fd-role=platform-host` 备选（cheap-5/cheap-8）现只剩 **cheap-5** 健康（DiskPressure=False、无 taint）——解钉的「两节点容忍」目标面正在缩水。
- cheap-7 nodefs 83.2% used（5.41G avail），与第 147–156 轮持平。

## 六、Verifier 面

```
node scripts/tide-regate.mjs bl-platform-single-node-unpin--review-verify --role verifier --db "/Users/chengsishi/.facet/tide.db"
→ verdict unknown (missing: ci)
  file-whitelist: pass — 2 path(s) outside derived scope (.facet-acp-sessions.json, merge_script.sh)
  ci: unknown — pushed base a4162b509 cannot stand for judged 97505e1c7: not an ancestor (parallel rewrite)
  acceptance: pass
  openspec: pass
退出码 = 2 (unknown)
```
task.gate 落 `task_events` id=371337，`byRole=verifier`。CI 侧另有硬事实：远端 `origin|gitee/drive/platform-singl` = `3078067fd`，基线 `97505e1c7` 与两次交付提交 `aa87e7c40`/`b7f206ab0` **均不在远端祖先链**。

## 七、台账

- `wave_reviews` id=2125 · verdict=block · reviewer=chengsishi · reasons 非空。
- `task_events` id=371337 · task.gate · byRole=verifier · verdict=unknown（rc=2）。

## 八、结论

- **REVIEW: FAIL（block）** — 根治零实现、真判点全红、判据空心、CI 无 run；另：platform 新根因 = Logto HTTP 502。
- **VERIFY: unknown (rc=2)** — CI 结构性无 run。
- 解除条件：① 调度岗重分簇到 fd-infra-deploy 并扩白名单；② `tasks.yaml:9-46` 三条判据改为可判红断言（真标签 + Ready 断言 + HTTP 200，nodeSelector 断言为空）；③ 先修 Logto 502（不属本 card 范围，但挡住 1.1/3.1）；④ 推公开仓出 CI 绿 run；⑤ cheap-8 磁盘先回落后才具备「两节点」目标面。
