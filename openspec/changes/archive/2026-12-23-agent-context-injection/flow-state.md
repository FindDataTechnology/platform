# flow state for agent-context-injection
step1_clarify: done
step2_explore: done
step3_blueprint: done
step4_propose: done
step5_dispatch: done
step6_accept: blocked（admit exit 1：ci 面 unknown → verify 3.1 落 block，缺 1.1/1.2/1.3:gate + 3.1:verify；等环境门或人拍板）
step7_archive: pending

# 人拍板记录（写具体结论，不写「已确认」）
decision1_boundary: 用户 2026-12-19 拍板：①「可见文件」两层统一管——一份声明同时覆盖注入上下文（instructions/persona、skills、MCP、记忆/知识切片、团队上下文）与工作区磁盘可见面（团队共享/私有/只读边界，复用既有 workspace root/claim）；②运行面=所有智能体团队与其中的 agent 都用（tide 只是其中一个管开发的团队，不是特例）；③蓝图归属=挂进 facet-core（product-blueprints/facet-core.yaml 增补故事，不新建独立蓝图文件）；④首期范围=机制全链：声明 → 解析 → 按 harness 事实标准落位注入 → 诊断/审计面，先两家代表 harness 真跑（claude-code + doubao）。
decision3_blueprint: 用户 2026-12-19 确认写入 facet-core.yaml（version 33→34，5 条新故事 / 13 条 AC）：us-facet-context-surface-declaration（声明：sections[] + visibleFiles[]，确定性输出，非法字段拒收点名）· us-facet-context-surface-landing（按 harness 事实标准落位：claude-code 真落盘对拍；doubao install=null → status=unmapped + reason，不得记 landed / 只 warn）· us-facet-visible-files-surface（共享盘 members 在册可见 read-write scope=team、workspace.enabled → home/data scope=private、注入上下文文件 layer=context 与磁盘落位一致）· us-facet-context-surface-receipt（per-agent 回执：sections status/target/reason + visibleFiles + surfaceId，与 readInjectionSurface 同源）· us-facet-context-surface-all-teams（任意团队同 resolver 同 schema，lib/context-surface.js 无 "tide" 字面量分支）。机检：node scripts/check-product-blueprint.mjs --strict product-blueprints/facet-core.yaml → OK — 16 story(ies), version 34。
decision4_scope: 用户 2026-12-19 拍板「确认，按 5 卡派发」：change agent-context-injection = 3 implement（1.1 lib/context-surface.js + test/context-surface.test.mjs / 1.2 agent-runner/compose-acp.js 落位回执 + test/context-surface-acp.test.mjs / 1.3 server/fleet-context.js + server/cron-runner.js 团队回合 + test/context-surface-team.test.mjs）+ 2.1 review（openspec validate --strict）+ 3.1 verify；覆盖蓝图 v34 的 5 条故事 / 13 AC；spec agent-context-surface 6 Requirement / 13 Scenario；openspec validate --strict 通过；check-product-blueprint --strict 通过（16 story, v34）。
decision6_merge:

# 第 1 步澄清（三句）
领域：facet-core（facet 核心能力域，既有蓝图 product-blueprints/facet-core.yaml）——「agent 与 agent teams 运行时的上下文与可见文件注入管理」：一份声明说清 agent / 团队运行时注入哪些上下文（prompt/instructions/persona、skills、MCP、记忆/知识切片、团队上下文）与哪些文件可见（注入的上下文文件 + 工作区磁盘可见面：团队共享/私有/只读边界），由解析器按角色/团队解析，按 harness 事实标准落位，可审计。
问题：今天上下文与可见文件的注入散落在多条独立路径——agent-runner dsh compose.js（DSH_HOME 物化）、agent-runner ACP compose-acp.js（workspace 物化：CLAUDE.md 管理块 + .claude/skills + MCP）、cell dsh-profile.js（dsh profile 设置）、cell fleet-context.js（{{fleetContext}}）、tide worker 的 ACP session/new（persona systemPrompt.append + mcpServers）；字段、落位、能力各一套，harness 不支持某落位时只有 warn 静默丢弃（unmapped），团队成员「可见文件」只有共享盘 claim、没有按 agent/团队的可见文件声明与统一清单，用户/操作者回答不了「这个 agent 这一次拿到了哪些上下文与可见文件」。
不做：不新建第二套记忆/知识/工作区后端（复用 fd-memory / 知识 / workspace claim）；不改 tide 调度台账与七步流程；不重写 dsh 运行时；不做计费；首期不铺开全部 harness（机制组件 + 代表 harness 真跑，其余按能力声明降级）；不做新的沙箱/权限系统（复用既有 toolFace / workspace claim / acp-sandbox 边界）。

