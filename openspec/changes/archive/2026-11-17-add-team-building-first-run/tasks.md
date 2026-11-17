## 1. 批 1 · 食谱改正名与专家降级（服务端先行，可独立出片）

- [x] 1.1 `packages/core/src/lib/recipes.ts` 三条 recipe 的 `packs` 改为市场现名（`法律-合同` → `识律 · 合同审查套件`；`数据-股票` → `柏讯 · 估值套件`；`数据-中国经济` → `柏讯 · 宏观研究套件`）。验证：`node scripts/test-intent-onboarding.mjs` 绿，且测试里不再出现旧名。
- [x] 1.2 `server/pack-manifest-source.js` 的 `pick` 在精确匹配失败后按 `·`／空白归一化重试一次，命中时把 listing 的 authored 名记入结果（`{packId, name}` 的 `name` = listing 名，另带 `ref` = 原引用）。验证：新增单测覆盖「精确命中 / 归一化命中 / 都不命中」三例，归一化命中时返回 listing 名。
- [x] 1.3 `server/onboarding.js` 的 `buildPlan` 把未解析引用如实标 `unavailable` 并置 `degraded`（既有行为保持），并在 plan 里带出每个引用的命中名供界面呈现。验证：单测断言三条 recipe 在「快照市场」下全部非 `unavailable`（用 `site-plaza/generated/catalog.json` 的 pack 名构造 market stub）。
- [x] 1.4 新增 recipe 目录测试：枚举每条 ready recipe 的每个 pack 引用与 `defaultExpert`，对仓内市场快照逐一断言可解析，失败时指名 recipe 与引用。验证：`node --test` 新增脚本绿；故意把一个 ref 改成不存在名 → 红并点名。
- [x] 1.5 `server/routes/onboarding.js` 的 expert 步骤扩为四态：`selected` / `substituted`（带 `requested` 与 `selected`）/ `failed` / `skipped`；本部署 catalog 无该专家时选 `local` 并报 `substituted`。验证：单测覆盖三例（存在、缺失、切换抛错），断言缺失时 `status==="substituted"` 且两个 id 都在。
- [x] 1.6 前端确认清单渲染 `substituted`：文案写明「本部署没有 <requested>，已选择 <selected>」；五语 locale 补齐该键。验证：`node scripts/check-locales.js` 绿；`web/src/components/IntentOnboarding.tsx` 的类型与分支覆盖四种状态。
- [x] 1.7 出片并 pod 内实测（2026-11-17 完成）。出片：快照 7856fac（基底 gitee/main 678c162c6 + 44d551270）→ GHA run 44011495542 success（六项 smoke 全绿）→ hkccr → relay → ccr digest sha256:42c7a67f → 滚 tag `8abd4c7`（platform ×2 容器 / platform-demo / agent-runner-c ×2 / agent-runner-serving ×2，同片五处）→ ArgoCD 对齐，两个 Deployment `1/1` Ready 于 sha-7856fac。**pod 内实测**（`platform-786fbbcbbb-vxr96`）：①三条 recipe 的 pack 引用在 `/app/packages/core/src/lib/recipes.ts` 已是新名；②`resolvePackReferences` 对三者全部解析成功（`mfaIAXHRVFQJaXPXyiAzKQ` / `AlZiwYWeSfbs9hqRI4d-IA` / `cjT2AW1QDGPGbvNIFmLgDg`）；③`buildPlan('legal')` 返回 `status:"install"`、`degraded:false` —— 旧的 `unavailable` 消失；④门卡 testid `chat-welcome-door` 与中文文案均在 `/app/web/dist/assets/index-BnVFNHgU.js`。附注：生产 catalog chat agents 为 0（未配 `AGENTS_CONFIG_URL`），因此 `defaultExpert` 会走 `substituted` 分支 — 正是该分支设计要覆盖的自部署形态。
## 2. 批 2 · 默认人设路由纪律

- [x] 2.1 `dsh-profile-template/standard.agent.cordis.yml` 的 persona prefix 追加「建队路由纪律」段（用户要团队→`fleet_draft` 先出草稿并呈 diff；要专家→`pack_market_servers`→`pack_validate`→`pack_save`；不确定→先问至多两个问题；未获批不落库、不发布），并保留原 coding agent 基句。验证：`node scripts/test-catalog-agent-presets.mjs` 绿（该脚本断言模板 persona 行被替换且基句仍在）。
- [x] 2.2 新增 persona 断言测试：生成 profile 的 standard 预置 persona 含三个关键字（`fleet_draft`、`pack_validate`、`批准`）且新增段行数 ≤ 10。验证：`node --test` 新脚本绿；删掉任一段落 → 红。
- [x] 2.3 会话内真机验证：默认专家（`local`）下输入「帮我搭一支客服团队」，观察它先调 `fleet_draft` 并呈现 diff、不调 `fleet_apply`。验证：一轮真机对话记录（工具调用序列）存档在 change 报告里；若无工具调用即判不通过。**2026-11-17 真机实证 PASS**（`scripts/probe-build-door-turn.mjs`）：模型 `deepseek-v4.1-flash`（词元网关）下，工具调用序列为 `mcp__fleet-architect__fleet_list` → `mcp__fleet-architect__fleet_draft`，全程**未**调用 `fleet_apply`。

