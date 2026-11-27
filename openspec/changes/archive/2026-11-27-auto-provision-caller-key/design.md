# Design

## Context

见 proposal.md - Why。实现前要清楚的三件现状：

1. **两把键是两个域**：`wgk-`（`facet connect` 铸，授权访问谦面 MCP/工具面）与 `sk-`（sub2api/萬星词元，
   付客户自己的模型调用）。代码里已经分开（`facet.js:984` 明确「`sk-` 是 sub2api 键，属 prefs 域」；
   `prefs` 子命令已消费 `sk-`）。本 change 补的是「检测 + 获取」这一段，不改这两个域本身。
2. **sub2api 已有客户级铸键 API**：`POST /api/v1/keys`（`sub2api/backend/internal/server/routes/user.go`
   的 authenticated group）。服务端已有 OIDC/设备授权（`pendingauthsession`）。
3. **`facet connect` 已有「浏览器授权 → CLI 收令牌」范式**，本 change 复用它，不发明新流。

## Goals / Non-Goals

**Goals:**
- 装完就能知道缺哪把键、一步补。
- 一步铸一把**归属客户自己**的 `sk-` 键，计入他自己的余额。
- 写完让 agent 真跑一个回合（消费证据，不是配置存在）。

**Non-Goals:**
- 不做计费/套餐/充值。不复刻 sub2api 控制台 UI。不改 `wgk-` 的铸造逻辑。

## Decisions

### D1：新子命令 `facet key`（而非塞进 connect）

`connect` 管 `wgk-`（工具面）；词元键属另一个域。新增 `facet key provision|status`，保持两域命令分开，
与代码里既有的域划分一致。

**备选**：塞进 `connect --llm`——否决，会让「工具面授权」命令承担模型计费语义，违背 spec「两域互不冒充」。

### D2：服务端凭什么替客户铸键——客户 OAuth，不共享 admin token

客户在设备授权流里登录 **他自己的** sub2api 账号，服务端以**他的**身份调 `POST /api/v1/keys`。
`SUB2API_ADMIN_*` 只用于平台运维，MUST NOT 用来替客户铸键（那会把费用落到平台账号）。

**备选**：后端用服务账号代铸 + 映射——否决，除非能在铸键瞬间证明「扣的是客户余额」，否则违反 spec。
若必须代铸，须走 sub2api 的「指定 owner」能力 + 审计，作为实施时先确认的点。

### D3：写 harness 配置按目标分派，完成判据是真跑回合

复用 `facet-cli` 已有的 `SKILLS_SUBDIR`/`MCP_TARGETS` 目标表，为每家加 LLM 配置位置（`ANTHROPIC_BASE_URL`/
`OPENAI_BASE_URL` + key 的 env 或原生文件）。写入后**触发一次最小回合**，模型回内容才算完成。

**备选**：只写配置不验证——否决，正是 `harness-delivery-matrix` 反复踩的「配置存在≠能力成立」。

### D4：检测在 install 末尾，非阻塞、显式

`install` 末尾读本地凭据状态（`~/.facet/credentials.json`、`FACET_LLM_KEY`、各 harness 配置），
缺则打印指引，不打断安装（技能已落盘是有价值的）。

## Risks / Trade-offs

- **凭据是客户钱包** → 落盘 0600、不进日志/git；铸键留审计。
- **设备授权流在 CLI 里体验** → 复用 `connect` 已验证的「开浏览器 → 回填」；
  无浏览器（headless/CI）时给 `--key sk-…` 手动兜底。
- **不同 harness 的 LLM 配置位置各异** → 先做已验证的三家（claude/codex/gemini），其余如实「未支持」。
- **sub2api 铸键 API 的鉴权面** → 实施第一步先读 `routes/user.go` 确认客户 token 能否自铸；
  不能则退回 D2 的代铸+指定 owner（需审计）。

## Migration Plan

