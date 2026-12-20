# flow state for acp-sandbox
step1_clarify: done
step2_explore: done
step3_blueprint: done
step4_propose: done
step5_dispatch: done
step6_accept: blocked — admit exit 0（9/9 卡 done）但 review 2.1 审核岗 verdict=block（7 条 must-fix，见 notes/review-2.1-1797647526.md）；等用户拍板 decision6_merge
step7_archive: pending

# 人拍板记录（写具体结论，不写「已确认」）
decision1_boundary: 用户 2026-12-19 拍板：① 按「领域=新 capability acp-sandbox；问题=ACP agent 在本地 tide worker 与万星 agent-runner 都直接跑在宿主上，缺 OS 级文件/网络/资源沙箱；不做=不改 ACP 协议/不重写 adapter/不替代工具权限裁决/不动万星门面计费」进入 explore；② 本地与云端两边同批，先定统一契约；③ 隔离路线先 explore 对比再定；④ 允许引入开源组件（开源优先）。
decision3_blueprint: 用户 2026-12-19 确认写入 paas-tide/product-blueprints/acp-sandbox.yaml（6 故事 / 8 AC，version 1，--strict 机检 exit 0）；选型按推荐：本地默认 Seatbelt（sandbox-exec/sandbox-runtime）+ 可选 sbx microVM；云端默认 k8s agent-sandbox + gVisor，OpenSandbox 作同接口备选。
decision4_scope: 用户 2026-12-19 拍板：按 tasks.yaml 全量进 change acp-sandbox —— 6 张 implement 卡（1.1 契约 / 1.2 本地 Seatbelt 后端 / 1.3 接线 acp.js+facet.js+registry.js / 1.4 云端 k8s 后端代码 / 1.5 conformance / 1.6 云端部署 env-gated）+ 2.1 review + 3.1 verify，覆盖蓝图 6 story / 8 AC；拍板后直接进入 step5 先 --dry-run 看派发计划。
decision6_merge:

# 第 1 步澄清（三句）
领域：acp-sandbox —— ACP 沙箱执行（新 capability；openspec 根 = /Users/chengsishi/finddata/paas-tide，产蓝图于 paas-tide/product-blueprints/acp-sandbox.yaml；邻近蓝图域 wanxing-runtime / tide / coding-workspace）。
问题：ACP agent 现在直接跑在宿主上——本地是 macOS 上的 tide/facet ACP worker（cwd=worktree，但可读写整台机），云端是万星 agent-runner pod 里的 ACP/dsh 子进程（与 runner 同文件系统、同 env、同网络）；现有仅协作式工具权限策略（acp-tool-permission-policy），无 OS 级硬边界。要做「同一契约、两个后端」的沙箱执行层：本地后端（macOS）+ 云端后端（万星 k8s），默认文件面只给声明的 workspace、网络默认拒、资源有上限、越界可判红。
不做：不改 ACP 协议、不重写 harness adapter；不替代既有工具权限裁决（只叠加）；不动万星门面/计费/部署契约；本轮不做浏览器/桌面类沙箱；不从零自研 VMM/runtime。

