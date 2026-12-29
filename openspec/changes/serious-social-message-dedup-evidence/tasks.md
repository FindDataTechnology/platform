# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/serious-social.yaml` 为 `us-zhiyu-message-dedup` 登记 `links.changes: [serious-social-message-dedup-evidence]`，蓝图 version 10→11、updated 2026-12-29 并追加 history v11（故事正文、acceptance 文本与 `status: draft` 保持不变）
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 绑定 `node scripts/test-serious-social-stories.mjs --story us-zhiyu-message-dedup --scenario acc-zhiyu-dedup-1`，声明覆盖 `us-zhiyu-message-dedup.acc-zhiyu-dedup-1`
- [x] 1.3 新增 `specs/serious-social-message-dedup-evidence/spec.md` 规格增量，锁住同源消息跨渠道只保留一行并标注真实来源渠道、不同源消息不按内容误合并与可复跑探针口径
- [x] 1.4 核验既有探针 `scripts/test-serious-social-stories.mjs` 的 `us-zhiyu-message-dedup.acc-zhiyu-dedup-1` 锚定 `gateway/zhiyu/store.js`（`source_message_id` + `messageBySourceMessageId`）、`gateway/zhiyu/im-bridge.js`（`sourceMessageIdFromBody` / `imSourceChannel` / `sourceMeta`）、`gateway/zhiyu/index.js`（嵌入窗 `sourceMessageIdFromBody` + `source: sourceMeta(...)`）并真跑 `scripts/test-zhiyu-message-dedup.mjs`（不读静态文案、不伪造回执）
- [x] 1.5 核验既有测试 `scripts/test-zhiyu-message-dedup.mjs` 走真实 `registerZhiyuRoutes` + `createZhiyuImBridge` 的 loopback HTTP 路径，覆盖 IM 桥先到/嵌入窗先到的跨渠道去重与真实渠道标签、不同源消息不按内容误合并、IM 桥透传 platform/sourceMessageId

## 2. 验证

- [x] 2.1 `node scripts/test-serious-social-stories.mjs --story us-zhiyu-message-dedup --scenario acc-zhiyu-dedup-1` → `pass us-zhiyu-message-dedup.acc-zhiyu-dedup-1: 真跑：IM 桥 + 嵌入窗同源消息 → 会话流一行 + meta.source.channel 真实渠道`（exit 0）
- [x] 2.2 `node --test scripts/test-zhiyu-message-dedup.mjs` → `tests 4 / pass 4 / fail 0`（含 IM 桥先到、嵌入窗先到反向、不同源消息不误合并、cell 桥透传）
- [x] 2.3 `node scripts/check-story-acceptance-decl.mjs serious-social-message-dedup-evidence` → `serious-social-message-dedup-evidence: 1 scenario declaration(s) valid`
- [x] 2.4 `node scripts/check-product-blueprint.mjs --strict product-blueprints/serious-social.yaml` → `product-blueprints/serious-social.yaml: OK — 7 story(ies), version 11`，strict 通过
- [x] 2.5 `openspec validate serious-social-message-dedup-evidence --strict` → `Change 'serious-social-message-dedup-evidence' is valid`
- [x] 2.6 story-gap-scan：story 侧 `links.changes = ["serious-social-message-dedup-evidence"]`，`loadInFlightPlans` 中已被 `serious-social-message-dedup-evidence` 认领
- [x] 2.7 `node scripts/check-product-blueprint.mjs changes --strict` → 基线既有违反与本包无关；输出中不含 `serious-social-message-dedup-evidence` / `us-zhiyu-message-dedup`
- [x] 2.8 `git diff --check` 无输出（exit 0）

## 3. 诚实边界 / 未做

- [x] 3.1 不改 `gateway/zhiyu/*`、`server/zhiyu-im-bridge.js`、`server/bots.js`、`server/routes/bot-events.js`、`web/src/*` 运行时行为，不改 `product-blueprints/serious-social.yaml` 故事正文、acceptance 文本与 `status: draft`（verified 由 Tide gate/verdict 按场景证据结算，不手改）
- [x] 3.2 本工作树未带 `node_modules`，相关测试通过指向本机共享依赖目录的仅本地、被 `.gitignore` 忽略的 `node_modules` 符号链接运行；该链接不入库、不属于本变更内容
- [x] 3.3 change 停留在活跃区由 Tide land 流程归档并合并 spec delta；本包不改历史归档 change

## Workflow follow-up

- Tide land 归档 `serious-social-message-dedup-evidence` 时，把 `specs/serious-social-message-dedup-evidence/spec.md` 合并进 `openspec/specs/serious-social-message-dedup-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 故事 `status: draft` 的 adoption 由人/蓝图流程决定，本包不手改为 verified。