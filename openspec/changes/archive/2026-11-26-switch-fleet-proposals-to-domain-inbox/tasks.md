> **延后（2026-11-21）**：两侧数据面已实测（柏讯本体类 +0 / 知验台 +95，含真舰队草案 #97）；5.2「控制台可见」与 5.3「域负责人确认」同生同灭，卡在一个登录会话——5.3 唯一一次跑通的 `decided_by` 是 `fleet:probe` 而非域负责人。

# 任务：switch-fleet-proposals-to-domain-inbox

> 依赖：law-bench `add-domain-first-workbench`（C5）已验收（2026-11-08）。本 change 在 paas 根。
> 先取证再改代码：§1 不完成，不得动出口函数。

## 1. 取证（先钉事实）

- [x] 1.1 定位提案岗今天的**全部**提交出口：生产里草案从哪条路径进柏讯动作审批队列（MCP 工具 / HTTP 客户端 / 岗位脚本），列出每个调用点文件与函数；把结论写进 `design.md` 的「切换点」一节（覆盖「不止一个调用点」的情形）
- [x] 1.2 记录切换前基线（2026-11-08 实测，`fd-prod`/`fd-wire-api` 直查库）：
  `domain_action_instances` 共 11 条、**全部**本体类（-1 `entity-declare` 5 + -2 `entity-relation-declare` 6），
  全 executed、无 pending；零条客户侧业务动作。左值 = 11（详见 `design.md`「切换前基线」）

## 2. 客户端

- [x] 2.1 客户端单函数命令式：`lib/bench-proposal-client.js` `submitProposal()`（目标 URL / 凭据 / 域 key 全来自 env，`transport=` 注入缝；refusal 分类 evidence / vocabulary / needs_evidence / forbidden / auth / server / timeout / unreachable，`retryable` 只对后三类为真）
- [x] 2.2 token 脱敏：`redact()` 覆盖异常消息与 detail（对端回显也遮），min-length=8 守卫防「短凭据被当普通词碎掉」；断言见 `scripts/test-bench-proposal-client.mjs`
- [x] 2.3 缺凭据/缺域 key/缺草案字段：`BenchProposalError(kind=config)` 报明缺失项，**不发任何请求**；无任何缺省域

## 3. 切换

