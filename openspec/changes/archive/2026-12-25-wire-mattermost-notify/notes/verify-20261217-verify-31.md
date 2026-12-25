# verify: bl-wire-mattermost-notify--3.1 (tide-verifier)

- 变更: wire-mattermost-notify · 基线 1879300a161009917a3dc0854b1844550074f36f
- 本卡 acceptance (tasks.yaml 3.1): notify-tests-verified / command-succeeds `node --test lib/mattermost-notify.test.js`
- 结论: **BLOCKED(ci no-run)** — acceptance 真绿，CI 零 run → gate unknown (exit 2)

## 1. CI

命令:
```
gh run list --repo FindDataTechnology/platform --commit 1879300a161009917a3dc0854b1844550074f36f --limit 5 --json headSha,conclusion,status,databaseId
```
真实返回: `[]` （零 run，exit 0）

分支是否在公开仓:
```
gh api repos/FindDataTechnology/platform/branches/drive/wire-mattermost-notify
```
真实返回: HTTP 404 `{"message":"Branch not found"}`

⇒ CI 结构性 no-run（分支不在公开仓），非红非绿，不得升 pass。gate 同口径记录: `ci: unknown — no CI run for commit 1879300a1 yet (nor for its pushed base 585ee25dc)`。

## 2. Acceptance（真实判点）

```
node --test lib/mattermost-notify.test.js
```
真实输出（节选）: `ℹ tests 11 / ℹ pass 11 / ℹ fail 0`，**EXIT=0**

判点走真路径: 测试直接 import `lib/mattermost-notify.js` 的 `createMattermostChannel / emailDeliveryEnabled / buildMattermostPayload / mattermostConfigFromEnv`，用 recording fetch double 断言：
- 无 webhook → `no_webhook` 且零网络调用（测试 :75-81）
- 2xx → POST 到 webhookUrl，payload = `{text, channel?}`（:83-93）
- 非 2xx → `http_error` + status + ≤200 字 detail（:103-112）
- 网络异常 → `network_error` 永不 throw（:114-121）
- `NOTIFY_EMAIL=off` 无条件停邮箱；webhook 存在时邮箱默认关（:49-67）

接线实证: `server.js:2848` `im: createMattermostChannel()`，`:129` import `{ createMattermostChannel, emailDeliveryEnabled }`，email 通道 `:2835` 受 `emailDeliveryEnabled` 门控（IM 优先/邮箱停投）。

代码来源: `git log -3 -- lib/mattermost-notify.js lib/mattermost-notify.test.js server.js` → 最近提交 5a87f7ff8，工作树 `git status --porcelain` 为 clean ⇒ 实现已在基线，0 diff（结构性 0-diff 卡，勿重写）。

## 3. 本卡真正判据（proposal 口径）未打到

proposal.md 判据: 「注入 synthetic 通知 → ①Mattermost 目标频道 5 分钟内可见（真消息截图/消息 id）；②邮箱零投递」。本机 **无 MATTERMOST_WEBHOOK_URL / NOTIFY_EMAIL** 环境变量（`env | grep -i` 空），无真实 Mattermost 集群、无 SMTP 侧可观测 ⇒ 真注入侧 **BLOCKED(needs-environment)**。

**解除条件**:
1. 把 `drive/wire-mattermost-notify` 推到 `FindDataTechnology/platform`（公开仓）→ 触发 CI 出绿 run；
2. 在真实 platform pod（已注入 `mattermost-alert-webhook-infra`）注入 synthetic 通知，取目标频道消息 id/截图 + SMTP 零投递日志。

## 4. Gate 留痕

```
node scripts/tide-regate.mjs bl-wire-mattermost-notify--3.1 --role verifier --db /Users/chengsishi/.facet/tide.db
```
**REGATE_EXIT=2**
```
bl-wire-mattermost-notify--3.1 [running] → verdict unknown (missing: ci)
  file-whitelist: pass — 505 path(s) outside derived scope — recorded, not blocking
  ci: unknown — no CI run for commit 1879300a1 yet (nor for its pushed base 585ee25dc)
  acceptance: pass
  openspec: pass
  review row: already block (round 1) — no duplicate filed
```

→ 退出码 2 = unknown（ci 缺证据）。按硬约束 change 保持 ready，不得进 merged。
