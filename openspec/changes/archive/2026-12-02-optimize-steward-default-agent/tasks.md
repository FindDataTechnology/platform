# Tasks

> 状态记号：`[x]`=已实现且有本地证据（单测/语法/加载器冒烟）；`[ ]`=未完成，行末注明阻塞原因。
> 说明：本机不 build/不跑服务（8GB 规则），运行时验收交 CI/真机。

## 1. 主理人人格与工具面（P1）

- [x] 1.1 `team-steward` persona 种子**已发布上架并真机验证**：facet packId `r6jfwR2ZXcgSLPoYqDhuKg`（v1 公开；v2 瘦身重发），匿名 `GET` 200；**ego 真机**：壹座「智能体市场」出现 → 详情「订阅并安装」成功（`/api/mypacks/install` 200，skills×2 installed，agent `team-steward` 物化）→ 「与谁对话」列出「团队主理人 / team-steward · 技能2 · 工具2」→ 选中后触发器显示「团队主理人」（已加载为当前助手）
- [x] 1.2 读态工具面（已随包发布）：`fleet_list`/`fleet_spec_read`/`fleet_turns_read`；`platform.bundle.json` 含 `steward`+`fleet-architect`；工具面**不含**任何 apply/install/publish/启停（边界单测钉住）。真机：`fleet-architect` 绑定成功；`steward` 面因当前线上 platform 镜像早于本次代码，报 `awaiting-local-binding`，需滚新镜像后激活
- [x] 1.3 起草+提案（已随包发布）：`fleet_draft`（只出 diff）+ `steward_profile_read`/`steward_remember`/`steward_market_search`；无写动作。（v1 曾带 `actions-mcp.propose_action`，v2 因 cell MCP 预算 30/30 上限移除——提案由周扫服务端产出，不依赖它）
- [x] 1.4 工具面边界单测：`scripts/test-team-steward.mjs` 断言白名单只含读/起草/提案、无 `fleet_apply`/install/publish、persona 文本不出现 `fleet_apply`；6/6 通过

## 2. 业务档案（P1）

- [x] 2.1 周扫经 `effectiveIntent({db, email: ctx.cellUserEmail})` 读取首启采集的角色/待办（复用 intent-onboarding profile，按用户隔离）
- [x] 2.2 对话中增量更新档案：steward MCP 面 `steward_remember`（`server/steward-mcp.js` → `server/routes/steward.js` → `server/steward-profile.js` 纯合并，去重/上限/不臆测）；环回桥身份=cell owner，只写用户自己的业务记忆文档（不碰团队/市场）；单测覆盖合并/去重/上限/no-op
- [x] 2.3 缺项「未采集」显式标注：`summarizeProfile` 回带 `missing[]`，`steward_profile_read`/周扫空档案时如实不出提案；单测覆盖

## 3. 周扫与两轴提案（P1）

- [x] 3.1 周扫挂既有节奏（`server/team-steward-sweep.js::attachStewardSweep`，boot + 定时、每舰队每 ISO 周一次），接线在 `server.js`（degrade open，`STEWARD_SWEEP=off` 可关）；单测覆盖「每周一次」
- [x] 3.2 轴一进化提案：`detectTeamGaps` 按 `member_turn_daily` 周聚合找连续失败岗（门槛 failed≥4 且失败率≥50%），带证据；单测覆盖命中与噪声不命中
- [x] 3.3 轴二选货提案：`matchMarketGaps` 读本地策展货架（`team-steward-market.js`，排除已装 mcp.json），token 粗匹配、标 `coarse:true`、带 whenToUse/provenance；单测覆盖匹配/过滤已装/无档案不出
- [x] 3.4 扫描失败隔离：`runStewardSweep` per-fleet try/catch + 顶层 degrade open；单测覆盖 store 抛错时返回 0、不崩

## 4. 默认解析与 onboarding 路由（P2）