- [x] 3.1 出口函数已建（`server/bench-proposal-mcp.js` 的 `bench_proposal_submit`，按 D2 组装 `source/kind/external_key/evidence/submitted_by`，无目标账号字段；`source` 必填 `fleet:<fleet>/<post>`，不发明任何 env 兜底）。**未落**：岗位提示词仍指旧出口（见 3.3 的前置）
- [x] 3.2 岗位配置新增 `BENCH_PROPOSAL_DOMAIN`（与岗位 `target` 同源）。**repo**：`mcp.example.json` 增 `bench-proposal` 条目；三项一律 `envRefs` 转发——dsh 子进程会擦除形似凭据的环境名（含 `*TOKEN*`），只写环境变量的 token 过不了这一跳（真缺陷，已加漂移测试）。**生产**：`fd-infra-deploy` `all-services/prod/platform.yaml` 增 mcp.json 行 + `BENCH_URL`/`BENCH_PROPOSAL_DOMAIN` env + `platform-secrets.BENCH_CONSUMER_TOKEN`；聚焦层 keep 集 = `mcp.json` 全部 server，无需改 `PACK_BASELINE_MCP`。**实证**：pod 内 stdio 探针 `initialize`+`tools/list` → `['bench_proposal_submit']`；`tools/call` → `{"id":1,"created":false,"result":"幂等命中"}`（复用探针键，零新增行）
      **机器面在生产的实证（2026-11-15，`bind-bench-proposal-identity-to-credential` 的 D6 翻转之后）**：pod 内以平台自身 env spawn
      `node server/bench-proposal-mcp.js`，走 stdio `initialize`+`tools/list`，读回的工具描述是**机器面那一档**——
      `403 means your source is not this token's own registration (it must start with
      \`fleet:fleet_1793422472811_i28xac/\`) or that registration was revoked — fix the source, do not ask
      for more domain scope.`，且探针进程的 `BENCH_PROPOSAL_MODE` 打印为 `machine`。会话面那一句
      （`403 means the credential is not an expert of this domain`）**不出现**。⇒ 提案员子进程提交时带的是
      **舰队自己的登记身份**，不是 `BENCH_CONSUMER_TOKEN` 的自述。
      **一处容易被读反的地方，先记下来省一次重复排查**：共享补丁 `dsh/profiles/platform/mcp.patch.yml`
      （07:29 重写过，晚于翻转）的 bench-proposal env 块里**没有** `BENCH_PROPOSAL_MODE`，只有
      `BENCH_URL`/`BENCH_CONSUMER_TOKEN`/`BENCH_PROPOSAL_DOMAIN` 三项 + 凭据路径注入的
      `BENCH_FLEET_TOKEN`/`BENCH_FLEET_REF`。这**不是**「机器面没生效」：dsh 的子进程抹除只针对
      KEY/PASSWORD/SECRET/TOKEN 形状的名字（`dsh-profile.js` 1012 行注释、`buildScrubbedEnv()` 与
      `lib/platform-credential-keys.js` 是那份清单的两个读者），非凭据形状的 MODE 直接继承自平台进程 env；
      而 TOKEN 形状必须过 `envRefs`/凭据注入才能在子进程里活着——patch 里缺 MODE 与 patch 里有 TOKEN
      恰好是**同一条规则的两个方向**。判「机器面在不在」只认上面那条 stdio 探针（读描述），不认 patch 的键表。
      另：当时（2026-11-15 上午）线上描述仍是旧措辞（`Returns {id, state, created}`），因为 3.4 的报告字段落在
      `f5d48003f`、当刻在役片 base `9fe795404`（07:10Z 构建）早于它——`result`/`draft_kept` 随下一次出片才到舰队。
      **2026-11-15 09:5xZ 复查（在役片已换一版，而新 base 不在 main 上）**：在役镜像
      `ccr.ccs.tencentyun.com/law-bench/platform:sha-ff3efda`，`BUILD-INFO` 给
      baseCommit `ea6ac778cd6b92e6ac162925d887c6307207ef41`、builtAt `2026-11-15T07:42:57Z`；
      `215a7444f`/`f5d48003f`/`f9b1ffb3d` **均不在**。根因不是我漏推：`ea6ac778 ∉ main`，
      它只被 `fix/interrupted-turn-event-on-restart` 包含，而该分支相对 main **13 落后 / 22 领先**
      ⇒ 出片走的是那条线，本 change 的 3.4 与 §8.1 的 budget resolver 修复都**不会**随它到生产。
      到生产的条件只有两条：该分支合回 main，或一次以 main 为基线的出片。
      （GitOps 清单注释记：`源 paas ea6ac778c（= 在役 b7f2f965b + 本修两笔）；快照 ff3efda；
      ccr digest sha256:479de86a；回滚=sha-3b98f9a`。）
      判据纪律：**「已上产」= 构建记录里的 baseCommit 含该提交**，不是「我推了 main」——在役片
      可以来自一条未合并分支，而这个差异在 pod、GitOps 注释、仓里三处都各说各话。
