# flow state for facet-steward-team
step1_clarify: done
step2_explore: done
step3_blueprint: done
step4_propose: done
step5_dispatch: running
step6_accept: pending
step7_archive: pending

# 人拍板记录（写具体结论，不写「已确认」）
decision1_boundary: 用户 2026-12-19 两轮 interaction_ask 拍板：① 驳回初始「tide 域」建议（tide 只做 coding；系统 ~16 领域各有方案，做智能体有平级团队 Builder 建队队）→ 蓝图域 = 新建 facet-steward-team（product-blueprints/facet-steward-team.yaml）；② 定位 = facet 的新智能体团队「主理人团队」——用户自带的第一个团队 / 管家团 / 秘书团 / 智囊团：帮用户发现并安装系统已有的智能体团队、了解各团队信息、统筹工作计划、给建议、告知系统任务，并作为个人数字分身的大脑（本期目标：全景记忆+偏好+委托基础，不做训练/微调）；③ 交互三层全包：对其他智能体团队（接活/派活/收结果，a2a 或团队级端点）+ 对主用户（澄清/拍板/汇报/升级）+ 其他协调事项；④ 交付形态 = 官方 starter 种子（docs/fleet-templates 官方种子，用户自带、一键实化）；⑤ 边界 = 不新建 IM/对话后端（复用既有通知与对话）、不碰计费、不替人拍板、不改 tide 调度台账与七岗契约；按 tide-flow 七步走到底。
decision3_blueprint: 用户 2026-12-19 确认写入 paas-tide/product-blueprints/facet-steward-team.yaml（7 story / 22 AC，version 1）；机检 node scripts/check-product-blueprint.mjs --strict → OK（7 story, version 1, exit 0）。7 条 story：us-steward-official-starter / us-steward-team-discovery / us-steward-team-info / us-steward-work-plan / us-steward-advice-system-tasks / us-steward-three-layer-interface / us-steward-digital-twin-brain，全部 links.changes: [facet-steward-team]。
decision4_scope: 用户 2026-12-19 拍板「全量进（推荐）」：change facet-steward-team 全量 8 卡（6 implement：1.1 种子+starter 序列 / 1.2 三层交互契约 / 1.3 发现+团队信息 / 1.4 工作计划 / 1.5 建议+系统任务 / 1.6 分身大脑；+ 2.1 review + 3.1 verify），覆盖蓝图 7 story / 22 AC；openspec validate --strict 通过；tide-task-plan 校验 8 卡 0 错 0 警告。
decision6_merge:

# 第 1 步澄清（三句）
领域：facet-steward-team —— facet 下新建的独立能力域蓝图（product-blueprints/facet-steward-team.yaml；openspec 根 = /Users/chengsishi/finddata/paas-tide）。
问题：facet 缺一支用户自带的第一个智能体团队——「主理人团队」（用户的管家团 / 秘书团 / 智囊团）：帮用户发现并安装系统已有的智能体团队、了解各团队信息、统筹安排工作计划、给建议、告知系统任务，并作为个人数字分身的大脑（本期目标：全景记忆 + 偏好 + 委托基础，不做训练/微调）；交互三层全包：对其他智能体团队（接活 / 派活 / 收结果，a2a 或团队级端点）、对主用户（澄清 / 拍板 / 汇报 / 升级）、其他协调事项。
不做：不新建 IM/对话后端（复用既有通知与对话）、不碰计费、不替人拍板、不改 tide 调度台账与七岗契约；不做模型训练/微调。

# 入口自检记录（2026-12-19）
# - tide status: OK（入口可用；最近 10 波次，acp-sandbox / ai-native-language-kernel / tide-subscribe-archive-notes-tests 等 LIVE）
# - tide role list: 7 岗可用；tide role open proposer 报「岗位 pack 不在本机：/Users/chengsishi/finddata/paas-tide/facet/fleet-packs/tide/tide-coding-roles」→ 第 1 步澄清由主线直接完成
# - openspec context --json: root=/Users/chengsishi/finddata/paas-tide
# - tide blueprint list: 已有蓝图含 acp-sandbox / agent-rbac / ai-chat-facility / ai-native-language 等，无 facet-steward-team
# - 在途 change 查重：92 个在途 change 无 facet-steward-team / 主理人团队 相关；邻近已有：team-steward（壹座常驻主理人）、personal-staff-fleet（个人幕僚团）、team-builder-fleet（Builder 建队队）