- 纯增量：新子命令 + install 末尾加一步检测；不改现有 `connect`/`prefs` 行为。回滚=删新子命令与那步检测。
- 上线顺序：先在 facet CLI 做检测 + 提示（不铸键也能用），再接通设备授权铸键，最后加真跑回合验证。

## Open Questions

- sub2api 是否支持「客户身份 token 调 POST /api/v1/keys 铸自己的键」，还是只有 admin 能铸？实施时读
  `routes/user.go` 与 `api_key_handler.go::Create` 定；若要代铸，明确「指定 owner」参数与审计落点。
## 2026-11-27 定案（实施记录）

### D2 定案：客户自己铸，不代铸

**依据（读码）**：`sub2api/.../routes/user.go:83-92` 的 `/keys` 挂在 `authenticated` 组
（jwtAuth + 用户守卫 + 按用户限流 + 审计），`keys.POST("", h.APIKey.Create)` 是**用户级**路由；
`handler/api_key_handler.go:306-326` 的 `Create` 从登录身份取 owner、**不接收 owner 参数**——
键必然归调用者；admin 的 `/admin/users/:id/api-keys` 是**读**接口。
⇒ Open Questions 的「代铸 + 指定 owner」分支**不必走**。代价：客户登录一次 sub2api（浏览器授权）。

### 检测先上线（2.1/2.2 已完成，不改快照写入语义）

`facet install` 末尾调用 `detectCredentials(target)`（纯离线：env → harness 配置文件）+
`printCredentialGuidance()`，两域分开打印缺失项与补的命令；`facet self-test` 三态断言（假 HOME）。
install 不铸键、不发网络请求——浇筑是用户显式动作（3.x）。
`facet key provision` 未落地：指引指向它，命令未就绪时用户得到「未知命令」，如实半成品而非假绿。

### 2026-11-27 3.x 实施补记：登录流而非设备授权流；写入与验收

**sub2api 没有 RFC 8628 设备授权端点**（grep `backend/internal` 无 `device_authorization_endpoint`/
`verification_uri`/`user_code`；`/.well-known/oauth-authorization-server` 只在 MCP 资源上，且返回
"MCP is disabled"）。所以 D2 里「复用 connect 的设备流登录 sub2api」不成立。可行的「登录流」是
`POST /api/v1/auth/login {email,password}` 取 JWT，再 `POST /api/v1/keys`——实测：新注册账号
login→mint 得到 `sk-…`（owner=登录者），topup 后 `deepseek-v4-pro` 真回内容。`facet key provision`
实现为「登录流 + `--key` headless 兜底」，与 spec 的「设备授权/登录流」措辞一致。

**新客户默认组是 `dev-sandbox`（composite）**：mint 后若无组 → `INSUFFICIENT_BALANCE`；
`dev-sandbox` 同时服务 OpenAI-wire（`/v1/chat/completions`）与 Anthropic-wire（`/v1/messages`），
所以一条 `deepseek-v4-pro` 的回合在默认组即可跑通。

**写入位置与 4.2 验收**：claude-code 读 `~/.claude/settings.json` 的 `env.*`（**真跑回合已证**：
写入后 `claude -p` 回 `FACET_KEY_OK`）；gemini 从 `GEMINI_API_KEY` env 读键、`settings.json` 只选 auth 方法；
codex 走 `[model_providers.*]` + `OPENAI_API_KEY` env。故 claude 的回合探针**清空 env 只靠文件**（写错位置
即失败，已证负例「Not logged in」）；gemini/codex 的回合探针按各自真实读取位置供键。三者共用同一诚实阶梯
（二进制缺失→未验证、真回标记→OK、跑了无标记→FAIL），即 4.3 要求的 rig 消费探针口径。

**已知交付态（诚实）**：claude-code 端到端绿；gemini 本机因 `gemini-aistudio` 组无可用上游账号而
回 503（部署缺口，不是代码）；codex 本机二进制 ENOENT（homebrew 包坏）。二者探针如实报未完成，不假绿。