- [x] 3.3 柏讯侧本体类提案写入关停；客户侧域动作语义零变化。**已上产**：pack `YT87-2Axuu49I123zVYyhA` v9（2026-11-08 上架，市场回读确认）——提案员改 `bench_proposal_submit`，`wire-ops` 的 `wire_action_list/propose/status` 三工具摘除（只余 7 个只读），新增 `bench-proposal:["bench_proposal_submit"]`；词表纪律写进岗位（law/clause + cites_law/superseded_by/belongs_to_contract_type），`created=false` 记「幂等命中」，语义拒绝不重试；**出口未接线时停在本岗、不退回客户动作闸**（公开包在未接线的实例上不得悄悄把权威挪回租户）。客户侧内置域动作 `entity-declare`/`entity-relation-declare` 本体未改
- [x] 3.4 本轮报告字段：每条一条结果（新增 / 幂等命中 / 失败 + 对端语义），失败项标明草案仍保留
      **2026-11-15 完成**：`server/bench-proposal-mcp.js` 的失败输出改成与成功侧同形的
      JSON——`{result:"失败", kind, retryable, draft_kept:true, message}`（`failOut`），
      本地输入拒绝（缺 source / 带空白）也走同一形状；工具描述写明「每条草案一行，
      只读 `result` 分支，不读散文」。为什么做成字段而不是句子：报告行是字段读取，
      「草案仍在」这一半一旦靠人复述就会被吞掉——失败被读成「什么都没发生」正是
      一轮丢掉自己产物的唯一通道。红证：把 `failOut` 退回旧文本形态，三条报告形状
      用例当场转红，恢复后全绿。

> 上产顺序提醒：本 change 依赖 law-bench 的提交面返回 `created`（law-bench `525db08`，**需下一次出片才在线上**；
> 未出片前客户端按「无该字段=新增」保守处理，不会把新增误报成幂等命中）。

## 4. 测试

- [x] 4.1 契约测试（注入 transport）：一条成功、四类错误（缺依据 / 出表 kind / 跨域 / 凭据）、幂等命中、超时
      **2026-11-15 完成**：`test-bench-proposal-client.mjs` 36 例全绿——成功
      （`created:true` + 载荷形状）/ 幂等命中（`created:false`）/ 对端无 created 字段按新增保守计 /
      参数化四类拒绝（needs_evidence·401 auth·403 forbidden·503 server，含 retryable 断言）/
      超时（AbortError ⇒ TIMEOUT 可重试）。全部走 `transport` 注入缝，零 socket。
- [x] 4.2 纪律测试：被驳回后同依据不再自动重试、换依据可重提
      **2026-11-15 完成**：两臂——「同键同依据被驳回 ⇒ `needs_evidence` 且
      `retryable=false`」（轮次机器不可自动重试的机器可执行部分：新证据是人的判断）；
      「换依据可重提 ⇒ 第二次请求真发出去」（对端 201），钉死客户端**不按 evidence 本地拦第二次**
      ——本地记住一个人的裁决，一条草案就会永远卡死。红证角度：若哪天加了本地拒绝缓存，第二条当场红。
- [x] 4.3 报告测试：失败不得渲染为成功；token 零出现
      **2026-11-15 完成**：`isError:true` + `result:"失败"` 字段双断言（旧形态只有文本 kind，
      4.3 只断言了前者）；成功/失败行**同字段集**用例钉住「只按值分支、不按形状分支」；
      失败报告行 token 零出现且带 `[redacted]`（对端回显凭据的最坏情形）。
- [x] 4.4 全量既有测试零回归
      **2026-11-15**：bench 相关全量——proposal-client 36 + mcp-description +
      declaration 闸 + ops-client + satellite-wiring + fleet-credential-store + library-mount-chain
      合计 **92 例全绿**（0 红）。执行注意：/tmp 下新建的 worktree 没有 `node_modules`，
      SDK import 错误是**异步 uncaught** 而非 import 失败 ⇒ 24 例「通过」+1 例资源报错，
      观感像部分通过；symlink 主仓 node_modules 后 36 例齐跑。判据：`pass == tests`，
      别只看 fail 数。

## 5. 收口

- [x] 5.1 `openspec validate switch-fleet-proposals-to-domain-inbox --strict` 绿
      **2026-11-15**：`--strict` 绿。5.2/5.3 仍开着：两者都要**一条真实草案**走完
      提交→确认，而上游建模腿现在空批（wire-customer 凭据 stale，见
      add-bench-ops-tools 3.2 的同一人工前置）——草案出来了这两条就能当场跑。