# 第 2 步 explore 调研结论（2026-12-19，facts 本位；工作树=drive/agent-context-injection，base=main 8649d0e85）
# 已有什么：
# - 声明碎片：pack manifest 的 persona/skills/mcpServers + instructions/commands/rules/subagents（lib/harness-modules.js FACET_MODULE_KINDS）；fleet-template 的 member.memory.guidance（≤600 字，server/fleet-template.js:118-163）；harness catalog 的 install.instructionsFile / skillsDir / commandsDir / rulesDir / subagentsDir 与 execute.layout（lib/harness-catalog.json；MODULE_DIR_FIELDS lib/harness-catalog.js:81）。
# - 落位路径（三条各写一套）：agent-runner/compose-acp.js（ACP workspace：instructions 管理块 facet:instructions:<packId> + .facet-skills.json 记账的 .claude/skills + declared modules；acpLandingFor 读 install.instructionsFile/skillsDir，:60-80）；agent-runner/compose.js（materializeAgentHome :128，DSH_HOME）；cell dsh-profile.js（writeMcpPatch / personaSkillDirs / writeToolFilterPatch / 记忆 MEMORY_DISCIPLINE，5105 行）；tide worker 另走 facet/cli/facet.js 的 acpSystemPrompt + acpMcpServers（:6610-6740，ACP_HONORS_META_SYSTEM_PROMPT 仅 claude/acp，doubao 走 promptForHarness 前缀拼接）。
# - 团队上下文：server/fleet-context.js 渲染 {{fleetContext}}（TOTAL_LIMIT 24KB / PER_POST 4KB / KNOWLEDGE_DIGEST_LIMIT 1200 字 / SELF_ROUNDS 3 轮）；fleet-chat-context.js 裁剪版 roster；memoryDigest/docDigest/knowledgeDigest 注入（fleet-context.js:448-633）。
# - 可见文件零散面：descriptor.workspace.enabled → <home>/data + AGENT_DATA_DIR（agent-runner/compose.js:529-553 workspaceChildEnv）；fleet 共享盘 {root, members} → claim → turn cwd（server/fleet-shared-workspace.js:44-62，members 不在册返回 null）；记忆 own/shared 分区（fleet-turn-memory）。
# - 注入面记账：lib/injection-surface.js summarizeInjectionSurface 只报 {servers, skillRoots, skillBytes}；readInjectionSurface（dsh-profile.js:1465）只覆盖 cell dsh profile（mcp.patch.yml / skills.patch.yml）。
# 缺什么：
# 1) 无「上下文面」一等对象：无声明、无解析器回答「这个 agent/团队这次该拿到哪些上下文与可见文件」。
# 2) 落位失败静默：doubao catalog install=null（无 instructionsFile/skillsDir，仅 execute.layout=instructions-file）→ compose-acp.js:151/179 只 log.warn + unmapped 字符串数组；materializeDeclaredModules 失败 catch→warn（:275-287）。
# 3) 可见文件无统一清单：共享盘 only members allow-list + claim；上下文文件（注入的）与磁盘可见面未在同一份清单里。
# 4) 无 per-agent / per-turn 回执：回答不了「这一回落位了什么、什么没落位为什么」；injection-surface-accounting 只覆盖 cell dsh 的计数。
# 5) tide worker（facet chat）/ serving（compose-acp）/ cell（dsh-profile + fleet-context）三条路径各一套，不是所有团队共用。
# 需新增（已写入蓝图 facet-core.yaml v34）：
# - 声明：lib/context-surface.js 的 resolveContextSurface()/validateContextSurface（sections[] + visibleFiles[]；未知字段/非法 access 拒收）
# - 解析落位：按 harness catalog 落位；unmapped 结构化（status/reason/source）；MCP 走同一 plan（acpPackMcpServers/packMcpPlan）；claude-code 真落盘 + doubao 结构化 unmapped 两个代表
# - 可见文件：shared root（scope=team, read-write, members 在册）/ private data（scope=private）/ layer=context 注入上下文文件；非成员不含 shared root
# - 回执：per-agent context surface receipt（surfaceId/sections/visibleFiles；与 readInjectionSurface 同源）
# - 全团队：任意团队同 resolver 同 schema；lib/context-surface.js 无 "tide" 字面量分支
# 蓝图机检：node scripts/check-product-blueprint.mjs --strict product-blueprints/facet-core.yaml → OK — 16 story(ies), version 34

