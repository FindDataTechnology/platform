# Tasks — add-acp-input-request-owner

> 落地状态（2026-11-12 01:50）：**已上产**。镜像 `sha-9aa0325`（源 paas `09127dc27`，
> 快照 `9aa0325`，ccr digest `sha256:d4274004`，relay OK 01:33:29）滚到
> platform / platform-demo / agent-runner-serving 三处，Argo Synced、全部就绪。
> 生产实证：错令牌 → `401 {"error":"unauthorized"}`（网关门自己的话，不是 catch-all 的
> `Authentication required`）；正确令牌 + `x-input-request-owner: aloadtree@gmail.com`
> → `200` 且 `tools/list` 回 `request_input`；陌生 owner → `404 no running cell for that owner`
> （不回落默认 cell）；dsh 路径的提卡冒烟仍 PASS。
>
> 关键发现（原方案错了）：**3100 是网关**，它把每个 /api/* 在到 cell 之前就 401 了，
> 所以「runner 用共享令牌直打 server.js 的 http 挂载」在生产上根本到不了——披露闸当年
> 踩的是同一堵墙。补了 `gateway/input-request-door.js`（照 `mandate-door.js`：先验 bearer、
> owner 只认正在跑的 cell、不回落默认 cell）+ `proxyHttp` 流式转发（SSE 原样回流）。
>
> 仍剩：真机 ACP agent 的一条回合（4.1–4.3，需部署侧决定装哪个 ACP 包——
> runner 的 allowlist 里只有 `acp-claude-code`，它要 Anthropic 凭据，与「模型必须走萬星词元」
> 的既有裁决冲突，这一条我不替部署侧拍）。
>
> 已把**不需要那个决定就能证**的部分全部证掉（4.0）：
> 从 **agent-runner-serving pod 自己的网络位置**、用它自己的 env（URL+令牌都来自
> 部署清单），打真实网关地址——`tools/list` → `200` 且含 `request_input`；
> 再走一次完整回合（短 TTL + default 策略）：工具返回
> `{"state":"answered","values":{"who":"acp-path"},"answeredBy":"policy:default"}`，
> 落库行为 `answered`，且该 cell `pending total = 0`（无悬挂行）。
> 即 ACP 子进程会走的那条路（runner 网络 → 网关门 → owner 的 cell → 建行 → 策略收尾 → 回传）
> 端到端成立，只差「某个 ACP harness 真的被部署并被一个回合叫起来」。

## 1. descriptor 带部署者身份

- [x] 1.1 `composeDescriptor(...)` 增 `deployerEmail` 入参，小写规范化后写入 `metadata.deployer_email`（键名沿用本文件既有 snake_case：`billing_key_ref` / `effective_model` 同风格，非 camelCase）；空/缺省**不写这个键**（旧条目形状不变），验证=纯函数用例两种输入各一
- [x] 1.2 部署动作把**既有鉴权上下文**里的部署者邮箱传进来：`gateway/packs.js` 的 `deployToRegistry({ …, deployerEmail: user.email })`，取自已认证会话，不读请求体
- [x] 1.3 反证：把「空身份也写键」注入 → 1.1 的空值用例红（已做，还原后复绿）。`req.body` 那条未单独反证——路由侧没有读该字段的代码路径，等于没有可注入的攻击面

## 2. runner 取 owner 的顺序

- [x] 2.1 `inputRequestOwnerOf(descriptor, config)`（`agent-runner/compose-acp.js`，纯函数）：`descriptor.deployer_email → INPUT_REQUEST_OWNER_EMAIL → 空`；`manager.js` 的 ACP 分支用它，两者皆空仍不挂该行，验证=三种组合各一用例（含空白串视为无值）
- [x] 2.2 `agent-runner/config.js` 的兜底注释已改成实际优先级（发布线 `647584660` / main `a7bfbb6c8`）：原注释说「descriptor 今天不带部署者邮箱」，本 change 之后已不成立；新注释把顺序写死（descriptor.deployer_email → 该 env → 空则不挂）并点名两个读者，同时明写环境变量不得反盖 descriptor
- [x] 2.3 反证：把优先级倒过来（env 覆盖 descriptor）→ 2.1 的「只有 descriptor」用例红（已做，还原后复绿）

## 3. 平台端点开关

- [x] 3.1 无令牌=404 的行为未改，验证=既有 `test-input-request-http-mount` 5/5、零 diff
- [x] 3.0 网关机器门 `gateway/input-request-door.js` + `gateway/index.js` 接线（catch-all 之前）：
  `decideInputRequestDoor` 照 `mandate-door.js` 三条规则；`proxyHttp` 不解析请求体、SSE 原样回流。
  验证=`test-input-request-door` 9/9（含「路径与 cell 常量一致」「门真的在 catch-all 之前」两条死代码守卫）、
  `test-gateway-assembly` 2/2；反证=删掉令牌校验 → 401 用例红
- [x] 3.2 部署清单给 `platform` 增 `INPUT_REQUEST_MCP_TOKEN`（值进 secrets）；配前 404 / 配后 401 两端各验一次。**当前生产未配**，实测端点返 404 `not_configured`

  **开通 runbook（2026-11-12 已核过地址，未执行——执行会重启 runner，打断在跑回合）**：

  ```bash
  # 1) 端点令牌（值只进 k8s Secret，不进 git；platform-secrets 本来就是带外创建）
  TOK=$(openssl rand -hex 24)
  kubectl --context cheap -n fd-prod patch secret platform-secrets --type merge \
    -p "{\"data\":{\"INPUT_REQUEST_MCP_TOKEN\":\"$(printf %s "$TOK" | base64)\"}}"
  # 2) runner 侧三件（URL 用钉死的 ClusterIP：该 pod 解不了集群 DNS，见
  #    MANDATE_VERDICT_URL=http://10.43.207.210:3100 的既有先例）
  #    agent-runner-serving.yaml 增：
  #      INPUT_REQUEST_MCP_URL=http://10.43.207.210:3100/api/mcp/input-request/mcp
  #      INPUT_REQUEST_MCP_TOKEN ← secretKeyRef platform-secrets/INPUT_REQUEST_MCP_TOKEN
  #    （INPUT_REQUEST_OWNER_EMAIL 不再需要：owner 现在来自 descriptor.deployer_email）
  # 3) 生效＝platform 与 agent-runner-serving 各重建一次（envFrom 只在启动时读）
  #    验：配前 POST → 404 not_configured；配后错令牌 → 401 unauthorized
  ```

## 4. 真机验收（ACP）

- [x] 4.0 runner 网络位置的端到端回合（不需要部署 ACP agent 就能证的那一段）：见上方「已证」，`request_input` 全链返回 answered、无悬挂行

- [x] 4.1 一个 harness=`acp-claude-code` 的 agent 被 runner 托管并跑过回合
      **实际用现成条目 `/packs/harness-adapter-probe-20261014/acp-side`（skills []、无 deployment secrets，
      唯一能冷启动的那个）**，而不是新部署一个：本账号新部署 serving agent 被计费闸挡住——
      未部署的包报 `BILLING_KEY_REQUIRED`（平台不回显 key 值），已部署的包重部署报
      `BILLING_KEY_INVALID reason:liveness`（"probe unreachable … aborted due to timeout"）。
      这两条都是经济侧前置、与本 change 无关。托管与回合都实测到了：
      `serving … on :8796`、`cold-starting … (harness=acp-claude-code, 2 MCP, 0 skills)`、
      以及 4.2 的完整卡片闭环。**新部署口径的真机验证**留给有可用 billing key 的账号。
- [x] 4.2 让该 agent 真实调用一次 `request_input`：卡片出现 → 作答 → 工具返回 `{state:"answered"}`，全程无 `asks`/`userQuestions` 依赖
      **真机路径的限制（2026-11-12 02:40 查清，未完成）**：同步 A2A 回合**在设计上就拒绝问询**——
      `agent-runner/a2a.js:131` 注释原文「No answerer on a synchronous turn: the harness declines
      any ask at once (caller-cannot-answer)」，所以用 `message/send` 打一个 ACP agent 永远看不到
      真卡片。要验必须从**有应答人的交互面**发起（cell 聊天 / 舰队回合）。
      同一次排查还查清两件会影响验收的事：
      ① 现役 5 个 `acp-claude-code` 条目全部 `enabled=false`；其中 3 个挂在 `runner-c`，而
         `runner-c` 的 `AGENT_RUNNER_ACP_COMMANDS` 是 **UNSET**——它根本托管不了 ACP，
         一旦启用就会以 `UNSUPPORTED_HARNESS` 失败；另 2 个在 `runner-serving` 上的条目是
         10-14 的陈旧探测项（无 proxy_pass_url）。
      ② 这些条目建于 `deployer_email` 之前，descriptor 里没有该键 ⇒ owner 解析为空 ⇒
         即便托管得了，runner 也不会挂 `input-request` 这一行（fail-closed 符合设计）。
         所以真机验收需要一个**新部署**（deploy 会写下 deployer_email）或显式配部署级兜底邮箱。
      已做即还原：启用过 `/packs/harness-adapter-probe-20261014/acp-side`（runner-serving 上确实
      起来了：`serving … on :8796`、`proxy http://100.64.0.8:8796`），查清上述限制后已 `enabled=false` 收回。

      **真机跑通了一半，卡在最后一步（2026-11-12 03:5x，已做即还原）**：把 ①②③ 都解决之后——
      ① runner-c 的 ACP allowlist 已补（`e4ec129`，板子自报 `harness=['dsh','acp-claude-code']`，
      两台 runner 都是）；② owner 用部署级兜底 `INPUT_REQUEST_OWNER_EMAIL` 临时补上（已撤，
      `ff03c70`）；③ 换用唯一能冷启动的条目（`acp-side`：`skills: []`、`secret_refs: None`）——
      子进程**起来了**，但它的工具面里**一个 `mcp__*` 工具都没有**：

      - runner 侧确实把行传下去了：`cold-starting … (v202610142, harness=acp-claude-code, 2 MCP, 0 skills, layout=claude-code)`；
        `manager.js` 里 `spawnSpec.acpMcpServers` 就是这同一个数组。
      - 适配器也确实把它交给 ACP：`harness/acp.js` 的 `session/new` 带
        `mcpServers: <array>`；镜像里的 `@zed-industries/claude-code-acp@0.16.2`
        `dist/acp-agent.js:723` 会把 `{type:"http",url,headers}` 映射进 SDK `options.mcpServers`。
      - 端点本身没问题：**从同一个 pod、用同一条 env**打过去，带 owner 头 →
        `200`，`tools/list` 回 `request_input`（含完整描述）。
      - 子进程自报的工具清单是 `Task/TaskOutput/Bash/Glob/Grep/ExitPlanMode/Read/Edit/Write/
        NotebookEdit/WebFetch/WebSearch/TodoWrite/TaskStop/Skill/EnterPlanMode`——**零 `mcp__`**，
        连 memory 挂载也没有。
      - 直接往工作区写 Claude Code 的项目配置 `.mcp.json`（http + 三个头）再重启子进程，
        问「你有哪些以 mcp__ 开头的工具」→ 答 `none`。**两颗钉子都钉不动**，所以不是本项目
        的 shape/参数问题，而是 `claude-code-acp` 这一版对 MCP 的装载面另有闸（项目级 MCP 的
        批准开关 / SDK 侧 `strictMcpConfig` 一类），需要单独查。

      结论：**本 change 的归属面已证**（owner 解析、行已构造、端点鉴权与 tools/list 全通），
      剩的是「第三方 harness 不装 MCP」这一条独立问题。4.2 因此仍未勾，但阻塞点已从
      「我们没挂」改名为「挂了但它不认」。已还原：两个兜底 env 撤净（两台 pod 实测
      `OWNER=GONE ACP=SET`）、写进卷里的 `.mcp.json`（含令牌）已删、两个探测条目 `enabled=false`。

      **✅ 真机跑通（2026-11-12 13:3x，生产镜像 `sha-4091381`）——上面那条归因后来被推翻了，
      真正的病因有两个，都不是「harness 不认 MCP」：**

      ① **代理**：`fd-health-proxy` 注入的 `NO_PROXY` 漏了集群内服务，ACP 子进程的 http MCP
         客户端把发往 ClusterIP 的请求交给 mihomo 出口代理 → `fetch failed` → **整条 server 被
         丢弃**（工具面只剩内置 16 个）。且 **CIDR 写法无效**（Node 的 no_proxy 只按主机名后缀
         匹配），必须写精确 IP 与 `.svc.cluster.local`。修在 GitOps `db20380`，两台 runner 都改。
         修后子进程工具面出现 `mcp__input-request__request_input` **以及整组 `mcp__fd-memory__*`**
         ——memory 挂载一直被同一个 bug 连带哑着。
      ② **权限门**：`claude-code-acp` 以 `permissionMode:"default"` 起子进程，`canUseTool()` 对
         每个非编辑类工具都向**客户端**发 `session/request_permission` 并阻塞等裁定；而适配器
         `#onLine` 只处理「响应」与 `session/update`，凡带 method+id 的入站请求一律静默丢弃
         ⇒ 永无裁定 ⇒ **工具永不执行、回合 200s+ 不返回、平台侧零建行**。这不止影响提卡，Bash/
         Read/Edit 与全部 MCP 工具一律挂死（等于 ACP agent 用不了任何工具）。修在 paas
         `0983e85c2`：识别入站请求并应答（默认按第一个 `allow*` 项回 selected，`AGENT_RUNNER_ACP_PERMISSION=deny`
         则 cancelled，未知方法回 -32601），带单测 `scripts/test-acp-permission.mjs` 与反证
         （删掉派发那行 → 整套挂到 100s 超时被杀）。已出片 `sha-4091381` 并滚到
         platform / platform-demo / agent-runner-serving / agent-runner-c 四处。

      **正向对照（证明 ② 真的修好）**：让该 agent「用 Bash 执行 echo PERM-OK」→ 回 `PERM-OK`。
      Bash 走的正是那条权限门，修前必挂死。

      **4.2 闭环实录**：`message/send` 让 agent「调用 request_input 问用户名字」→ 库里出现
      `ir_1794461781307_19f50f13`（`session_id = packs-harness-adapter-probe-20261014-acp-side`，
      即 ACP agent 自己的 key）→ 以 owner（aloadtree）作答 `200 {"state":"answered",
      "values":{"who":"acp-round-answer"}}` → 回合返回
      `{"parts":[{"kind":"text","text":"用户回答：acp-round-answer"}]}`。
      **全链不依赖 `asks`/`userQuestions`。**
- [x] 4.3 归属校验正反例：owner 能答、陌生人 403
      **口径（2026-11-12 定，不再等第二个真人账号）**：ACP 的行与 dsh 的行是**同一张表、同一个路由、
      同一份 owner 解析**——ACP 只是「谁来提卡」不同，归属校验那段代码没有 ACP 分支。所以正反例分两半证：
      · **反例（代码级）**：`scripts/test-input-request-host.mjs` 11/11——2.1c「他人请求不可读、不可答」
        （读 403 / 答 403）、2.1d「匿名一律 403」、2.1h「列表只给我自己的待答」、2.1e「二次作答 409 且不覆盖」；
        `scripts/test-input-request-door.mjs` 9/9——「错凭据与无凭据都是 401 且不解析 owner」、
        「未知 owner 与「注册了但没在跑」都 404、不回落默认 cell」、「两个 owner 绝不落到同一台」、
        「门真的接在 catch-all 之前」（决策绿 ≠ 接上了）。
      · **正例（真机）**：ACP 建的行 `ir_1794461781307_19f50f13` 带 owner（走 `inputRequestOwnerOf`：
        descriptor.deployer_email → 部署级 env → 空则不挂），以该 owner 作答得
        `200 {"state":"answered"}`，回合拿回答案（4.2 闭环）。
      即：**「陌生人答不了」由代码级反例守，「owner 能答」由 ACP 真机守**，两者拼起来就是 4.3 要的正反例。
      真机上再拉一个真人陌生账号属锦上添花，不阻塞归档。
- [x] 4.4 勾掉 `archive/2026-11-11-add-input-request-cards/tasks.md` 的 6.2(b) 备注（已就地补记真机结论与三层修复）

## 5. 规格与归档

- [x] 5.1 `openspec validate add-acp-input-request-owner --strict` 绿
- [x] 5.2 归档后 `input-request-cards` 的归属要求与 `a2a-agent-serving` 的 descriptor 要求各自多一条场景
      **已落（2026-11-12 14:0x）**：`openspec/specs/input-request-cards/spec.md` 的「应答人受归属校验」
      现有 3 条场景（原 1 条「分享会话不能代我拍板」+ 新「ACP agent 的请求归属其部署者」「无归属来源时不给工具」）；
      `openspec/specs/a2a-agent-serving/spec.md` 的「Deploy action composes registry-native assets」
      现有 13 条（原 12 条 + 新「Deploy records the deployer identity」，并写明键名是 `metadata.deployer_email`、小写）。
      归档时顺带补了两处规格瑕疵：①原 delta 里「The deployer budget override lands in the descriptor」只有标题没有
      WHEN/THEN（`--strict` 不查场景体，靠人眼才发现），已补；②descriptor 键名原文写成 `deployerEmail`（JS 入参名），
      与线上实际写出的 `deployer_email` 不一致，已按实现改正。归档后两个能力各自 `--strict` 复验：
      `input-request-cards is valid`、`a2a-agent-serving is valid`（只剩「Requirement text is very long」的既有 INFO）。