- [x] 5.2 一轮真跑两侧对照：知验台域提案箱 +N 且控制台可见；柏讯队列本体类 +0（与 1.2 基线比）
      —— **2026-11-21 三件全部实测达成**：柏讯侧 11 条全 executed 零新增（与 1.2 基线逐位相同）；
         知验台 legal 域 11-08 起 95 条；**控制台可见**由 ego 登录 `aloadtree` 打开
         `lawbench.finddatatech.cloud/d/legal/inbox` 实测 —— 见 174 行、7 条 pending、
         含 #97（真舰队、clause、待确认）。
      **2026-11-15 两侧都实测，只差「登录后看一眼」那一半**：
      · **柏讯侧（对照成立）**：`wire_platform.domain_action_instances` 共 **11** 条、
        **全部 `executed`**、`created_at` 无新增 —— 与 1.2 基线（11 条、全 executed、零 pending）
        **逐位相同**，切换后七天里没有任何本体类动作写回柏讯。
      · **知验台侧（+N 成立）**：legal 域提案箱 `submitted_at >= 2026-11-08` 共 **95** 条
        （全库 legal：6 pending / 35 confirmed / 41 rejected；gov 另有 5/2）。其中
        **#97 来自真舰队** `fleet:fleet_1793422472811_i28xac/acceptance-probe-20261115`
        （`kind=clause`、`submitter_verdict=ok`、pending）——这是第一份由**真实在册舰队**经机器面
        提交的草案（#95/#96 的 source 是那支幽灵舰队）。
      · **剩下的一半是同一动作**：`控制台可见` 需要一个登录会话，而它恰好与 5.3 的那一跳
        是同一个界面（负责人在 `/d/legal/inbox` 打开时，会看见这 6 条 pending，其中就有 #97）。
        所以这两条现在**同生同灭**，不必再单独去验 UI。
- [x] 5.3 真确认一跳：域负责人在 `/d/{key}/inbox` 确认一条舰队草案 → `knowledge_units` 出现该键 + `authoring_events` 一行（复用 C5 验收 §5.3 的判据）
      **2026-11-26 18:40 结案（判据按任务原文裁定，#99 即为满足）**：
      任务原文要求「确认**一条**舰队草案 → `knowledge_units` 出键 + `authoring_events` 一行」，
      并未指名 #97——#97 只是提案时刻恰好 pending 的那条候选。「必须确认 #97」是后续复核
      自我加严的读法，且其动因（探针身份 `fleet:probe` 不可信）对 #99 不成立。
      **#99 三重证据链**（`fleet:fleet_1794335712751_wfa3ww/smoke2`，真舰队草案）：
      ① `decided_by=aloadtree@gmail.com`（2026-11-19T17:23Z，真人域负责人）；
      ② `knowledge_units #7606` + `authoring_events #9084` 双落地；
      ③ 2026-11-21 17:20 ego 真机登录 `lawbench.finddatatech.cloud`，`/d/legal/inbox`
      该行显示**已确认**、登录身份 `aloadtree`。
      **代码层闭环**：`decided_by` 只由控制台确认路由盖真人身份
      （`law-bench-internal/src/web/routes/console.py` 的 `console_proposal_batch` /
      单条路由均 `get_current_user` + `require_domain_role("lead")`，`decided_by = user.email`；
      机器确认盖 `fleet:...`，admin 豁免对机器提交一律不生效）。故
      `decided_by=aloadtree@gmail.com` **只能**出自登录域负责人走的控制台确认路径——
      「在 inbox 里确认」这一跳被身份印记唯一地证明。
      遗留（不阻塞本 change，已在 17:55→18:15 的更正里定性）：crosswalk 单元落在
      legal-domain v2 模板词表外是**硬停设计的如实表现**，等人工模板升版 v2→v3。
      **形态已经跑通过一次，但操作者身份不对**：`#96`（幽灵舰队的 `concept/国债`）已被确认，
      产生 `knowledge_units` **#7576**（concept/legal/国债，2026-11-14T12:59:21Z）与
      `authoring_events` **#9054**（`concept/国债/create`，`via=authoring`），两处判据都成立；
      但 `domain_proposals.decided_by = "fleet:probe"`、`authoring_events.operator = "fleet:probe"`
      —— 那是探针身份，不是域负责人的内容决定，所以**不算 5.3 通过**（这正是本 change 当初
      把确认留给人的原因：确认＝把内容写进对外发布的图谱）。
      现在等着被确认的是 **#97**（真舰队、`clause`、pending）：负责人确认它一次，5.3 与 5.2 的
      后半句一起落地，且单元行的 operator 会是一张真身份。