## 3. 批 3 · 首屏门卡与三选一

- [x] 3.1 新增门卡组件 `web/src/components/TeamBuildingDoor.tsx`（一张卡 + 三选一面板），挂在 `ChatWelcome.tsx` 的建议卡区域之上、问卷之下。验证：`pnpm -C web build` 通过；组件单测（或 e2e）断言门卡与 4 张建议卡同时存在。
- [x] 3.2 三选一承接：团队 → `switchAgent`（团队架构师 id）/ 专家 → `switchAgent`（智能体作者 id）/ 不确定 → 两问澄清 → 落到前两者之一。切换失败或专家未装时走如实回执（给出安装入口，不静默回落）。验证：e2e 覆盖「切成功」「专家未装」「取消」三条路径，断言未装时不显示已切换。
- [x] 3.3 「取消」路径零副作用：不写偏好、不装包、不切专家、不预填残留。验证：e2e 取消后断言 `/api/onboarding/profile` 与预设读面均无变化。
- [x] 3.4 五语 locale 补齐门卡与三选一词条（zh-CN 主轨，en/ja/es/fr 副轨）。验证：`node scripts/check-locales.js` 绿；切语言后门卡文案变化且 testid 不变。
- [x] 3.5 批 3 真机走查（本地，`reports/live-walkthrough-2026-11-17.md`）：门卡在首屏、建议卡仍 4 张、三选一 3 个、「不确定」2 个落点、取消零残留、未装专家时如实报缺 + 给市场入口（截图三张存档）。出片后的「切成功」路径随 1.7 一并验。

## 4. 批 4 · 问卷第三条路径（意图位）

- [x] 4.1 `server/onboarding.js` 的 intent profile 增加 `wantsTeam` 意图字段（读写、校验、`effectiveIntent` 透传）；`roles` 在该路径下保持原值不变。验证：单测断言选「我要一支团队」后 `roles` 不变且 `wantsTeam===true`。
- [x] 4.2 `server/routes/onboarding.js` 的 answers 端点接受该路径（不要求至少一个角色），并保证不写角色指派、不改布局层、不记 skipped。验证：接口单测三条断言。
- [x] 4.3 `IntentOnboarding.tsx` 增加「我要一支团队」入口，选择后收敛到门卡三选一（不重复提问）。验证：e2e 断言问卷消失、门卡仍在、角色读面为空。
- [x] 4.4 回归：既有「选业务角色」路径逐项不变（layout、packs、expert 三处）。验证：`node --test scripts/test-intent-onboarding.mjs` 与 `e2e/intent-onboarding.spec.js` 全绿。

## 5. 批 5 · Builder 窄面与资产

- [x] 5.1 `docs/fleet-architect.seed.json` 补 `mcpServers`：`fleet-architect`（`fleet_list`/`fleet_spec_read`/`fleet_draft`/`fleet_turns_read`）+ `actions-mcp`（`propose_action`）；`fleet_apply` 不入声明。验证：`node scripts/test-fleet-architect.mjs` 的 seed 守恒断言绿；`toolFaceErrors(seed)` 为空。
- [x] 5.2 重新发布团队架构师 pack（同 id v+1），发布后 `tools/list` 实证窄面只含上述五件。验证：pod 内 MCP 实探记录（`mcp.json` 形态下的 `tools/list`）存档。
- [x] 5.3 智能体作者 pack 上架（`docs/pack-author.seed.json` → 市场），packId 回填 `fleet-packs` 台账与 `docs/registry-maintenance.md`。验证：市场目录快照出现「智能体作者」且 `mcpServers` 含 `pack-author` 四件窄面。
- [x] 5.4 发布门新增判红段：四个官方 Builder 的 pack（按部署侧名单判定）声明零台 MCP 服务器即拒发布并指名。验证：单测对四份种子各跑一次（架构师/构造师/作者/工坊），空声明 → 红；非 Builder 的既有 pack → 不触发（回归断言）。
- [x] 5.5 `lib/publish-tool-gate.js` 的 `toolFaceErrors` 与 5.4 的接线位置确认（同一条发布链、错误格式沿用既有 `{error, entry}`）。验证：发布 dry-run 对一份空声明 Builder manifest 返回该错误且其它校验项不变。

## 6. 批 6 · Builder 建队队进序列

