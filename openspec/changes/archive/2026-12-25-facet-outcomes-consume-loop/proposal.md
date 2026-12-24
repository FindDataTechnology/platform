---
stories:
  - us-outcomes-noise-collapse
  - us-outcomes-rule-review-loop
  - us-outcomes-consumable
lane: deep
---

# Proposal: facet-outcomes-consume-loop — 产出降噪 + 规则确认闭环 + 产出物可消费

## Stories

- `us-outcomes-noise-collapse`
- `us-outcomes-rule-review-loop`
- `us-outcomes-consumable`

## Why（2026-12-25 第二轮本地迭代）

首轮 `facet-conversation-outcomes` 已把 `#/chat` 默认面从文件树切成产出视图（提交 `c17bd781d4`），但本地验收后确认三个缺口：

| 缺口 | 现状证据 |
|---|---|
| 代码/资产卡片淹没高价值产出 | `WorkspacePanel.tsx` 把 `code` / `asset` 与文档/看板/规则同权展示；一次重构产生几十张代码卡，用户仍需在文件级噪声中找价值 |
| 规则变更只能看不能确认 | 规则/规则变更永远停在 `pending_confirmation`，卡片只有一句提示，没有 diff 预览、确认或驳回动作，也没有持久台账 |
| 产出物只能看摘要，不能直接消费 | 文档卡不能预览 Markdown，看板卡没有入口，验证卡只有一行证据摘要，不能展开输出或重跑 |

用户 2026-12-25 明确：先本地多轮迭代，打磨好再上线；本轮按 P0 建议优先做降噪、规则闭环、产出可消费。

## What Changes

1. **后端投影与台账**
   - `lib/conversation-outcomes.js`：occurrence 附带文档/规则 diff 摘要（`diff.oldText/newText`，限长）、验证输出摘录（`output`）与记录摘要；支持传入 `ruleReviews` 将规则确认结果映射为 `confirmed` / `rejected` / `pending_confirmation` 并附 `review` 元数据
   - `facet/acp-chat.js`：`GET /api/acp-chat/outcomes` 读取 `<dataRoot>/acp-chat/rule-reviews.json` 规则确认台账；新增 `POST /api/acp-chat/outcomes/rule-review`（`confirm` / `reject` / `reset`，校验 occurrence 必须是规则类并持久化 actor/at/来源）
2. **前端产出视图**
   - 代码/资产默认折叠进「实现细节（N）」区，主区按文档/看板/规则/验证/记忆分组；仅实现细节的会话不显示假空态
   - 规则/规则变更卡片：查看逐行 diff 弹层、确认 / 驳回 / 重新打开；状态与说明始终不写“已自动生效”
   - 文档卡：面板内 Markdown 预览（读当前 cwd 文件，缺失明确报错）；看板卡：不可信 HTML 走 sandbox iframe，JSON/文本格式化预览；验证卡：展示命令与记录证据，一键重跑并流式展示 stdout/stderr/退出码/耗时
3. **收口**：`docs/fix-log.md` 记账；单测/biome/build 全绿；本地 3220 Playwright 实测并出截图；提交推送 `gitee/main`，不发布。

## 本轮不做

- 不做规则发布/自动生效/自动回退工作区文件（确认只写入人工审阅台账）
- 不做跨项目持续工作聚合与逐字流式产出刷新（留后续轮次）
- 不做消费成本口径补全与i18n（留后续轮次）