- [x] 4.1 部署默认开关（`server.js`）：`STEWARD_DEFAULT=1` 或 `STEWARD_DEFAULT_PRESET` 且该 preset 在 roster 内→无显式选择的新会话默认主理人；否则回落 `standard`；用户显式偏好优先
- [x] 4.2 主理人不可组合时诚实回落：不在 `knownPresetIds()` 即取 `null`→回落 `standard`（roster 既有 broken 标注不变）
- [x] 4.3 `TeamBuildingDoor.tsx`「不确定」分支：本部署装有 `team-steward` 时新增「交给主理人」落点；未装如实说明并给市场入口；5 语言词条已补齐

## 5. 集成验证

- [x] 5.1 端到端真机验收：装包→「与谁对话」已验（ego 真机）；**运行时取证 2026-12-02**：部署级 `STEWARD_DEFAULT=1` 经 fd-infra-deploy（`all-services/prod/platform.yaml`，commit `72bf65bc`）上产，ArgoCD revision=`72bf65bc`；运行中的 cell 进程继承开关（pod 内 `PID 54 /app/server.js`，`CELL_USER_EMAIL=aloadtree@gmail.com`，`/proc/54/environ` 含 `STEWARD_DEFAULT=1`）。镜像 `sha-76e68e7` 内含 `server/team-steward-sweep.js`（更早的 `sha-8b66565` 已含同代码，本次验证用当前滚动片）。cell 启动即挂周扫（boot+定时；日志无 `[steward-sweep] attach failed`）；该 cell 的 30 条提案确由周扫落在 `2026-12-01T09:39:38Z`（`detail.proposedBy=platform:steward`、`week=2026-W49`）；本次 boot 重跑按 open-topic 去重，未产生重复（newest `submitted_at` 仍为 12-01）。注：该 cell 有显式偏好 `agent.preset=lex-selfhelp-advisor` 且 roster 无 `team-steward`，故默认解析被显式偏好/不可组合规则覆盖，未启用时为诚实回落（符合 4.1/4.2）。
- [x] 5.2 造/评分离与「提议≠生效」回归：代码层周扫源码无 apply/approve 路径（`scripts/test-team-steward-sweep.mjs` source-property 用例固定，12/12 绿）；**运行时取证 2026-12-02**：真 cell 库 `decision_items` 中 30 条 `item_type=steward-proposal` 全为 `state=open`（nonOpen=0、executed=0、resolved=0，`executed_at`/`resolved_at` 均 `null`），`proposedBy=platform:steward` 仅由周扫 propose 回调写入（`server.js:3044`）——只落 pending decision，无自动生效。

## 收口（供下一位）

5.1/5.2 的「代码 + 镜像 + 单测」三半均已就绪并上产；只差「真 cell 开开关跑一次周扫」这一运行时取证。开关是 per-cell env `STEWARD_DEFAULT=1`（或 `STEWARD_DEFAULT_PRESET`），在 cell 启动 env 里加，无需改代码。取一次：cell 起来后等首启观察 + 周扫落一条 `steward` 提案到 decision 车道（pending），人批前不生效。

## 本地证据

- 发布上架：`publish_pack.py docs/team-steward.seed.json --author aloadtree@gmail.com` → `{"id":"r6jfwR2ZXcgSLPoYqDhuKg","version":1}`；匿名 `GET https://facet.finddatatech.cloud/api/packs/r6jfwR2ZXcgSLPoYqDhuKg` → 200，`visibility=public`，`agents=["team-steward"]`
- 发布门 `validate_manifest.py --require-locales en,ja,es,fr` → ✓ 通过
- `node --test scripts/test-team-steward.mjs scripts/test-team-steward-sweep.mjs scripts/test-steward-profile.mjs` → **22/22 通过**
- `node --check` 通过：`server.js` / `server/auth.js` / `server/team-steward-sweep.js` / `server/team-steward-market.js` / `server/steward-profile.js` / `server/routes/steward.js` / `server/steward-mcp.js`
- 种子三闸通过：`validatePackManifest` / `toolFaceErrors` / `toolClosureErrors` 均为 []
- `loadLocalMarketItems()` 冒烟：读 40 条本地策展 MCP 条目，缺文件降级为 []
- `openspec validate --strict` → valid