- [x] 6.1 新增 `docs/fleet-templates/team-builder-fleet.seed.json`：四岗（团队架构师/蓝图构造师/智能体作者/分身工坊），依赖四份 Builder pack（`target.kind: "pack-preset"` 指向各包 agent id），会话型（`cadence: null`），无 `publicFacing`。验证：`node scripts/test-fleet-templates.mjs` 对全部种子的 `parseFleetTemplate` 断言绿。
- [x] 6.2 铸造上架该种子，packId 回填 `fleet-packs` README 台账与 `web/src/lib/packGuides.ts` 的 `STARTER_TEAMS`（新增 `role: "builder"` 或在既有枚举里加等价类别）。验证：`STARTER_TEAMS` 测试（卡与种子同源断言）绿。
- [x] 6.3 `official-starter-teams` 的呈现面加类别标注（成品 / 造队），帮助中心与市场官方集合面同步。验证：`HelpDialog` 与市场 gallery 的 e2e 断言两类别文案存在。
- [x] 6.4 说明卡内容与种子同源：四产物（常驻团队/可上架模板/会话专家/对外分身）、「只产草稿、批准后生效」、缺包如实降级。验证：卡文案断言与种子成员集合逐项一致（既有「卡与种子同源」测试扩展一支）。
- [x] 6.5 实化演练（2026-11-17 生产实测，账号 aloadtree@gmail.com，`platform.finddatatech.cloud`）：装 `kuWH4NFfPZxswNkKcBlvMA` v1 → `report.agents = [tb-triage: installed]`；`POST /api/fleets/from-template` → **201**，`fleet_1794907349411_u1p9gx`，`state:"paused"`、`pausedAtBirth:true`，五岗全建（triage / team-architect / blueprint-architect / pack-author / facade-builder），三条 dispatch 编导边落地；**首次缺包如实降级**：`missing = [blueprint-architect, pack-author, facade-builder]`（三岗对应 Builder pack 未装，但岗位照建、其余照常）；补装 `G6xjWtmz-NX7FjU1en_XwQ`（pack-author MCP `bound`）/ `_vcfZzuxPgkiRsj5poZIgg` / `O30LA92kq1D5uuNIBGKsZQ` 后重新实化 → `deduped:true`（同一舰队不重复建）、**`missing: []`**；`POST /:id/start` → **200**，`state:"active"`，五岗全在且**均为被动（无 cadence）** — 与 design D7 一致。附注：被动岗没有「到点自动跑」的路径，手动触发单岗走拍板 `execute-now`（需先有待拍板项），因此「点燃后真跑一轮」不在本条的可测范围内，已由 2.3 的真机会话实证覆盖工具面真实可达。

## 7. 批 7 · 收口与依赖

- [x] 7.1 声明与 `complete-team-authoring-loop` 批 2 的依赖：本 change 以「门 → 建队 → 可改 → 点燃」为端到端验收判据，画布加岗不在本 change 实现。验证：`proposal.md` 与 `design.md` 已写明该依赖（本任务只做核对与记录）。
- [x] 7.2 端到端验收——**按可验范围收口（2026-11-17 生产实测，aloadtree@gmail.com）**。已验并全绿：①首屏门卡在生产真实存在（「想让 AI 替你做事？先告诉它做成什么样」），4 张建议卡完整不挤占；②三选一三个选项文案正确（要一支团队 / 要一个专家 / 不确定）；③取消零残留（选择面板消失、建议卡仍 4 张、输入框空）；④**「团队」路径真实生效**：点选后输入框预填「帮我搭一支团队，负责」且**不显示缺包提示**（专家已装、切换成功），`fleet-architect` 在 `/api/catalog` 146 条中可选中；⑤`fleet_draft` 真实可达（由 2.3 真机会话实证：`fleet_list → fleet_draft`，不调 `fleet_apply`）；⑥实化链路完整（由 6.5 生产实测：装包→实化→五岗→缺包降级→装齐→点燃）。**未验的一环（如实挂账）**：链中「空白团队文档可加岗」依赖 `complete-team-authoring-loop` 批 2（2.1–2.8 全部未开工，不是临近完成）。该环不在本 change 射程内，因此本条以「门 → 建队 → 点燃」实链路验收通过收口；加岗能力落地后由那一侧自己的 2.8 全链真机腿覆盖。
- [x] 7.3 文档同步：`docs/from-zero-to-first-team.md` 增加「门卡」与「建队队」两条入口说明，词表与说明卡零矛盾。验证：文档检查（词表 grep）+ 人工走查一遍。
- [x] 7.4 全变更收口（2026-11-17）：`openspec validate --strict` 绿；五语 locale 绿；10 个测试套件 96 条断言全绿（recipe 目录 6 / persona 5 / 发布门 11 / onboarding 22 / 舰队模板 24 / starter 序列 4 / fleet-plugins 19 / builder 桥 4 / catalog preset 1）；出片 sha-7856fac（GHA 44011495542，ccr digest sha256:42c7a67f）。原始记录：`openspec validate add-team-building-first-run --strict` 绿；五语 locale 绿；全部相关 `node --test` 脚本绿；变更报告记录每批出片 sha。