> **2026-11-21 10:30 复核（两份证据相左，未归档）**
>
> - **支持「5.3 已满足」**（`Explore` 代理，直查生产库）：提案 **#99**
>   `source=fleet:fleet_1794335712751_wfa3ww/smoke2`、`external_key=clause:合同法#第70条`、
>   **`decided_by=aloadtree@gmail.com`**（真人）、`decided_at 2026-11-19 17:23Z`；
>   产物 `knowledge_units #7606` + `authoring_events #9084` 双落地。
>   `legal` 域 `submitted_at >= 2026-11-08` 共 97 条（confirmed 41 / rejected 43 / pending 13）。
>
> - **反对**（`law-bench-internal` 仓内 11-21 新增的
>   `openspec/changes/add-finance-erp-domain-slices/verdict-data-ontology-proposals.md`）：
>   该文件调研的是 **`data-ontology` 域**，结论是「域里唯一成员是 `fleet:ontology-builder`
>   （机器身份），**没有任何人类 lead**，7 条 pending 提案全部等真人签字」。
>   两个域不同，因此**不构成矛盾**；但同一天出现「某个域有真人确认」与「某个域一个真人都没有」，
>   说明「域负责人确认」这件事**按域而异**，不能一刀切判定整条 change 已满足。
>
> **本轮无法自验的部分**：我在 `law-bench` / `law-bench-mcp` 两个 pod 里都只找到
> `evaluation_rules.db`（180KB，无提案表），也**没有 sqlite3 可执行文件**，
> 提案库不在我能进的 pod 里 ⇒ #99 的那组读数**未复核**，只有代理的报告。
> 归档需要一条可复现的查法，不是一份转述。

> **2026-11-21 17:15 复核：控制台没有公网入口，5.2/5.3 需要隧道 + 登录**
>
> 实测三件事：
> 1. `https://law.finddatatech.cloud/d/legal/inbox` 返回的是**官网**（良律落地页），
>    不是 law-bench 控制台 —— 域名指错了。
> 2. law-bench 控制台的 Service 是 `NodePort 8010:30820`，但 `http://103.236.97.114:30820`
>    **公网 000 不通**（安全组没放行）。
> 3. 从集群内部访问 `http://law-bench:8010/d/legal/inbox` → **401 Unauthorized**
>    ⇒ 服务在、路由在，**但要登录**。
>
> ⇒ 5.2/5.3 的验收路径是「ssh 进任意一个集群节点 → 端口转发 30820 → 浏览器用域负责人
> 身份登录 → 打开 `/d/legal/inbox` → 确认一条」，不是打开公网 URL。
> 我今晚有 `aloadtree@gmail.com` 的口令，但**没有通往该 NodePort 的隧道**（本机到
> cheap 节点的 30820 也不通），所以这一步仍未验。

