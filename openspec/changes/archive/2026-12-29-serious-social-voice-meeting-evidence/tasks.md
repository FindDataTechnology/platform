# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/serious-social.yaml` 为 `us-zhiyu-voice-meeting` 登记 `links.changes: [serious-social-voice-meeting-evidence]`，蓝图 version 11→12、updated 2026-12-29 并追加 history v12（故事正文、acceptance 文本与 `status: draft` 保持不变）
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 绑定 `node scripts/test-serious-social-stories.mjs --story us-zhiyu-voice-meeting --scenario acc-zhiyu-voice-1`，声明覆盖 `us-zhiyu-voice-meeting.acc-zhiyu-voice-1`
- [x] 1.3 新增 `specs/serious-social-voice-meeting-evidence/spec.md` 规格增量，锁住会中场主点名分身 → 分身回应回写会话文字记录 → to-say 取到 → speak 合成语音，以及可复跑探针口径
- [x] 1.4 新增 `scripts/test-zhiyu-voice-meeting.mjs`：真跑 `registerZhiyuRoutes` + 会议 agent 路由 + 假词元语音通道的 loopback HTTP 集成测试（会议 open → 场主 join → utterance 音频经 STT 转写「@我的分身 这个方案你怎么看？」→ 房间路由只唤醒被点名的分身 → 回应以 kind=agent + replyToSeq 回写会话记录 → to-say 取到回应 → speak 用目录默认音色合成 WAV）
- [x] 1.5 在 `scripts/test-serious-social-stories.mjs` 新增 `us-zhiyu-voice-meeting.acc-zhiyu-voice-1` 场景探针：锚定 `gateway/zhiyu/meeting-agent-routes.js`（utterance/to-say/speak）、`gateway/zhiyu/meeting-agent.js`（`deliverEvidenceMessage` + `humanMessageHook`）、`gateway/zhiyu/room-router.js`（`matchMentions`/`resolveMentions`、点名优先、`kind: "agent"` 与 `replyToSeq`）与 `gateway/zhiyu/index.js`（`registerMeetingAgentRoutes` 接 `humanMessageHook`）并真跑 `scripts/test-zhiyu-voice-meeting.mjs`（不读静态文案、不伪造回执）

## 2. 验证

- [x] 2.1 `node scripts/test-serious-social-stories.mjs --story us-zhiyu-voice-meeting --scenario acc-zhiyu-voice-1` → `pass us-zhiyu-voice-meeting.acc-zhiyu-voice-1: 真跑：会中场主点名分身 → 分身回应回写会话文字记录 → to-say 取到 → speak 合成语音`（exit 0）
- [x] 2.2 `node --test scripts/test-zhiyu-voice-meeting.mjs` → `tests 1 / pass 1 / fail 0 / skipped 0`（exit 0）
- [x] 2.3 `node scripts/check-story-acceptance-decl.mjs serious-social-voice-meeting-evidence` → `serious-social-voice-meeting-evidence: 1 scenario declaration(s) valid`（exit 0）
- [x] 2.4 `node scripts/check-product-blueprint.mjs --strict product-blueprints/serious-social.yaml` → `product-blueprints/serious-social.yaml: OK — 7 story(ies), version 12` + `✔ strict 通过`（exit 0）
- [x] 2.5 `openspec validate serious-social-voice-meeting-evidence --strict` → `Change 'serious-social-voice-meeting-evidence' is valid`（exit 0）
- [x] 2.6 story-gap-scan：story 侧 `links.changes = ["serious-social-voice-meeting-evidence"]`，`loadInFlightPlans` 中已被 `serious-social-voice-meeting-evidence` 认领，`gapStillOpen=false`
- [x] 2.7 `node scripts/check-product-blueprint.mjs changes --strict` → 11 处违反全部为基线既有、输出中不含 `serious-social-voice-meeting-evidence` / `us-zhiyu-voice-meeting`
- [x] 2.8 回归：`node --test scripts/test-meeting-agent-routes.mjs` → `tests 11 / pass 11 / fail 0`（既有会议 agent 契约不受影响）；`node scripts/lint-changed.mjs` 对本包 2 个 JS 改动文件无告警（仅基线无关文件 1 warning）
- [x] 2.9 `git diff --check` 无输出（exit 0）

## 3. 诚实边界 / 未做

- [x] 3.1 不改 `gateway/zhiyu/*` 运行时行为，不改 `product-blueprints/serious-social.yaml` 故事正文、acceptance 文本与 `status: draft`（verified 由 Tide gate/verdict 按场景证据结算，不手改）
- [x] 3.2 本工作树未带 `node_modules`，相关测试通过指向本机共享依赖目录的仅本地、被 `.gitignore` 忽略的 `node_modules` 符号链接运行；该链接不入库、不属于本变更内容；测试真跑依赖本机 PostgreSQL `zhiyu_test`（测试运行时派生 schema，进程退出清理）
- [x] 3.3 测试中的「假词元语音通道」只替换上游 STT/TTS（127.0.0.1 loopback），不替换网关路由、zhiyu store、room-router 与 meeting-agent-routes；真实上游语音密钥/外网不在本包验证范围
- [x] 3.4 change 停留在活跃区由 Tide land 流程归档并合并 spec delta；本包不改历史归档 change
- [x] 3.5 工作树初始存在无关的运行态修改 `.facet-acp-sessions.json`，本包未触碰

## Workflow follow-up

- Tide land 归档 `serious-social-voice-meeting-evidence` 时，把 `specs/serious-social-voice-meeting-evidence/spec.md` 合并进 `openspec/specs/serious-social-voice-meeting-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 故事 `status: draft` 的 adoption 由人/蓝图流程决定，本包不手改为 verified。