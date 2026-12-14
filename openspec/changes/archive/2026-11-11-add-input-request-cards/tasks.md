## 1. 数据与内核

- [x] 1.1 新增 `server/input-requests.js`：建 `input_requests` 表（`CREATE TABLE IF NOT EXISTS`，列见 design D3），验证=启动两次不报错且 `PRAGMA table_info(input_requests)` 列出全部列
- [x] 1.2 实现卡片声明校验（`type ∈ {form,confirm,choice}`、`fields[].kind` 封闭集合、`enum` 必带 options、`default` 策略必带默认值），验证=`scripts/test-input-request-lifecycle.mjs` 的「非法卡被拒」用例绿
- [x] 1.3 实现答案校验（必填、枚举取值、数字可解析），验证=同一脚本的「缺必填 / 越界枚举」用例逐项返回字段错误且行仍为 pending
- [x] 1.4 实现状态机与 first-wins（条件 UPDATE 受影响行数判定），验证=并发两条应答用例中后到者得 `already_answered` 且答案未被覆盖
- [x] 1.5 实现 TTL 守卫：到期按 `wait|default|abort|escalate` 收尾，验证=四策略矩阵用例各自落到期望终态，且 `wait` 不发生死行

## 2. 工具挂载

- [x] 2.1 新增 loopback 路由 `server/routes/input-requests.js`：`POST /api/input-requests`、`GET /api/input-requests/:id`、`GET /api/input-requests/:id/wait`（长轮询）、`POST /api/input-requests/:id/answer`、`POST /api/input-requests/:id/cancel`，验证=`scripts/test-input-request-host.mjs` 覆盖五条路径的状态码与错误码
- [x] 2.2 长轮询的续等与断线重读：`wait` 在未到期且无结果时返回 `{pending:true, nextLongPollAfter}`，shim 据此续等，验证=人为 45s 切断的用例仍最终拿到答案
- [x] 2.3 新增 `server/input-request-mcp.js` stdio shim（照 `server/actions-mcp.js` 的 env 与错误纪律：`INPUT_REQUEST_SESSION_ID` 优先 `DSH_SESSION_ID`、owner 邮箱由 profile 注入），验证=`node server/input-request-mcp.js` 起得来且 tools/list 只有 `request_input`
- [x] 2.4 在 `platform.bundle.json` 与 `mcp.json` 注册该 stdio server（避免出现 `actions` 那种双名双进程），验证=启动日志与 `extensionStore.listMcpServers()` 只有一个启用行
- [x] 2.5 在 `server.js` 挂 streamable-http 端点 `/api/mcp/input-request/mcp`（无状态、一次请求一 transport），验证=`scripts/test-input-request-http-mount.mjs` 用 MCP client 完成一次 tools/call 并拿到答案
- [x] 2.6 `agent-runner/manager.js` 在 `acpMcpServers(...)` 结果后追加平台自有 http 行并用 runner 令牌鉴权，验证=ACP spawn spec 含该行，且缺失 token/session 头时端点拒绝
- [x] 2.7 确认 ACP 路径不改 harness adapter：`acp.js` 的 `capabilities()` 保持 `asks:false`，验证=`npm run test:harness`（或等价套件）零 diff

## 3. 团队策略

- [x] 3.1 `server/routes/fleets-db.js` 以 `try/catch ALTER` 加 `fleets.input_policy` 与 `fleet_members.input_policy`（可空），验证=老库升级后两列为 NULL 且既有行不受影响
- [x] 3.2 实现逐字段合并的解析链 member → fleet → 系统默认，验证=`scripts/test-fleet-input-policy.mjs` 的「两层皆空」「岗位覆盖舰队」「部分字段继承」三用例绿
- [x] 3.3 每回合配额计数与超限拒绝，验证=超限用例返回指明上限的结构化错误且不落行
- [x] 3.4 `memberView` 附带策略摘要字段（只增不改），验证=既有 fleet 读面快照测试零 diff（除新增字段）

## 4. 面渲染

- [x] 4.1 新增 `web/src/components/InputRequestCard.tsx`：按 `fields[].kind` 渲染（text/multiline/number/date/enum/boolean/file），confirm/choice 走同一字段渲染器，验证=组件级用例覆盖七种 kind 与三个卡类型
- [x] 4.2 `web/src/components/ToolBlock.tsx` 增 `__request_input` 路由（suffix match，照 `__propose_action` 先例），验证=一条真实回合断言的 e2e 中卡片出现且提交后转只读摘要
- [x] 4.3 `packages/core` 增 `input_request` WS 事件与 `pendingInputRequests` 切片，断连/会话同步时按行水合，验证=两条浏览器上下文同时打开时都能看到同一张待答卡
- [x] 4.4 小程序 `InputRequestCard` 同构实现，验证=小程序构建通过且一套共享快照渲染一致
- [x] 4.5 bot 通道把 `fields` 摊成编号问题并复用既有答案拦截（含 `file` 退化为「请直接发送文件」），验证=`test-observe-tap-bot` 类套件新增用例绿
- [x] 4.6 `/fleets` 待办区新增「待填表」收件箱与计数位（与「待拍板」并列），验证=团队面读面返回该计数且切面可见

## 5. 回灌