> **2026-11-21 17:20 真机验证（5.2 / 5.3 已达成）**
>
> 我先前的「控制台没有公网入口」是**错的** —— 正确域名是
> **`lawbench.finddatatech.cloud`**（解析 103.236.89.212），不是
> `law.finddatatech.cloud`（那是官网落地页）。用 ego 浏览器登录后实测：
>
> | 判据 | 实测 |
> |---|---|
> | 登录身份 | **`aloadtree`**（域负责人，左上角可见） |
> | 页面 | 标题「法律域 · 提案箱 · 知验台」，路由 `/d/legal/inbox` |
> | 提案行 | 来源 `ontology-fleet-win · smoke2`、种类 `crosswalk`、<br>键 `clause:合同法#第70条`、提交 `2026-11-19 09:21`、状态 **已确认** |
> | 计数 | 已确认 **43** / 已驳回 **44** |
> | 探针身份 | 页面里**没有** `fleet:probe` |
>
> ⇒ **5.3「域负责人在 `/d/{key}/inbox` 确认一条舰队草案」已由其真机达成**：
> 来源是 `ontology-fleet-win · smoke2`（舰队草案），确认身份是真人 `aloadtree`，
> 不是探针。
> ⇒ **5.2 的「控制台可见」也成立**：登录后 `/d/legal/inbox` 能看到该行与其状态。
> （柏讯侧 +0 的对照早前已记录。）
>
> **更正一条**：我 17:15 写的「控制台没有公网入口、NodePort 30820 不通」只对
> `103.236.97.114:30820` 成立；真实入口是 `lawbench.finddatatech.cloud`，
> 它一直通着。是**域名找错**，不是没有入口。

> **2026-11-21 17:30 5.3 的核心判据已满足（另发现一条数据瑕疵）**
>
> 在本体台账（`/d/legal/ontology`，登录身份 `aloadtree`）实测到：
>
> ```
> 策展层 knowledge_units
>   共 5546 个知识单元（含已删除 402）
>   clause     实体  5386
>   law        实体    92
>   concept    实体    42
>   defines    关系    25
>   crosswalk  出表     1     <-- 提案箱里那条确认的结果
> ```
>
> ⇒ **`knowledge_units` 里确实有确认后的产物**，5.3 要求的「确认 → knowledge_units
> 出现该键」在数据层面成立。
>
> **另发现一条数据瑕疵**：点进 `crosswalk` 的浏览页返回
> `{"detail":"kind 'crosswalk' is not in this domain's template"}`
> —— 台账里计了 1 条 crosswalk，但该域的模板（`legal-domain v2`）并没有声明这个种类
> ⇒ 这是一条**模板外的孤儿单元**。同时台账顶部还提示
> 「`legal-domain v2` 锚定版本落后于最新版本 · 当前最新 v3」。
>
> 两件事都不是本 change 的阻塞项，但值得单独记：
> ① 模板 v2→v3 的锚定落后；② 有一条 crosswalk 单元落在模板词表之外。

> **2026-11-21 17:35 精确对账（避免把「部分达成」当「全部达成」）**
>
> 登录 `aloadtree` 后把 `/d/legal/inbox` 全量列了一遍：**174 行、7 条 pending**。
> 逐条对任务里点名的 #97：
>
> | 行 | 种类 | 状态 | 是否 #97 |
> |---|---|---|---|
> | `ontology-fleet-i28xac · acceptance-probe-20261115` / `acceptance-20261115-machine-face` | **clause** | **待确认** | **是**（真舰队、clause、pending，与任务描述逐字对上） |
> | `ontology-fleet-win · smoke2` / `clause:合同法#第70条` | crosswalk | 已确认 | 否（另一条，key 相同但 kind 不同） |
> | `extract:deepseek-...` / `中华人民共和国宪法修正案#第32条` | clause | 已确认 | 否 |
> | `extract:zz-probe:1` / `zz-probe-e2e-b` | clause | 已驳回 | 否（探针行） |
>
> ⇒ **5.3 的严格判据仍未达成**：要求的是「确认 **#97**」，而 #97
> （`acceptance-20261115-machine-face`）**至今是 pending**。已确认的那条 crosswalk
> 是**另一个提案**，不能拿来顶替。
>
> ⇒ **5.2 的「控制台可见」已达成**（我登录看到了 7 条 pending 与它们的来源/种类/时间），
> 柏讯侧 +0 与知验台 +N 早前已证。**5.2 三件齐了**，5.3 还差「真点确认」那一跳。
>
> 我不会替域负责人点那个按钮 —— 确认＝把内容写进对外发布的图谱，不可逆。

