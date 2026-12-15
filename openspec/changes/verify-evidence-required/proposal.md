story: none
story_exempt_reason: "一次性事故修复 + 验收判据补齐：恢复既有故事 us-zk-admin-surface / us-ym-admin-surface 的可验证性——面板类交付必须留下可真看的证据（截图/录屏），不是只有退出码。"
---

# Proposal: verify-evidence-required — UI 类交付的验证证据必须可真看（远程浏览器 + 截图/录屏）

## Why（用户 2026-12-16 两次点破）

1. 用户问「看板处理了吗」→ 我答「没做」，只做了技能和探针。
2. 用户问「验证岗是不是没有实测截图录屏？为什么没有留存验证的证明」→ **实测确认**：
   最新 verify note（`openspec/changes/fix-config-auth-refresh/notes/verify-*.md`）全文是
   `verdict/pass + 四个 check 名 + reproduce 命令`——**零截图、零录屏、零请求响应原文**。
   且 `byRole: verifier (deterministic tide-regate)` 自认「脚本自动判」。
3. **机制全在但没人用**：`browser-steps` 判据（goto/assertText/screenshot）+
   `server/browser-steps-probe.js` + broker 全线存在，`FACET_BROWSER_BASE_URL` 也配了
   （launchd/launcher 都设），但**全仓 0 个 change 的 tasks.yaml 用了 `browser-steps`**——
   全是 `command-succeeds`。UI 面的"验收"只证明测试脚本退出 0，不证明用户能看到面板。
4. **危害已实证**：我的面板卡首轮 worker 零交付，旧判据（`node --test` 旧测试本来就过）
   判 acceptance=pass——假绿。若当时交的是坏代码，verify note 依然会写 PASS。

## What Changes

1. **判定面**：`lib/verify-evidence.js`（纯函数）——
   `requiresVisualEvidence(change)`：change 的 whitelist 命中 UI 面
   （`web/**` 的 `.tsx/.css/.jsx`、`facet/web/**`、或 `.caddy` 路由片段）→ true。
   命中时 tasks.yaml MUST 含 ≥1 条 `browser-steps` 判据且 steps 里含 `screenshot: true`
   或 `record: true`；否则该卡的 acceptance 闸判红并点名。
2. **浏览器用远程的**（用户裁决 2026-12-16）：
   - 判据跑在**集群内 steel**（`fd-prod/steel`，ClusterIP 10.43.132.107:9223，
     镜像 `steel-browser:amd64-20261210`），**不是本机临时 steel 进程**。
   - `FACET_BROWSER_BASE_URL` 的默认解析改为「集群 steel 优先（经 kubectl port-forward
     或 cluster svc DNS），本机 3155 仅作 fallback 且告警」。
   - tide-regate / 派发侧把 remote base 注入 acceptance probe（现状只有 env 存在时才 wire，
     但没有「remote 是首选」的显式规则）。
3. **证据留存**：`browser-steps` 的 evidence（page screenshot 路径 + 断言输出）MUST
   落 `openspec/changes/<ch>/notes/`，文件名带 taskId + 时间戳；verify note 里链接它。
   非 `browser-steps` 的 pass 在 note 里明写一行「本判词不含界面实测」。
4. **移动端**（用户 2026-12-16：「小程序、mac、windows、安卓和 ios 的模拟器基础设施
   也在处理」）：本 change **不建**移动模拟器基础设施，但判据面预留
   `requiresVisualEvidence` 的 `platforms` 维度（web/android/ios/miniprogram/desktop），
   模拟器接入是独立 change（out of scope，proposal 点名）。
5. **不做**：不给所有 change 强制截图（避免表演性截图）；后端/CLI/调度面的 `node --test`
   仍是真判据。

## 判据（每条带负例）

1. 纯函数：UI whitelist 的 change → `requiresVisualEvidence=true`；纯后端 → false。
   负例：`web/**` 但 tasks.yaml 无 screenshot 判据 → gate 红并点名该 change。
2. 真浏览器：对一个已知可达页面（平台 `/knowledge`）跑一条 `browser-steps`
   （goto + assertText + screenshot），截图落到 notes 且文件非空（>10KB）。
   负例：页面 404 → 判据 unknown（不是 pass）。
3. 远程优先：`FACET_BROWSER_BASE_URL` 未设时解析到集群 steel；本机 fallback 时
   日志有告警行。负例：两者都不可达 → browser-steps 判 unknown，不假绿。
4. verify note 不含实测标记：非 browser-steps 的 pass 必含「本判词不含界面实测」行。
