# flow state for conversation-multi-agent-ux
step1_clarify: done
step2_explore: done
step3_blueprint: done
step4_propose: done
step5_dispatch: pending
step6_accept: pending
step7_archive: pending

# 人拍板记录（写具体结论，不写「已确认」）
decision1_boundary: 用户 2026-12-19 拍板（interaction_ask 四问）：① 蓝图域 = ai-chat-facility（新增 user story）；② @ 角色候选 = 对话角色 preset + 智能体团队成员（fleet 岗位）；③ @ 多角色回答形态 = 并行 fan-out（每条独立署名回答卡，各自带角色/模型/harness 与 token）；④ 边界 =「按四项做，其余不做」：做 多 agent/多 harness 对话展示、@ 单/多角色直接回答、对话框与对话细节、token 消耗与分布详情（facet 与壹座共用一套交互）；不做 第三套 chat-kit、改 dsh 会话固定 preset 契约、重做对话后端/BYOK、计费/工单。
decision3_blueprint: 用户 2026-12-19 拍板：按 5 条 story 草稿定稿写入 product-blueprints/ai-chat-facility.yaml（v2→v3）；S1 us-chat-multi-agent-harness-turns / S2 us-chat-role-mentions / S3 us-chat-composer-turn-details / S4 us-chat-token-usage-breakdown / S5 us-chat-shared-surface-facet-yizuo，全部 status: ready，links.changes: [conversation-multi-agent-ux]；roles 增 r-team-lead，outcomes 增 oc-chat-multi-agent-visible / oc-chat-usage-accountable，non_goals 补 4 条（不做计费/账单、不改 dsh 固定 preset 契约、tide 七岗位不进 @ 候选、不新增第三套 chat-kit）。机检：node scripts/check-product-blueprint.mjs --strict product-blueprints/ai-chat-facility.yaml → OK（9 story, version 3）。
decision4_scope: 用户 2026-12-19 拍板（interaction_ask）：「按全范围派发」——5 条 story（S1 多 agent/harness 回合署名展示、S2 @ 单/多角色直答 fan-out、S3 对话框与回合细节、S4 token 消耗与分布详情页、S5 单一真源 web/src/components/chat-kit + facet 对话入口）全部进 change conversation-multi-agent-ux；tasks.yaml = 10 张 implement 卡（1.1 契约/纯函数、1.2 mention 候选+解析、1.3 dsh-events usageDetail+speaker、1.4 meta 列持久化、1.5 ws mentions+fan-out 调度、1.6 chat-store 多角色回合、2.1 RoleMentionPicker+Composer @、2.2 署名+多角色卡+UsageDetails、2.3 单一真源闸+facet 消费修复、2.4 facet #/chat 入口）+ 3.1 review + 3.2 verify；openspec validate --strict 通过；tide-task-plan 校验 0 错 0 警告。不进本 change：计费/账单、改 dsh 固定 preset 契约、第三套 chat-kit、tide 七岗位进 @ 候选。
decision6_merge:

# 第 1 步澄清（三句）
领域：ai-chat-facility（既有 AI 聊天设施蓝图，product-blueprints/ai-chat-facility.yaml；新增 user story 挂后续 change；邻近：facet-core 的 us-facet-acp-conversation / us-facet-multi-agent-experience、yizuo）。
问题：壹座 /chat 是单 active agent/preset 的文本对话，AssistantTurn 只有逐轮 in/out token 脚注、ControlStrip 有上下文水位；没有 @ 角色（无法直接 @ 一个/多个角色让他们回答）、没有多 agent/多 harness 的对话展示（谁在答、用的什么模型/harness）、没有 token 消耗与分布的对话详情页；facet 只有 pack 详情/团队页的 ConversationWindow（facet chat CLI 支持 dsh/ACP harness，但 web 无完整对话入口），且 conversation-model.ts:472 把 usage 事件丢弃；两份 chat-kit 并存（packages/chat-kit/src 20 文件 + web/src/components/chat-kit 30 文件，facet 同时从两边 import）。要做：一套 facets 共享的对话交互——多 agent/多 harness 对话展示（参考 Marvis 团队/日志形态、Orca 并行多 harness 形态）、composer 内 @ 单/多角色直接回答（并行 fan-out）、对话框与对话细节优化、参考 opencode 对话详情页的 token 消耗与分布。
不做：不建第三套 chat-kit（以既有 chat-kit / 壹座 chat-kit 为唯一真源收敛）；不改 dsh「会话固定 preset、已有回合不重组」的契约；不重做对话后端与 BYOK 链路；不做计费、工单、IM 桥、语音视频；不把 tide 七岗位当 @ 角色（用户选 preset + 团队成员，不含 tide 岗位）。

# 入口自检（2026-12-19）
# - tide status: OK（入口可用；最近 10 波次 closed）
# - tide role list: 7 岗可用；proposer role chat 第 1 次 ACP initialize 超时，第 2 次成功（就边界给了 4 点建议，事实已逐条核验）
# - openspec context: root=/Users/chengsishi/finddata/paas-tide
# - 在途 change 查重：无对话交互/mention/token 详情相关在途 change（既有 conversation-* 均已 archive）
# - paas-tide 主树有其它会话未提交改动（harness-catalog、scripts 等），勿动；只写本 change 目录与蓝图文件