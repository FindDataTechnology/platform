# Proposal

## Why

壹座的用户旅程基线（`yizuo-user-journey/baseline-2026-12-02.md`，prod 真身份实测）暴露的不是零散 bug，而是**第一屏没有"人"**：

1. **默认人格是通用编码助手，不是产品故事里的第一个 agent。** 新账号解析到 `standard`（`dsh-profile.js` 的 `DEFAULT_AGENT_PRESET`）。公司为"第一个 agent"专门做的三件东西——主理人人格（`team-steward` pack）、首启观察卡（`FirstRunCard` + `/api/steward/first-run`）、建队门卡（`TeamBuildingDoor`）——都是**叠在这个通用 agent 上面**的卡，身份和卡对不上。而内置的"家族管家"只是副驾兜底，从来不是默认。
2. **「标准模式」是选择器里的一行，且是最贵的一条路径。** 它与 `local`（FD）是同一台运行时的两个名字；点它要重写全量 MCP 面并重启（2026-12-02 实测：41 个 server → 180s 握手超时 → `preset switch failed`）。
3. **选了不生效，而且用户无从知道。** 已开始会话里换角色，dsh 拒绝重组合成，服务端只写日志、客户端收一个无补救信息的 toast（`This session has already started`）。
4. **冷启动窗口打开页面，「标准模式」整行消失。** `list_presets` 在 dsh ready 前被拒，客户端只请求一次；`ready` 广播只补 `agents`/`models`，不补 preset 名册。
5. **换完人格，头部标签还是旧名字。** 成功切换只广播 `current_preset`，不同步 `currentAgentId`。

这些单独看都是"小问题"，合起来是：**非技术用户在头 3 分钟里既看不到产品想给他的人，也搞不清当前是谁，切换还静默失败。**

## What Changes

**A. 第一个 agent 是真的（默认解析）**

- 内置主理人 `official-steward`（`server/family-manager.js`）：免安装、稳定 id、显式工具面（`fleet-architect` 的读/起草面），随每次部署种下。
- 解析顺序改为：**用户的显式选择 → 已装的 `team-steward` pack → 内置主理人 → `standard`（根，兜底）**。
- 引入 `agent.preset.explicit` 标记：只有用户亲手切换过才算"显式"。旧的自动写入 `standard` 会被迁移一次到主理人，用户真正选过的 `standard` 不被迁移。
- 部署开关收敛：`FIRST_AGENT=steward|standard|off`（旧 `FAMILY_MANAGER_DEFAULT` / `STEWARD_DEFAULT` / `STEWARD_DEFAULT_PRESET` 保留为兼容输入）。

**B. 选择器只说"与谁对话"（`AssistantPicker`）**

- 不再渲染 `standard` 组合行——它是组合根，不是对话对象。
- 163 行名册加搜索框；无匹配时给空态，不是空白列表。
- `local` 行改称「平台默认助手」并给出副标题（全能力、无专门化）。
- 已开始会话里选需要重组装的角色：**自动新建会话并应用**（服务端在 `switchAgentToInner` 里先落新会话再切 preset），而不是禁用或静默失败。
- 切换成功后同步 `currentAgentId` 并广播 `agent_changed`，头部名字立即对齐。

**C. 冷启动不再丢名册（`server/ws.js`）**

- 抽出 `presetsMessage()`，`ready` 广播补发 `presets` 名册；成功切换后也重推一次，错过首轮请求的标签页自愈。

**D. 首启只留一张卡（`ChatWelcome` / `FirstRunCard`）**

- 观察卡内集齐三岔（起一队 / 造一个专家 / 直接聊）与"本部署没装该专家→去市场"的诚实分支；建队门卡降级为观察卡不可用时的兜底，不再与它并排重复。
- 观察卡的分岔与读取失败解耦：读不到状态时，起步入口仍在。
- 文案全部进五语 i18n（此前是硬编码中文）。

**不做**

- 不删 `standard`：它是组合根、启动兜底、cron/fleet 解析的基座。
- 不改 dsh 的重组合成契约，不动 WS `set_preset` 协议形状。
- 不重做问卷（`IntentOnboarding`）与首果引导（`FirstResultGuidance`）——它们仍按阶段机渲染，只是不再与观察卡争夺首屏。
- 不做市场/发布语义变更。

## Capabilities

### New Capabilities

- `first-agent-default`: 部署默认人格的解析契约（显式选择优先、已装 pack 优先于内置、诚实兜底、迁移只发生一次、开关可关）。

### Modified Capabilities

- `chat-welcome-state`: 首启前景面收敛为观察卡一张（含三岔与诚实缺装态）；门卡仅在观察卡缺席时渲染；观察卡与读取失败解耦。
- `web-chat-ui`: 选择器不提供组合根行；名册可搜索；已开始会话中的角色切换以新建会话落地并说明；切换后头部标签即时对齐。
- `first-run-steward`: 观察卡的分岔不再依赖观察读取成功；三岔文案走 i18n。

## Impact

- **代码**：`server/family-manager.js`（重写为主理人种子 + 解析器）、`server.js`（启动解析）、`server/agent-session.js`（提交/标记/新会话切换）、`server/ws.js`（名册推送）、`db.js`（显式 id 种子）、`web/src/components/{AssistantPicker,FirstRunCard}.tsx`、`web/src/components/chat-kit/{ChatWelcome,ChatHeader}.tsx`、五语文案。
- **测试**：`scripts/test-first-agent-default.mjs`（新增，10 例）、`e2e/agent-presets.spec.js`、`e2e/composer-controls.spec.js`。
- **运维**：`fd-infra-deploy` 的启动清单把三个旧开关收敛为 `FIRST_AGENT=steward`（或删除，走代码默认）。
- **风险**：默认人格变化会改变所有新账号的第一印象；已在跑的账号（已显式选过）不受影响。