- [x] 5.1 回合内等待：答案作为 tool result 返回原回合，验证=一条真实 LLM 回合在卡上作答后继续执行并完成
- [x] 5.2 回合已结束（A2A 超时 / 后台 / 用户先离开）：以系统消息注入新回合并携带请求标识（照 `routes/fleets.js:3059` 拍板送达），验证=注入用例产生新回合且答案形状与 5.1 逐字段一致
- [x] 5.3 `escalate` 写 `decision_items`（`source=input_request`）并回填 `escalated_decision_id`，拍板裁定后走既有送达链，验证=升级用例在拍板队列可见，裁定后会话收到答案

## 6. 验收

- [x] 6.1 `openspec validate add-input-request-cards --strict` 绿
- [ ] 6.2 无问询扩展的 harness（ACP）上完成一次真实输入请求，验证=真机日志显示工具挂起→作答→返回，全程无 `asks` 依赖
      **已证（2026-11-11，生产 sha-5bc47f8）**：镜像内 `/app/server/` 五个模块到位、内核模块 import 通过；
      `scripts/verify-inpod-input-request.mjs` 在跑着的 cell 上 PASS——`tools: request_input` →
      挂起 → 扫尾按 default 策略作答 → 工具结果 `{state:"answered", values}`（6s，与 5s 扫尾周期一致）。
      即：已部署链路的工具/行/策略/长轮询/回传全通，且**不经 userQuestions seam**。
      **已证之四（授权链路，`scripts/verify-inpod-input-request-authz.mjs`，同一生产镜像）**：
      以网关注入身份打同一个 cell——提卡 201 / 陌生人读 403 / 陌生人答 403 / 匿名走网关 401 /
      owner 答 200 answered / 二次作答 409 且答案未被覆盖。即 spec 的「应答人受归属校验」与
      「先答者生效」在生产上成立。（注：pod 内 loopback 无身份**读**会命中内部桥，属 cell 自己
      子进程的信任域，与 cron/actions 桥同一姿态；作答/取消对内部调用方明确 403。）
      **已证之五（浏览器冒烟，2026-11-11，生产 sha-d35b79b）**：`scripts/verify-live-input-request.mjs`
      全绿——`card is pending ✓` → `empty submit blocked by validation ✓` → `submitted 冒烟-…` →
      `request settled ✓` → `summary shows the answer ✓` → `不依赖 userQuestions seam ✓` →
      `PASS — fd-prod input-request round verified end to end`。即真实模型（deepseek-v4.1-flash）
      自己调 `mcp__input-request__request_input`、真实作答、真实回灌，全程不经 harness 的问询 seam。
      阻挡它的一次平台故障也定位并修掉了：平台把该模`contextWindow` 声明成 128000，而 cell 的标准
      聊天挂 720 个 MCP 工具（提示词 ≈15.9 万 token）⇒ dsh/pi-ai 的 `clampMaxTokensToContext` 把
      输出预算压到 128 个 token，回合只吐一小段推理就 `stopReason=length` 静默结束
      （实测真实窗口 ≥1,000,038 token，见 `fix(llm)` 提交 cc9fd6a96）。
      **已证之六（ACP 传输面，2026-11-11 深夜，生产镜像 sha-f34ed77 内，临时库不碰线上数据）**：
      在 pod 里直接 mount 生产镜像的 `server/input-request-http.js`，用真 MCP client 打
      `/api/mcp/input-request/mcp`——`无 owner → 400` / `错令牌 → 401` / `initialize → 200` /
      `tools/list = [request_input]` / `tools/call` 落行 `state=pending` → 由另一进程按 owner 作答 →
      工具返回 `{state:"answered", values:{who:"acp-proof"}}`，行落 `answer={"who":"acp-proof"}`。
      即 ACP 的 http 挂载（鉴权、工具面、建行、长轮询、回传）在产物里全通。
      **已补（2026-11-12，生产镜像 `sha-4091381`）**：(b) ACP 真机已跑通，`add-acp-input-request-owner`
      把上面那条「需 descriptor 增 deployer_email」落地（descriptor.deployer_email → 部署级兜底 → 空则不挂）。
      期间查出并修掉三层与卡片无关但会全哑的缺陷：① runner-c 的 ACP allowlist 从来没配（`e4ec129`）；
      ② `NO_PROXY` 漏集群内服务且 CIDR 写法不被 Node 认，导致 ACP 侧 http MCP 全部连接失败被丢弃
      （含 memory 挂载，GitOps `db20380`）；③ 适配器不应答 acp 的 `session/request_permission`，
      使得任何一个工具调用都挂死（paas `0983e85c2`）。
      真机实录：ACP 回合建行 `ir_1794461781307_19f50f13`（session=agent key）→ owner 作答
      `200 {"state":"answered"}` → 回合返回「用户回答：acp-round-answer」，全程不经 userQuestions seam。
- [x] 6.3 多实例水合：请求在实例 A 提出、实例 B 作答，验证=两端状态一致且只有一份答案
- [x] 6.4 回归：`test-user-questions-host.mjs`、action-gate 套件、fleet 核心套件零 diff

归档豁免：2026-11-19 6.2 要在**无问询扩展的 ACP harness** 上真机跑一次输入请求，本机没有那个 harness 的实例；软件侧已由既有 e2e 覆盖，缺的是真机那一跳。