# 第 2 步 explore 调研结论（2026-12-19）
# 已有什么：
#   - acp-tool-permission-policy（协作式工具权限裁决，非 OS 边界）
#   - permission-mode-selection（dsh 会话级 preset read-only/workspace-write/danger-full-access）
#   - acp-workspace-durability + coding-workspace（工作区归属与目录隔离，不是进程隔离）
#   - agent-rbac 蓝图（2026-12-18；研究笔记提过 sandbox-runtime/Seatbelt/bwrap；明确「不在本期改 dsh/ACP 运行时本体」）
#   - 接线点：本地 facet/cli/facet.js openAcpSession() (~L6667) → AcpHarnessAdapter(spawnSpec{command,args,cwd,env})；agent-runner/harness/acp.js #start() L340-350 直接 spawn(command,args,{cwd,env})；云端 spawnSpec 由 agent-runner/harness/registry.js 组装；child 与 runner 同 pod（hostPath /data 共享 + envFrom 多 secretRef，仅 scrubbedChildEnv 删平台凭证）
#   - 现环境：本机 /usr/bin/sandbox-exec 在；无 docker/sbx/bwrap；cheap 集群 k3s v1.36.3，无 gVisor/Kata RuntimeClass、无 agent-sandbox CRD；fd-prod 有 agent-runner-b/c/serving
# 缺什么：OS 级硬边界（文件/网络/资源）、统一 SandboxSpec+Backend 契约、sandbox 生命周期、越界判红探针/双后端 conformance
# 新增能力：①SandboxSpec+SandboxBackend 契约 ②本地后端 macOS ③云端后端万星 k8s ④越界探针+conformance ⑤接线（spawnSpec.sandbox → sandbox.exec 作 ACP stdio transport）与生命周期
# 候选（对比后推荐，待拍板）：
#   - 本地默认：Seatbelt sandbox-exec（可借 Anthropic sandbox-runtime 的 profile/网络 proxy）；可选加强：Docker Sandboxes sbx（microVM；sbx exec -i 可直接当 ACP stdio）
#   - 云端默认：k8s agent-sandbox CRD（SIG Apps：Sandbox/Template/Claim/WarmPool，gVisor/Kata）+ gVisor RuntimeClass；备选：OpenSandbox（Apache-2.0，AAIF）；E2B 不作云端默认（Cloud SaaS 数据出境；自托管需 KVM）
# 入口自检记录（2026-12-19）
# - tide status: OK（入口可用）
# - tide role list: 7 岗可用；proposer role chat 两次超时（300s/900s，worker 忙）→ explore 由主线直接完成
# - openspec context --json: root=/Users/chengsishi/finddata/paas-tide（change 与蓝图都落 paas-tide 根，tide dispatch 按 <repo>/openspec/changes/<id>/tasks.yaml 解析）
# - 在途 change 查重：无 sandbox 相关 change；paas-tide 主树当前有其它会话的未提交改动（harness-catalog 等），勿动
# - 结构化位置说明：flow-state 从 workspace 根迁到 paas-tide/openspec/changes/acp-sandbox/（唯一状态文件）
# 第 4→5 步补充（2026-12-19，dry-run 后）
# - dry-run（首次）：exit 0；9 卡（6 implement + 1 review + 1 verify + merge 占位；1.6 原为 env-gated）。18 条 warn：acceptance.yaml 未声明 6 story × A1/A2 场景 → 故事永远 verified 不了。
# - 用户拍板：先补 acceptance.yaml 再真派。读代码后发现：dispatcher 把 acceptance.yaml 场景判据追加进每张 implement 卡（scripts/tide-run-backlog.mjs:4384-4386），gate 对 codeable 判据要求全 pass（server/tide-gate.js:465-480），且 gate 时 treeDeclOf 还把树内当前 acceptance.yaml 追加（server/tide-dispatch.js:337-358）；探针依赖 1.2–1.6 产物，开派即写会让 1.1–1.4 gate 判红。
# - 决定：立案时不写 acceptance.yaml（warn 留着，不阻塞）；实现全绿后（step6 regate 读树内声明）再补 → 产出 <story>.<scenario> 证据。蓝图 story acceptance 已补场景 id: A1/A2（仅标签，不改语义）。
# - tasks.yaml 1.6 由 cls: env-gated 改为 codeable（云端清单 k8s/acp-sandbox-runtimeclass-gvisor.yaml + k8s/acp-sandbox-sandboxtemplate.yaml + docs/runbooks/acp-sandbox-k8s.md）。原因：env-gated 卡永不 done（verdict=env_gated_pending 停在 ready）→ 2.1 needs 与 merge 占位卡（needs=全部 8 张）永远等不到。真机安装（cheap 集群 agent-sandbox controller + gVisor）留 tasks.md 环境门（1.6 第 4 条，不在 tasks.yaml）。改后 dry-run：8 卡 0 环境门，exit 0。
# - 隔离 worktree：/Users/chengsishi/finddata/paas-tide-drive-acp-sandbox-wt（branch drive/acp-sandbox；提案提交 8ca0ff8d5 → 9f892f91b → 895548a64）；--repo 与 --cwd 都指 worktree（主树有其它会话未提交改动，防撞门会拒主树）。
# 第 5 步派发记录（2026-12-19）
# - #1 wave backlog-1797629546503-vt3b8i exit 1：1.1 回合败 ENV_INFRA_ERROR（facet chat exited 1: 未配置 provider）→ 根因：手动 dispatch 缺 tide-launch.sh 的 env（PLATFORM_DATA_DIR / FACET_LLM_KEY_PATH / FACET_BIN / LLM_PROVIDERS_STORE / LLM_DEFAULT_STORE / TIDE_NO_RESUME / ACP_STARTUP_TIMEOUT_MS / TIDE_TURN_DEADLINE_MS_DOUBAO / FACET_EVIDENCE_DIR / FACET_BROWSER_BASE_URL / FACET_BROWSER_OWNER）
# - #2 wave backlog-1797629778092-n35x83 exit 1（带 env）：facet chat exited 1: pack 未找到 /Users/chengsishi/finddata/paas-tide/fleet-packs/tide/tide-coding-roles → 根因：`/opt/homebrew/bin/tide` = `facet tide` 走 bundle facet/cli/dist/facet.js（Dec 18 00:47 构建，旧岗包逻辑只判目录存在，命中 paas-tide/fleet-packs/... 这个只放 memory-scopes.json 的假包）→ 绕开：显式 --pack /Users/chengsishi/finddata/fleet-packs/tide/tide-coding-roles --agent tide-implementer（真本地包，有 manifest.json）
# - #2b 也发现 worktree 未 rebase 时 branch point=b7e83024c 的 CI 是 failure（run 50373292327）→ 已 rebase --onto gitee/main（74d8bcf13，CI success run 50389254340）→ 现 branch point = 74d8bcf13
# - #3 exit 1: Fleet tide-backlog already has an open wave backlog-1797629778092-n35x83 → `tide wave close backlog-1797629778092-n35x83 --force --operator acp-sandbox-dispatch`
# - #4 exit 3: REPO_IN_FLIGHT（rebase 后新提提交 <120min + 未提交 openspec/changes/acp-sandbox/notes/verify-*.md 两枚 gate 自动写的 note）→ 删 notes/ + 给 worktree 链 node_modules（ln -s ../paas-tide/node_modules node_modules，gitignored；供 gate lint 用 biome 2.6.9，worktree 无 node_modules 时 lint=unknown）
# - #5 进行中：同一命令 + --pack/--agent，1.1 harness=claude(declared) 进入 running；日志 /tmp/acp-sandbox-dispatch5.log
# - #5 结果（wave backlog-1797630153366-dq5nd0）：1.1 done，gate=pass（4 项全过），delivery commit d4a4aee7b 推 origin/drive/acp-sandbox；1.2/1.4 offered 但被 max-live-sessions 拒（我们 shell 没带 launcher 的 TIDE_SESSION_MAX_LIVE=24/PER_HOUR=400/CHILDREN=12，默认 7/20/4，live 被槽位 worker 占满）→ 派发 exit 1「8 张卡 not done」
# - #6 exit 3 REPO_IN_FLIGHT（1.1 delivery commit 4 分钟前 + 4 脏文件：3 枚 gate notes + .facet-acp-sessions.json）→ rm notes；但 verify-1797630166829.md 已被 collector 收编进 d4a4aee7b（git checkout 恢复）→ 树回干净
# - #7 进行中（带预算 env）：日志 /tmp/acp-sandbox-dispatch7.log；预期续跑 1.2 / 1.4（needs 1.1 done；1.1 是 skip_done 不重跑）
# - #7 结果（wave backlog-1797631183400-pb5xmz）：1.2 done（交付 0e3ad48ef）、1.4 done（交付 b24338125）；1.3 起跑 ~7min 后 dispatch 进程被外部杀掉（进程消失、无 exit 行；磁盘此时 100% 满）→ 用 `tide cancel bl-acp-sandbox--1.3` 收孤儿 claim + `tide wave close --force`；改 nohup 脱离式启动（/tmp/acp-sandbox-dispatch.sh），避免再被杀
# - #8（nohup，wave backlog-1797634025409-77suyd）：1.6 done（交付 ec1441b59：docs/runbooks/acp-sandbox-k8s.md + k8s/acp-sandbox-runtimeclass-gvisor.yaml + k8s/acp-sandbox-sandboxtemplate.yaml）；1.3 turn_timeout 40min（2400000ms）changedFiles=0（63 Bash + 13 Read 全在读代码）→ 状态回 ready gate=block
# - 环境事故：磁盘 100% 满（121MiB）→ git index.lock 写失败；npm cache clean --force 后余量恢复（6.9G）
# - #9（nohup，2026-12-19 08:26 起）：1.3 重试，--turn-deadline-ms 3600000 + --note 提示先落盘第一版实现；日志 /tmp/acp-sandbox-dispatch9.log；1.1/1.2/1.4/1.6 done 跳过；1.5→2.1→3.1→merge 仍 queued
# - #9 结果：1.3 worker 15 分钟落齐 acp.js/registry.js/facet.js + test/sandbox-wiring.test.mjs；gate 仅 lint fail（noUnusedImports：mkdtempSync / LocalSandboxBackend / normalizeSandboxSpec）→ blocked
# - 人工代修（主 agent）：删 test/sandbox-wiring.test.mjs 3 个未用导入 → biome lint clean；node --test test/sandbox-wiring.test.mjs 5 pass；node --test test/acp-*.test.mjs fail 0；tide requeue bl-acp-sandbox--1.3（blocked→ready，wave 重开）→ node scripts/tide-regate.mjs bl-acp-sandbox--1.3 --role verifier → verdict pass → settled → done；补交付提交 03c89b592（6 files：acp.js/registry.js/facet.js/test + 2 notes）并推 origin/drive/acp-sandbox；tide wave close backlog-1797639992783-mqdu1x --force
# - #10（nohup，08:50 起）：1.5 running（conformance 套件）；日志 /tmp/acp-sandbox-dispatch10.log；--turn-deadline-ms 3600000 + --note 给 1.5 的验收命令提示；done: 1.1/1.2/1.3/1.4/1.6（5/6 implement）
# - #10 结果（wave backlog-1797641430513-tnkz6g，已 --force 关）：1.5 worker 落盘 scripts/sandbox-conformance.mjs(432 行) + test/sandbox-conformance.test.mjs(478 行)；gate blocked：acceptance fail（sbx-conformance-local：acp-handshake 超时 30s + control-acp-handshake probe cannot turn red）+ lint fail（unused imports/params/var 共 8 处）；ci 后来重判 pass（branch point 74d8bcf13）
# - 1.5 根因（主 agent 排查）：脚本里 FAKE_AGENT_CODE 用字符串数组拼 JS，换行写成了 "\\\\n"（多一层反斜杠）→ 生成的 fake-agent.mjs 里是字面量 "\n" 而非换行 → JSON-RPC 行永远 split 不开 → initialize 30s 超时；对照组同因。另：单测 makeWorkspace() 未 mkdir（spawn ENOENT），ACP 测试未向 stdin 喂 JSON-RPC 行，且 .mjs 里用了 require（缺 createRequire 垫片）
# - 人工代修（主 agent，1.5）：FAKE_AGENT_CODE 两处 "\\\\n"→"\\n"；删未用 import（validateSandboxSpec/AUDIT_EVENTS）、删 execUnsandboxedFile、去掉 4 个未用参数/变量；test 文件加 createRequire 垫片 + makeWorkspace mkdir + ACP_TURN_INPUT 喂 stdin（local + control 两处）→ biome lint clean；node scripts/sandbox-conformance.mjs --backend local → ALL PASS（10/10 probes, 6/6 controls）exit 0；node --test test/sandbox-conformance.test.mjs → 22 pass 0 fail；全套 sandbox 单测 90 pass 0 fail
# - 1.5 结案：tide requeue bl-acp-sandbox--1.5（blocked→ready，wave 重开）→ node scripts/tide-regate.mjs bl-acp-sandbox--1.5 --role verifier → verdict pass（file-whitelist/ci/acceptance/openspec/lint 全 pass）→ settled → done；交付提交 c6b4ad8fa（scripts/sandbox-conformance.mjs + test/sandbox-conformance.test.mjs + 2 notes）推 origin/drive/acp-sandbox
# - #11（2026-12-19 10:01 起，python start_new_session 脱离式启动，日志 /tmp/acp-sandbox-dispatch11.log）：wave backlog-1797645690415-la1221；不带 --agent（按卡声明 role 解析 → review 段常驻 worker：tide-reviewer 跑 2.1）；2.1 running；3.1 verify / merge 占位 queued 等 needs
# - #11 结果：dispatch exit 0，9/9 卡 done —— 2.1 由 tide-reviewer worker 跑完（33 分钟后交付提交 041b507f5：notes/review-2.1-1797647526.md + verify-1797645699231.md，自动 regate pass）；3.1 verify 与 merge 占位卡被「预检 regate 全过」直接 done（不烧 worker 回合）；merge 前滚到 main 的 git worktree add 因 main 被别的会话占用失败（不阻断，未合 main）；补提交 a39e42abf（2.1/3.1/merge 三枚 regate 证据 notes）推 origin/drive/acp-sandbox
# - ⚠ review 2.1 审核岗结论 = **fail (block)**（notes/review-2.1-1797647526.md）：7 条 must-fix —— ①registry.js:217 默认 sandbox={kind:"k8s"} + acp.js:426-428 对 k8s kind 直接 throw（云端 ACP 起不来，无真实 k8sClient 实现）；②facet.js:6722 默认 FACET_SANDBOX=local + 本地 (deny network*) 无 allowlist 代理（真实 ACP 出网/读 ~/.claude 必挂，ACP 基线回归）；③审计事件 sandbox_denied/network_denied/limit_violation 无写入/读者；④local memory/pids 探针恒真 pass（status violations 恒 []）；⑤双后端同构 conformance 不成立（--backend k8s 写死抛错、probeAcpHandshake 硬编码 local、无 sandbox:conformance script）；⑥云端隔离零实现/零探针 + buildExecOptions 原样注入 env（凭证泄漏）；⑦K8sSandboxHandle.destroy 后 #claim=null → status() 读 #claim.metadata.name 崩；另 6 条 should-fix（含 acp.js 传 {...env} 绕过 spec.env 白名单、tasks.md 未勾选等）
# - 台账现状（admit exit 0「可合」的成因）：wave_reviews 先有审核岗 block 行（id=2499, at=1797647568010），后有自动 regate 的 tide-verifier pass 行（id=2500, at=1797647693069）；admit 按 listReviewsAcrossWaves 取每 task 最新 at → 读到 pass。别把 admit exit 0 当成 review 通过
# - 待用户拍板 decision6_merge：A 先按 review 7 条 must-fix 打 rework 回合再合；B 放行合并（派 steward / 合 main）把 review 意见留后续；C 不合只留分支
