## Why

团队已经是平台一等公民，但只对主人自己是一等公民。`server/routes/fleets.js:1289`
的「Hosted cells are single-owner」决定了今天所有团队读面（综合看板、owner board、管理清单）全部
owner 作用域，非主人探测到的与不存在同形。跨用户唯一能走的路是把自己的**单个**分身或**单个**
agent 部署成 a2a 服务让人委托（`openspec/specs/a2a-agent-serving`），而团队作为整体既不可被发现、
也不可被调用——`docs/multi-agent-collaboration-explore.md:164` 已把这条记为明账：
「市场侧没有『团队即一个 agent』」。

结果是平台已经有「组织」，却只有「点对点打电话」，没有「组织名录」。这一件只补名录：**让人能看见
谁的团队能干什么**，不补调用通路（调用是 `add-team-as-a2a-agent`）。

## What Changes

- 新增**团队卡（Team Card）**：从现役团队派生 + 主人显式发布的摘要对象，schema 是 A2A AgentCard 的
  超集（`name` / `description` / `skills[]` / `version` / `capabilities` 沿用 a2a 词表，平台增量
  `posts[]` / `pricing` / `availability` / `trust`）。一期即按对外形状定型，二期进 registry 不改字段。
- 新增**发布记录**（gateway 侧一行/团队），与团队本体分离：团队表零改列，未发布的团队行为逐字节不变。
- 三级可见性 `private`（默认）/ `listed`（目录可见、调用需批准）/ `open`（白名单内免批）。
- 新增**目录读面** `GET /api/teams/directory`：只下发卡片摘要，按可见性与调用者关系过滤；
  探测一个 `private` 团队与不存在同形。
- 新增**每卡硬配额**（次/日、token/日、金额/日）随卡发布，触顶后如实拒并留痕；本期只做「配额存在且可读」，
  真正的扣减落在一期的调用通路上。
- 发布 / 下架 / 改可见性 / 改配额均为**主人动作**；切到 `open` 必须二次确认并明示「任何白名单内的人可调，
  费用按你的部署键计」。
- **不做**：团队级 a2a 端点与调用语义（下一个 change）；registry / 跨部署发布（二期）；
  目录内的任何对话或委托；团队卡不得承载岗位 prompt、manifest、记忆分区、私窗内容。

## Capabilities

### New Capabilities

- `agent-team-directory`: 团队卡的派生与发布、三级可见性、目录读面与过滤规则、卡片配额的存在与可读性、
  发布/撤回的主人与可见性门、以及「卡上不出现敏感结构」的红线。

### Modified Capabilities

（无。团队本体、管理面、驾驶舱与既有 a2a 服务契约的行为零变更；发布记录是独立对象。）

## Impact

- **gateway（跨用户面必须落在这里）**：新增 `gateway/team-directory.js`——发布行的存储、按可见性过滤的
  目录查询、按 `cellId` 的采样缓存（60s TTL + single-flight，照 `gateway/fleet-board.js` 的既有采样纪律）；
  新增只读端点 `GET /api/teams/directory`、`GET /api/teams/directory/:cellId/:handle`。
- **server（cell 侧）**：新增 `server/routes/team-cards.js`——`GET /api/teams/cards`（本 cell 全部已发布卡，
  供网关采样）、`POST|PATCH|DELETE /api/teams/cards/:handle`（主人发布/改/撤）；新增
  `server/team-card.js`（派生 + 校验 + 白名单字段投影）；表 `team_cards`（`CREATE TABLE IF NOT EXISTS`）。
- **web**：新增目录面（`/teams/directory`，从「智能体团队」导航项内的第三个视图进入，不改既有 slug 语义）
  与发布对话框（团队驾驶舱里的「发布到目录」入口）；卡片渲染复用 `agent-spec-sheet` 的三桶组件 compact 形态。
- **miniapp / app**：本期不接。目录读面是登录后可读的纯 REST，移动端接入与 `add-voice-input-mobile`
  同批考虑，不阻塞本 change。
- **测试**：新增 `scripts/test-team-directory-publish.mjs`（派生/校验/白名单字段矩阵）、
  `scripts/test-team-directory-visibility.mjs`（三级可见性 × 调用者关系 × 同形 404）；
  既有 fleet 套件零扰动（团队表无列变更）。
- **兼容性**：不新增任何必须配置的环境变量；未发布团队的老库升级后 `team_cards` 为空表；
  网关对老 cell（无 `GET /api/teams/cards`）采样失败时诚实降级为空目录，不报错、不影响其它端点。
