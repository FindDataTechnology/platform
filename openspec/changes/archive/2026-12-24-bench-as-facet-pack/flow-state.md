# flow state for bench-as-facet-pack
step1_clarify: done
step2_explore: done
step3_blueprint: done
step4_propose: done
step5_dispatch: done（真派成功 wave=backlog-1797630844945-q9yq5l（覆盖旧空波 backlog-1797630362043-x909kk）· fleet=drive-first-bench-as-facet-pack-manual3 · 用 repo `node scripts/tide.mjs dispatch` + launcher 环境（TIDE_SESSION_MAX_LIVE=24）· 5 卡入账；1.1 已起 implement#1 worker（harness=claude declared），1.2/2.1/3.1/--merge 排队）
step6_accept: done（2026-12-24 特殊处置 fix 车道：review 2.1 pass / verify 3.1 pass；merge 卡被 pre-existing dirt 挡后由 fix 车道在隔离 worktree 直接落地 origin/main）
step7_archive: done（openspec archive → 2026-12-24-bench-as-facet-pack；specs/bench-facet-pack 已入主规格）

# 人拍板记录（写具体结论，不写「已确认」）
decision1_boundary: 用户 2026-12-19 拍板：① 蓝图归属=新建 product-blueprints/team-builder.yaml（私有 key team-builder；uses.domains=[yizuo-platform, facet, bench]，uses.capabilities=[yizuo-cluster, yongyi-memory, zhiyu-communication]）；② 本轮范围=落蓝图 + 先立 1 个 change（知验台 pack 化 bench-as-facet-pack），其余 5 条排后续；③ RBAC 只引用 agent-rbac 的统一裁决模型，未落地前未知权限项 fail-closed 拒；④ 自迭代放权=只出带证据的建议单、人批后生效，未批零变化。
decision3_blueprint: 用户 2026-12-19 确认把 team-builder.yaml 草案 9 条故事原样写入 product-blueprints/（us-tb-build-domain-bench-ontology-verify / us-tb-bench-facet-pack / us-tb-member-memory-choice / us-tb-member-notify-choice / us-tb-member-knowledge-role / us-tb-rbac-by-preference / us-tb-self-iteration-usage / us-tb-build-snapshot-prefetch / us-tb-interaction-trace-store；version 1；check-product-blueprint --strict exit 0 = 9 story(ies), version 1）。
decision4_scope: 用户 2026-12-19 拍板：本轮只立 change bench-as-facet-pack（挂 us-tb-bench-facet-pack），范围= packs/bench 官方 pack 声明（manifest bench 块 + facetPlugin + bench-admin 技能）+ facet-plugin 本地 bench 能力面（GET /bench/status、GET /bench/assets，stateDir 台帐断网可读，customer 无绑定报 awaiting-store-binding 不回落）+ 两份测试（负例自证）；不做 paas 后端 / bench-ops MCP / facet/web 只读视图 / 远程下载器 / 第二套台帐。拍板后写文件、openspec strict、tide dispatch 派 4 张卡（1.1 / 1.2 / 2.1 review / 3.1 verify）。
decision6_merge:

# 第 1 步澄清（三句）
领域：team-builder（候选私有 blueprint domain）——「智能体团队的构建与管理」建队能力域；本次需求把 8 点（① 升级 Builder 建队队；② 知验台本体+验证方案进构建能力域；③ 知验台成 facet 基本 pack；④ 逐岗选记忆/通知/知库；⑤ 定期自迭代；⑥ 基于内部组件预存信息；⑦ 关键对话/交互结构化留存供微调；⑧ 建队按用户偏好授 agent RBAC）落进产品蓝图。问题：Builder 建队队只产「编制 + 工具面 + 草稿」，成员模板只认 model/effort/harness + memory.guidance，不能带知验台本体与验证方案，不能逐岗选记忆/通知/知库/RBAC，没有按使用数据定期迭代的回路与交互留存底帐；知验台只有平台内建面（lib/pack-bench.js 契约 + facet-bench-resources 只读视图），packs/ 14 个 pack 里没有 bench。不做：不实现运行时编排（yizuo-platform/yizuo-cluster）/不实现统一授权裁决引擎本体（agent-rbac）/不实现评测引擎（bench）/不做微调流水线/不新建第二套记忆·通知·知库后端/不做跨组织联邦授权。
# 第 2 步 explore 调研结论
# 现状（2026-12-19 核过）：
# - 建队：docs/fleet-templates/team-builder-fleet.seed.json（Builder 建队队五岗：分诊台/团队架构师/蓝图构造师/智能体作者/分身工坊）；openspec/specs/builder-team-templates（四员只产草稿）；agent-fleet-architect（fleet_draft/fleet_apply）；fleet-blueprint-studio（团队蓝图 v2 五型断言）；team-building-first-run。
# - 逐岗字段：server/fleet-template.js MEMBER_RUNTIME_FIELDS=model/fallbackModel/effort/contextBudget/carrier/inputPolicy/concurrency/workbench/harness + memory.guidance(≤600)；无逐岗 memory 机制 / notification / knowledge 权限 / rbac 声明。
# - 知验台：openspec/specs/pack-bench-ability（bench 块契约，lib/pack-bench.js validateBench，BENCH_REPORT_STATES 闭集）；facet-bench-graph / facet-bench-resources（facet 只读视图，VITE_BENCH_BASE_URL 缺省说「未接入」）；packs/ 14 个 pack 无 bench；facet plugin list 为空；4 个真插件 packs/{mcp-local,proxy-local,exec-k8s,audit-ledger}/facet-plugin/ 为模板。
# - RBAC：product-blueprints/agent-rbac.yaml 7 条 ready 故事 0 change。
# - 自迭代：openspec/specs/agent-self-iteration / skill-self-evolution / persona-self-evolution / fleet-owner-iteration；docs/team-steward.seed.json（只提案不落地）。
# - 交互留存：无既有 spec/change（真缺口）。
# - proposer role chat（tide role open proposer + chat，pack 本地路径 ~/finddata/fleet-packs/tide/tide-coding-roles）建议：新域 team-builder 私有 key；切 6 个 change（bench-pack → 建队接 bench → 逐岗声明 → 运行时消费 → 自迭代 → 交互留存）；先立 bench-pack。
# 入口自检：tide status OK；openspec context --json root=~/finddata/paas-tide；蓝图 strict OK；工作台主树有其它会话未提交改动（勿动）。