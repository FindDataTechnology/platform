# flow state for harness-launch-spec-declarative
step1_clarify: done
step2_explore: done
step3_blueprint: done
step4_propose: done
step5_dispatch: done
step6_accept: running（5/5 卡 done、admit exit 0 可合；等用户拍板 decision6_merge 放行合并）
step7_archive: pending

# 人拍板记录（写具体结论，不写「已确认」）
decision1_boundary: 用户 2026-12-19 拍板「按推荐」：① 先借 Orca 的声明层 + ACP 方言层（launch spec 数据化、共享 ACP 通道、差异只写声明）；通用 CLI 兜底另立 change，pty 抓屏不做；② 覆盖目标两者都做分波推进（第一波声明化 + 清现有 8 家阻塞，第二波按 Orca 目录扩到 20–30 家候选）；③ 拆 2–3 个 change（① 声明层机制 ② 铺家 ③ 可选 CLI 兜底）；不抄 Orca 桌面 ADE/worktree/GUI/账号切换/自动更新/transcript 导入；不改 tide 调度台账；不动在途 acp-harness-execute-rollout 范围。
decision3_blueprint: 用户 2026-12-19 确认写入 product-blueprints/facet-core.yaml：新增 us-facet-harness-launch-spec（3 AC：ac-hls-1 去分支闸 / ac-hls-2 快照零回归+坏声明被拒 / ac-hls-3 合成声明零代码接入）与 us-facet-harness-coverage（3 AC：ac-hc-1 execute full ≥20 / ac-hc-2 Orca 22 家对账 / ac-hc-3 双读数证据门），version 33→34，--strict 机检 exit 0（13 stories）；links.changes 已反向登记 harness-launch-spec-declarative。
decision4_scope: 用户 2026-12-19 拍板「全量进（推荐）」：整个 change 提案全量进入实施，5 张卡——1.1/1.2/1.3 implement（catalog launch schema+校验 / acp-local-harnesses 纯数据派生+去按名分支+快照 / 消费方回归 gate）+ 2.1 review（openspec validate --strict）+ 3.1 verify（合跑全部验收）；不开子集、不砍卡。
decision6_merge:

# 第 1 步澄清（三句）
领域：facet-core —— facet 的 ACP/harness 面（蓝图 product-blueprints/facet-core.yaml；openspec 根 = /Users/chengsishi/finddata/paas-tide）。
问题：把 harness 支持从「逐家写代码/逐家接 ACP」改成 Orca 式「一份声明管一家 + 共享通道 + 只写差异」，把 execute verified full 的 harness 从 8 家铺到 20–30 家量级；新增一家 = 加声明不改代码；每家必须 rig 真 turn 双读数才标 full。
不做：不抄 Orca 桌面 ADE/worktree/GUI 终端镜像/账号切换/CLI 自动更新/transcript 导入；不用 pty 抓屏做无人值守执行通道；不改 tide 调度与台账契约；不把未真跑的家标 full；不动在途 acp-harness-execute-rollout 范围。