# 第 2 步 explore 调研结论（2026-12-19）
# 已有什么：
#   - official-starter-teams：官方 starter 序列（成品 5 支 + Builder 建队队；web/src/lib/packGuides.ts STARTER_TEAMS + HelpDialog）；scripts/test-official-starter-teams.mjs 守恒测试；说明卡与种子同源
#   - agent-fleet-templates / docs/fleet-templates：9 枚官方种子（含 personal-staff-fleet 内部种、team-builder-fleet、product-intro-fleet）；scripts/test-fleet-templates.mjs 守恒（parseFleetTemplate / agents↔pack-preset 1:1 / orchestration 叙事 / cadence{{fleetContext}}）
#   - team-steward：壹座默认常驻主理人（单人格，只提案不写，两轴提案）；docs/team-steward.seed.json；server/steward-profile.js / steward-mcp.js（steward_profile_read / steward_remember / steward_market_search）/ team-steward-sweep.js
#   - first-run-steward、team-building-first-run（首启观察卡 + 三岔）、builder-team-templates（Builder 四岗）
#   - agent-team-serving / team-serving.js（团队级 a2a 端点）、agent-team-directory（团队卡目录）、agent-fleet-orchestration / server/fleet-orchestration.js（dispatch/handoff/report/fanout/trigger/event 编导边）
#   - agent-personal-mandate / lib/personal-mandate.js（委托状：域 × 决策模式 × 动作范围 × 知情范围）、agent-personal-deputy、fleet-memory / fleet-turn-memory
# 缺什么：
#   - 无「主理人团队」团队模板种子；无 starter「自带」类目（现只有 preferred/secondary/advanced/builder 四 role）
#   - 无团队级「发现→推荐→经确认安装」契约；无统筹工作计划 / 秘书团建议 / 团队信息读面的团队级承接
#   - team-steward 是单人格常驻主理人（只提案不写、不自带、无团队编制）；personal-staff-fleet 是内部种子非公开
#   - 无「个人数字分身大脑（全景记忆 + 偏好 + 委托基础）」的团队级承接
# 需新增能力 → 7 条 story（见蓝图）：
#   S1 官方 starter 种子 + starter 序列；S2 发现并安装已有团队；S3 了解各团队信息；S4 统筹工作计划；
#   S5 秘书团/智囊团建议 + 系统任务；S6 三层交互统一入口；S7 数字分身大脑（全景记忆+偏好+委托）
# 关键既有事实（供 step4 设计落点）：
#   - STARTER_TEAMS 定义在 web/src/lib/packGuides.ts（role: preferred|secondary|advanced|builder），消费方 HelpDialog.tsx / FirstResultGuidance.tsx / PackMarketView.tsx；scripts/test-official-starter-teams.mjs 钉 STARTER_TEAMS.length === 7
#   - 种子守恒：scripts/test-fleet-templates.mjs 的 SEED_ORCHESTRATION_NARRATIVE 必须为新种子登记叙事边底数；agents[] ↔ pack-preset/auditor 1:1；cadence 模板必须含 {{fleetContext}}
#   - 团队级 a2a：server/team-serving.js + server/team-serving-policy.js + team-serving-quota.js；编排：server/fleet-orchestration.js；委托状：lib/personal-mandate.js；业务档案：server/steward-profile.js
# 蓝图落盘：product-blueprints/facet-steward-team.yaml（v1, 7 story / 22 AC）已过 --strict 机检（exit 0）

# 第 4 步提案记录（2026-12-19）
# - 落盘：proposal.md（front-matter stories 7 条）/ design.md（D1–D4）/ specs/facet-steward-team/spec.md（ADDED 7 Requirement / 22 Scenario）/ tasks.md / tasks.yaml
# - 机检：openspec validate facet-steward-team --strict → valid；tide-task-plan → ok（8 卡 0 错 0 警告）
# 第 5 步派发记录（2026-12-19）
# - 隔离 worktree：/Users/chengsishi/finddata/paas-tide-drive-facet-steward-team-wt（branch drive/facet-steward-team；提案提交 119aec31a；base=main dc90690c9）
# - dry-run：exit 0（9 卡：6 implement + 1 review + 1 verify + merge 占位）；22 SCENARIO_NOT_DECLARED + 7 NARRATIVE_DRIFT（acceptance.yaml 未声明，warn 不阻塞；按前例留到实现全绿后 step6 补）
# - 默认 tide-backlog 通道被并发会话占用 → 独立 lane：--fleet lane-steward-team
# - 真派命令：tide dispatch --changes facet-steward-team --repo <wt> --cwd <wt> --fleet lane-steward-team --pack /Users/chengsishi/finddata/fleet-packs/tide/tide-coding-roles --allow-in-flight（带 launcher env：FACET_LLM_KEY_PATH / PLATFORM_DATA_DIR / LLM_PROVIDERS_STORE / LLM_DEFAULT_STORE / FACET_BIN / ACP_STARTUP_TIMEOUT_MS=90000 / TIDE_SESSION_MAX_LIVE=24 / TIDE_SESSION_MAX_PER_HOUR=400 / TIDE_SESSION_MAX_CHILDREN=12 / TIDE_NO_RESUME=1 / TIDE_TURN_DEADLINE_MS_DOUBAO=2100000 / FACET_EVIDENCE_DIR / FACET_BROWSER_BASE_URL / FACET_BROWSER_OWNER）
# - 波次：wave=backlog-1797632218571-3ympsf（lane-steward-team）；日志 /tmp/facet-steward-team-dispatch.log
# - 派发后状态（≈40s）：1.1 running（harness=claude(declared)）；1.2–1.6 offered；2.1 / 3.1 / merge queued
# - 下一步：等波次收敛 → step6 tide admit --change facet-steward-team（implement done + gate pass + review pass + verify pass）→ 人拍板 decision6_merge → 派 steward 合并 → step7 归档对账