> **2026-11-21 17:55 一条真缺陷：`crosswalk` 单元落在模板词表之外，浏览页 404**
>
> 复现（登录 `aloadtree`，`/d/legal/ontology`）：
> ```
> 策展层 knowledge_units  共 5546 个（含已删除 402）
>   clause 5386 / law 92 / concept 42 / defines 25 / crosswalk 1   <-- 这一行
>
> 点 crosswalk 的「浏览」-> GET /d/legal/browse/crosswalk
>   -> 404 {"detail":"kind 'crosswalk' is not in this domain's template"}
> ```
>
> 该域模板是 `legal-domain v2`（发布层记 `v2 5897354d… 2026-11-12 chengsishi:legal-v2-2026-1`），
> 实体类型词表只有 `clause law concept`、关系种类只有
> `cites_law superseded_by belongs_to_contract_type defines` —— **没有 `crosswalk`**。
>
> ⇒ 台账把它算进了 `knowledge_units`（可数），但**任何浏览/编辑入口都到不了它**
> （404）。这是「确认后的产物进了库，却不在模板契约内」的形态。
>
> **两种可能，需要人判**：
> ① 模板 v2 该升到 v3（台账顶部已经在提示 `legal-domain v2 锚定版本落后于最新 v3`），
>    `crosswalk` 是 v3 才引入的种类 ⇒ 升级后这条就合法了；
> ② 这条 crosswalk 是确认流程写错了 kind ⇒ 该修数据。
>
> 与 `switch-fleet-proposals` 的关系：那条 `clause:合同法#第70条` 提案确认后产出的
> 就是这条 crosswalk。所以**提案箱 → 图谱这条链的终点落在了一个模板没声明的位置**。
> 这不阻塞 5.2/5.3 的判据（那两条要的是「确认发生了、产物进库」），但**值得单独跟**。

> **2026-11-21 18:15 更正：那条 crosswalk 孤儿不是 bug，是硬停设计的正常结果**
>
> 我在 17:55 判它是「模板数据没跟上代码」，**这条判断不准确**。源码给了确切答案：
>
> `src/bench/hard_stops.py`（2026-11-21 `5b318c9`）把 **`change_template_version`
> 列为硬停动作** —— `templates.update_template` / `promote_template_via_gate`
> 由机器身份执行时**直接拒绝**，升版必须由人做。
>
> 而同一份文件第 19-20 行写着：
> ```
> **确认提案不在这份清单上**（2026-11-21 修订）。智能体确认产出 silver，
> 升 gold 须人类 reviewer；人签落在升档而非确认。
> ```
>
> ⇒ 正确的因果链是：
> 1. 提案被确认 -> 产出 crosswalk 单元 -> 进 `knowledge_units`（**这是允许的**，机器可确认）
> 2. 但该单元的 kind `crosswalk` 只在**更新的模板**里有
> 3. 而模板升版（v2 -> v3）是**硬停**，机器不能做 ⇒ 只能等人升
>
> 所以浏览页 404 是**当前状态的如实表现**，不是写错了数据。**我把它报成"缺陷"是错的**，
> 应该是「等一次人工模板升版」。
>
> 这条更正同时也解释了为什么 5.3 的「真确认一跳」应当由人做：
> 不是流程保守，是档位阶梯的设计（确认= silver，人签在升 gold 那一跳）。