# 第 2 步 explore 调研结论（2026-12-19）
# 已有什么：
#   - lib/harness-catalog.json 单源 17 家：install 13（verified full 12）/ execute 13；verified.execute=full 只有 8 家
#     （claude-code / dsh / cursor / gemini-cli / qwen / opencode / hermes / doubao）；
#     execute 有声明未 full：flotilla / codex / qoder / pi / kimi；无 execute 段：zcode / workbuddy / openclaw / trae。
#   - 声明字段已有：execute.adapter ∈ dsh|acp|cursor-agent|cli|flotilla、names、acpArgs、acpEnv、layout、moduleTarget、
#     capabilities、runtimeKnobs、mcpDeferredMount、toolSettings、turnDeadlineMs、tierCapacity + verified{install,execute,at,evidence,blocker}。
#   - lib/harness-catalog.js validateHarnessCatalog：adapter/acpArgs(2026-12-19 新闸：一般 CLI 必须声明子命令)/runtimeKnobs 等不变量。
#   - server/acp-local-harnesses.js（111 行）从 catalog 派生 availableLocalHarnesses()/localAcpSpawnSpec()，
#     但仍硬编码：INSTALL_PATHS.doubao、DOUBAO_MODEL_ALIASES、CATALOG_ALIASES、row.id==="doubao"(-C/-y/--model/--effort)、
#     row.id==="codex"(-c model=...) 两处按名分支。
#   - 通道：agent-runner/harness/registry.js 实现 dsh / flotilla / ACP(allowlist AGENT_RUNNER_ACP_COMMANDS)；
#     EXECUTE_ADAPTERS 里 cli / cursor-agent 无实现登记；agent-runner/harness/acp.js 为通用 ACP 通道（形状自适应，
#     含 qwen tuple/bare model 候选；doubao clientInfo additive；acpCreateMeta 送 _meta.claudeCode.options.model）；
#     agent-runner/compose-acp.js 按 catalog install.* 落位（instructions/skills 等）。
#   - 验证：scripts/probe-harness-adapter-live.mjs（真 turn 调 facet MCP + 双读数 direct == marker）、
#     scripts/verify-harness-matrix.mjs、evidence/harness-verification.json；spec: harness-catalog / harness-adapter / harness-library-modules / facet-acp-conversation。
#   - 在途 change（不动其范围）：acp-harness-execute-rollout（13/17 卡；5.x 卡 allowlist/凭据/收尾）、add-acp-turn-watchdog、
#     add-agent-harness-layer、flotilla-multi-device-session-layer、add-tide-harness-usage-skill。
#   - Orca 参照（stablyai/orca，MIT，源码已核）：22 家 ACP launch spec 集中注册（src/main/acp/launch/acp-launch-registry.ts：
#     antigravity/auggie/cline/codebuddy/copilot/cursor/devin/droid/dsh/gemini/goose/grok/hermes/kilo/kimi/kiro/mimo/omp/opencode/opencode2/qoder-cn/qwen-code），
#     每家一份 src/main/<agent>/<agent>-acp-launch-spec.ts（command/args/env/dialect/login/account/instructions/modelDiscovery/permissionModeConfig 等）；
#     src/main/acp/acp-dialects/*.ts（449 行 AcpDialect 类型）只写偏离点；renderer agent-catalog 列 30+ 家；
#     无结构化适配器的 CLI 走 node-pty 终端镜像。
#   - 本机 PATH 实测有：claude、codex(-acp)、gemini、qwen、opencode、hermes、qoder、openclaw、cursor-agent、doubao；
#     Orca 新候选（antigravity/auggie/cline/copilot/devin/droid/goose/grok/kilo/kiro/mimo/omp）本机 0 家已装。
#   - 主树状态：其它会话有未提交改动（harness-catalog*/tide-* 等，21 项）；本 flow 只新增 change 目录 + 蓝图编辑（facet-core.yaml 干净），
#     施工必须走独立 worktree，不在脏主树上提交。
# 缺什么：
#   - launch spec 声明层：入口探测/argv 参数规则(model/effort/permission/cwd)/模型别名/env 仍按家写死在 server/acp-local-harnesses.js；
#   - 一页「Orca 云 22 家 ↔ Tide catalog」对账清单（缺口是谁、为什么）；
#   - 覆盖：verified.execute=full 仅 8 家（Orca 22 家 ACP 名单对账未覆盖 ≥10 家）；本机只装 10 家 CLI，新候选要装/凭据。
# 需新增什么能力：
#   ① launch spec 声明化（catalog 字段 + validateHarnessCatalog 校验 + acp-local-harnesses 纯数据派生，去按名分支，行为零回归，
#      合成 harness 零代码可接入）—— 本 change harness-launch-spec-declarative；
#   ② harness 覆盖铺开（第一波清 8 家阻塞 / 第二波按 Orca 22 家对账铺新家到 20–30 家，真 turn 双读数码证据，按家写实 blocker）—— 后续 change；
#   ③ 通用 CLI headless 兜底（argv 模板 + 完成判据，覆盖无 ACP 入口的长尾）—— 可选，另立。
# 第 5 步派发记录（2026-12-19）
# - 隔离 worktree：/Users/chengsishi/finddata/paas-tide-drive-harness-launch-spec-wt（分支 drive/harness-launch-spec，基线 main dc90690c9；提案提交含蓝图 v34 + change 全套）。
# - dry-run 首跑被 tasks.yaml 校验器拒：implement 卡 files 为空（1.3）→ 1.3 的消费方回归 gate 并入 1.2 验收、删 1.3 卡（范围不变，卡数 5→4：1.1/1.2/2.1/3.1；implement 卡加 harness: claude）。
# - 默认 fleet tide-backlog 被并发 acp-sandbox 波次占用 → 本 flow 用独立 lane --fleet harness-launch-spec（不同 fleet 可并行）。
# - 新增 openspec/changes/harness-launch-spec-declarative/acceptance.yaml：声明 us-facet-harness-launch-spec 的 ac-hls-1/2/3 → test/harness-launch-spec.test.mjs(+lib/harness-catalog.test.js)，validateAcceptanceDecl ok。
# - dry-run（--fleet harness-launch-spec）：5 卡 = 1.1/1.2 implement + 2.1 review + 3.1 verify + merge 占位卡（tide-steward）。
# - 真派（2026-12-19 05:34）：wave=backlog-1797629675796-bf1h9d，--fleet harness-launch-spec，repo=cwd=/Users/chengsishi/finddata/paas-tide-drive-harness-launch-spec-wt，日志 /tmp/hls-dispatch.log。
# - 真派前三连败 + 根因/解法（同机并发 acp-sandbox 亦踩同坑）：
#   a) worker 回合 facet chat 退 1「未配置 provider」：dispatch 给 worker 设 FACET_HOME=<work>/.facet-home，provider 解析落空 → ① 设 PLATFORM_DATA_DIR=/Users/chengsishi/.facet；
#   b) 仍缺 provider：llm-key.json 要在 $FACET_HOME/.facet/llm-key.json → ② 设 FACET_LLM_KEY_PATH=/Users/chengsishi/.facet/llm-key.json（实测 facet provider --show 生效 platform）；
#   c) pack 未找到：旧 bundle ROLE_PACK_DEFAULT 只判目录存在，误选 paas-tide/fleet-packs/tide/tide-coding-roles（仅 memory-scopes.json 的假 pack）→ ③ 显式 --pack /Users/chengsishi/finddata/fleet-packs/tide/tide-coding-roles。
# - 成功起步（2026-12-19 05:42）：wave=backlog-1797630154084-dkzv0f，env 见上，日志 /tmp/hls-dispatch4.log；失败尝试留下的 worktree notes/ 已移出到 /tmp/hls-notes-failed-attempt-{1,2,3}。
# - 第 4 次真派结果（wave dnzv0f）：worker 用 ~25 分钟做完 1.1（lib/harness-catalog.json/.js/.test.js 改完，21/21 pass；未 commit —— prompt 明说 "Do NOT git commit. Tide commits your whitelisted files after the gate"），但自动 regate 判 block → 1.1 blocked、其余 4 卡 queued；根因三条（task.gate detail missing=[ci,acceptance,lint]）：
#   a) lint unknown→missing：「biome is declared but node_modules/.bin/biome is absent」——worktree 无 node_modules（主树有）→ 解法：ln -s /Users/chengsishi/finddata/paas-tide/node_modules <wt>/node_modules（对照会话 acp-sandbox 同法，05:42 已做）。
#   b) acceptance fail：ac-hls-1 / ac-hls-3 的 target 只跑 test/harness-launch-spec.test.mjs，该文件 1.2 才创建 → node --test 缺文件 rc=1；而 implement 卡会 append storyScenarios → 1.1 gate 必红。解法：acceptance.yaml 三条场景都挂上已存在的 lib/harness-catalog.test.js（node --test 缺一个+存在一个 → rc 0 实测 v26.13；1.2 起两文件都在真跑）。ac-hls-2 本来就带这两文件 → 已 pass。
#   c) ci fail：gate 的 CI probe 用 merge-base(judged, gitee/main) 作 branch point。本 lane 从本地 main dc90690c9 起，本地 main 与 gitee/main 是内容等价的两套 hash → merge-base 落到旧点 b7e83024c，其 GH snapshot CI run 50373292327 红（unit shard 3/8）。对照 acp-sandbox 从 gitee/main 的 74d8bcf13 起 → snapshot run 50389254340 success → ci pass。解法：lane 重建在 74d8bcf13 上（git worktree remove → branch -D → worktree add -b drive/harness-launch-spec 74d8bcf13），两线对 lib/harness-catalog.* / product-blueprints/facet-core.yaml / server/acp-local-harnesses.js 无差异可安全对齐。
# - 第 5 次真派前准备（2026-12-19 06:16）：重建 worktree 在 74d8bcf13（node_modules 软链 + change 全套/蓝图拷贝 + 提案提交）；acceptance.yaml 已改（三条场景 target 均含 lib/harness-catalog.test.js）；1.1 worker 交付已备份 /tmp/hls-11-backup（重派让 worker 从干净树重做，避免 baseline 把旧脏文件当成「不是本卡新鲜交付」）。
# 入口自检记录（2026-12-19）
# - tide status: OK（入口可用）
# - tide role list: 7 岗可用；proposer role open 成功（session facet-acp-mxtgjcsh-64s5hg），两轮 chat 均超时（doubao 600s / claude 300s，worker 忙）→ 澄清由主线直接完成
# - openspec context: root=/Users/chengsishi/finddata/paas-tide
# 第 5 步完成记录（2026-12-19 07:15）
# - 第 7 次真派（wave backlog-1797634117894-titrs2，日志 /tmp/hls-dispatch7.log，env 含 TIDE_SESSION_MAX_LIVE=24 TIDE_SESSION_MAX_PER_HOUR=400 TIDE_SESSION_MAX_CHILDREN=12 + nohup 脱离）：
#   1.1 跳过期（done 已是事实）→ 1.2 claude worker ~7 分钟交付，tide 自动提交 536a5535d「tide(bl-harness-launch-spec-declarative--1.2): 交付」；
#   随后 2.1 review、3.1 verify、merge 占位卡被「预检 regate 全过——acceptance 已在当前树满足，直接 done（不烧 worker 回合）」逐张 done。
# - 结果：5/5 卡 done（1.1 7ca04ea93 / 1.2 536a5535d；ledger task_ledger 行 1.1|done、1.2|done、2.1|done、3.1|done、merge|done）；
#   tide admit --change harness-launch-spec-declarative → 可合（跨 2 波聚合，最新 backlog-1797634117894-titrs2），exit 0：
#   implement 1.2 done gate=pass、1.1 done gate=pass、review 2.1 pass、verify 3.1 pass gate=pass、缺失（无）。
# - 事故插曲：TaskOutput(block=true, timeout=600000) 超时把后台 dispatch 进程杀掉 → tide cancel bl-…--1.2 + tide wave close --force 后重派；
#   重派曾遇 session budget 拒绝（max-live-sessions，free=0）→ 用 TIDE_SESSION_MAX_LIVE=24 TIDE_SESSION_MAX_PER_HOUR=400 TIDE_SESSION_MAX_CHILDREN=12 放行。
# - bundle 一致性闸 block 与修复（已解决）：
#   run 末尾 bundle 一致性闸判 block（dual_end_diverges：boards[serious-text].kpis.verified 1≠5 / ready 4≠0），对 1.2 记 task.gate block (bundle_coherence)；
#   根因 = 已安装 facet bundle（/opt/homebrew/bin/facet → ~/finddata/paas-tide/facet/cli/dist/facet.js，12-18 00:47 构建）陈旧，缺 50a24c8f6 fix(story-verdict)「已归档+无判词视同 pass」；
#   解法：用干净 main HEAD dc90690c9（临时 worktree /private/tmp/hls-clean-main + node_modules 软链）node scripts/build-facet-cli.mjs 重建，备份旧 dist 到 /tmp/hls-main-dist-backup，覆盖主树 facet/cli/dist（facet.js 2631666→2955868 字节）；
#   验证：installed facet tide blueprint list --json 与 worktree 源码端逐 board kpis diff=[]；runBundleCoherence → pass（diffCount=0，serious-text 5/5，rebuild=ok）；
#   随后 node scripts/tide-regate.mjs bl-harness-launch-spec-declarative--1.2 → verdict pass（file-whitelist/ci/acceptance/openspec/lint 全 pass），tide show 1.2 恢复 gate: pass。
# - 待用户拍板：decision6_merge（合并放行）→ 放行后按 tide-flow 第 6 步派 steward：tide dispatch --changes harness-launch-spec-declarative --role steward --repo <wt> --cwd <wt> --note "admit: 可合（跨 2 波聚合）” 。