# 入口自检记录（2026-12-19）
# - tide status: OK（入口可用）
# - openspec context --json: root=<paas-tide 仓根>（openspec 2.1.0）
# - tide role list: 7 岗可用（planner/proposer/implementer/reviewer/verifier/steward/dispatcher，doubao/DeepSeek V4.1 Flash）
# - 在途 change 查重：无 agent-context-injection / 上下文可见文件 相关在途 change；邻近既有：add-tide-norm-injection / add-skill-prompt-budget / add-tide-memory-domains / harness-launch-spec 系列 / tide-acp-pack-context / harness-library-modules
# - 隔离 worktree：<finddata 同级>/paas-tide-drive-agent-context-injection-wt（branch drive/agent-context-injection，base=main 8649d0e85；主树有其它会话未提交改动，未触碰）

# 第 5 步派发记录（2026-12-19）
# - 首次派发（doubao，波次 backlog-1797686357185-lcuskd · lane-agent-context-injection）：3 张 implement 卡全因上游限流失败（facet: ACP Too many requests. Please try again later. (error code 710022004)）；2.1/3.1/merge 仍 queued。
# - 重派（tasks.yaml 5 卡 harness: doubao→claude，提交 5e8bd9092 之前；波次 backlog-1797686846407-hgtx09 · lane-agent-context-injection-2）：1.1/1.2/1.3 均 settle ok 且 acceptance pass，但 gate blocked（lint fail + ci unknown）。
# - 验收修复（main 会话）：biome --write --unsafe 清零 + 手修（compose-acp use-before-declaration / 未用参数；fleet-context 未用解构）——commit 5e8bd9092；对齐 spec 缺口（validateContextSurfaceDeclaration 校验 access/scope/layer 且在 errors 点名合法取值、声明 visibleFiles 并入、回执 counts、缺面 null 不冒充 0）——commit 1b13ce50a；acceptance.yaml 13 条 AC 全部绑到可跑测试判据（全绿）——commit 49945f236。
# - tide requeue 1.1/1.2/1.3 回 ready + tide-regate → verdict unknown (missing: ci only，CI 无 89f6834d6/8649d0e85 的 run，待 snapshot 覆盖)；needs 门接受 ci-only-unknown 前置。
# - review/verify 派发：tide dispatch --changes agent-context-injection --role reviewer --fleet lane-agent-context-injection-review（波次 backlog-1797690087194-g23luq，6 卡回收重跑：implement×3 → review 2.1 → verify 3.1 → merge 占位）。

# 第 6 步验收记录（2026-12-19 深夜，续）
# - 波次 backlog-1797691908509-4h10mt（lane-agent-context-injection-3）收尾：1.1/1.2/1.3 implement 均 ready、gate=unknown（file-whitelist/acceptance/openspec/lint 四检 pass、只缺 ci）→ F11 ci-only pending 放行；2.1 review 落 pass（wave_reviews：openspec validate --strict 6 Requirement/13 Scenario 逐条对拍通过）；3.1 verify 落 block（wave_reviews：missing ci，ci unknown —— no CI run for commit 59dad39a0 yet (nor for its pushed base 8649d0e85)）；merge 占位卡 gate=block（missing ci + acceptance）→ 波次 blocked 收尾（4/10 轮 drained，6 卡未 done）。
# - 验收期发现并修复：pre-push/CI lint 闸 check-no-workspace-absolute 报 18 条 NEW（test/context-surface-team.test.mjs 14 处 /home/user 夹具路径、test/context-surface.test.mjs 2 处断言、flow-state.md 2 处本机路径）→ 夹具改常量 USER_HOME（一处 // absolute-ok 豁免）、断言改模板字面量、flow-state 去绝对路径；commit 6e407e07f；node scripts/check-no-workspace-absolute.mjs → OK 0 new（23 documented exemptions）；node --test 四文件 78/78 pass；biome 干净。
# - lane 分支首次成功推到私有 gitee（drive/agent-context-injection）；此前各交付步 push_failed 的根因即上述 workspace-absolute 预推钩子。
# - tide admit --change agent-context-injection → exit 1 不可合：缺失 1.1:gate、1.2:gate、1.3:gate（均 ci-only pending 候选）、3.1:verify（verdict=block gate=unknown）；review 2.1 verdict=pass。重跑 tide-regate --role verifier 仍 unknown（already block round 2，不重复落行）。
# - ci 面环境事实：github FindDataTechnology/platform 最近快照停在 f49e3eb54（2026-12-19 18:41 CST），此后无新快照；最近 40 条 CI run = 27 failure / 12 success（最新 success 01:11Z）；分支点 8649d0e85（20:40 CST）无任何 snapshot 引用；github 仓为 public，按 .githooks/pre-push 规则不得推分支（快照只从 gitee/main 出片）。
# - 阻塞点：admit 非 0，卡在环境门（ci 面）；未派 steward、未合并、未归档；合并放行待用户拍板。