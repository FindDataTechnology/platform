# Tasks

## 1. 先读清 sub2api 铸键鉴权面（决定 D2 走哪条）

- [x] 1.1 读 `sub2api/backend/internal/server/routes/user.go` 与 `handler/api_key_handler.go::Create`，
  确认：客户身份 token 能否调 `POST /api/v1/keys` 铸**自己的**键；还是只有 admin 能铸、需「指定 owner」。
  **验证**：写清结论到本 change 的 design 补记；若只能代铸，列出「指定 owner」参数与审计落点。
  - **2026-11-27 已查明（读码，非实测）**：**客户能铸自己的键**，无需代铸。
    `backend/internal/server/routes/user.go:83-92` 把 `/keys` 挂在 `authenticated` 组下
    （`jwtAuth` + `BackendModeUserGuard` + 全局按用户限流 + 审计），`keys.POST("", h.APIKey.Create)`
    是用户级路由，**不是** `/admin/api-keys`；`handler/api_key_handler.go:306-326` 的
    `Create` 从 `middleware2.GetAuthSubjectFromContext(c)` 取当前登录用户作 owner，
    **不接收 owner 参数**——即键必然归调用者自己。admin 侧另有
    `/admin/users/:id/api-keys`（`admin.go:315`）是**读**接口。
    ⇒ 本 change 的 3.1 走「客户自己 OAuth 进 sub2api 铸键」是可行路径，D2 的「代铸 + 审计」
      分支不必走。仍待 1.2 用测试账号实调坐实（键落客户用量面板）。
- [x] 1.2 用测试账号实调一次：客户 token → `POST /api/v1/keys` → 得到的键在**客户**用量面板可见。
  **验证**：键归属账号 == 客户账号（不是平台账号），用量面板能查到它。
  - **2026-11-27 已实测（对生产 router 域，非模拟）**：注册探针账号 → `POST /api/v1/auth/login`
    取 JWT → `POST /api/v1/keys {name}` 返回 `{"user_id":165,"key":"sk-…"}`（owner 即登录者）；
    `GET /api/v1/keys` 在同一 JWT 下列出该键。键以 `x-api-key` 打 `/v1/models` 通过鉴权
    （`INVALID_API_KEY` 仅对伪造键出现），计费落到该用户余额（topup 后 `deepseek-v4-pro`
    真回内容）。⇒ 客户自铸、归客户、扣客户费，三件都坐实。无 captcha（测试部署 turnstile=off）。

## 2. facet CLI：凭据检测（不铸键也能先上线）—— **已完成（2026-11-27）**

- [x] 2.1 `facet install` 末尾加凭据自检：读 `~/.facet/credentials.json`、`FACET_LLM_KEY`、各 harness LLM 配置，
  按缺口打印「缺哪把、用途、补的命令」，两域分开说。
  **验证**：无 `sk-` 时装完打印模型键指引、无 `wgk-` 时打印工具键指引，二者不合并；已有键则不打扰。
  - **落地**：`facet/cli/facet.js` 的 `detectCredentials(target)`（纯离线：env → harness 配置文件，
    claude-code 读 `~/.claude/settings.json` 的 `env.ANTHROPIC_API_KEY`、codex 读
    `~/.codex/config.toml` 的 `api_key=`、gemini-cli 读 `~/.gemini/settings.json` 的 `apiKey`）+
    `printCredentialGuidance()`（两域分开打印，补的是 `facet connect` 与 `facet key provision`）。
    install 末尾调用。**不铸键**——铸键是 3.x 的独立显式步骤（不越权、不改快照写入语义）。
- [x] 2.2 加 `--self-test`：三种状态（都有 / 缺模型 / 缺工具）各断言输出正确。
  **验证**：`node --test` 或自检脚本三态全过。
  - **落地**：`facet --self-test` / `facet self-test`（假 FACET_HOME、不碰真 ~/.facet）三态 + 三条
    guidance 断言，`自检通过（6 项）`。另有 `scripts/test-facet-credential-selfcheck.mjs` 跑真 CLI
    做回归（2 例）。既有 `test-facet-cli-{update,publish,docs-facts}` 17 例仍绿。
  - ⚠ §3 的 `facet key provision`（真铸键）**未做**：它要 sub2api 设备授权桥 + 真端点，
    见 3.1。2.1 的指引已指向该命令，但命令未落地前它是「指引而非可用」——**这是如实的半成品**，
    不是假绿：用户跑到那一步会得到未知命令，不会以为已铸好。

## 3. facet key 子命令：登录流铸键（设备授权流在 sub2api 不存在，见 design 补记）

- [x] 3.1 新增 `facet key provision`：登录流（`POST /api/v1/auth/login` → `POST /api/v1/keys`）铸 `sk-` 键；
  存本地 0600；打印归属账号与用途；`--key sk-…` 作 headless 兜底。
  **验证**：测试账号跑通铸键，键落盘 0600，归属是客户账号；无浏览器时 `--key` 路径可用。
  - **落地**：`facet/cli/facet.js` 的 `keyProvision()`：`--email/--password`（或 `FACET_ROUTER_EMAIL/PASSWORD`）→
    `routerLogin` 取 JWT → 选组（缺省 `dev-sandbox`）→ `routerCreateKey` → `verifyLlmKey`（`/v1/models`）→
    存 `~/.facet/llm-key.json`（0600，独立于 wgk- 的 credentials.json）。**实测**：新注册客户 mint 得
    `sk-…`（owner=该用户 id），topup 后 `deepseek-v4-pro` 真回内容；文件 0600。`--key` headless 路径亦测过。
  - 未做「浏览器授权回填」UI：sub2api 无设备端点，登录流就是这里的最短真路径（design 已记）。
- [x] 3.2 `facet key status`：看本地键是否在、归属谁、是否有效（调一次轻量端点）。
  **验证**：有键显示归属与有效期；无效键报「已失效」并指路重铸。
  - **落地**：`keyStatus()`：有键打 `/v1/models`（200=有效，401=`INVALID_API_KEY`=失效），打印归属组/验证时间；
    无效即报「已失效」并指路 `facet key provision`。测试 `scripts/test-facet-key-provision.mjs`「status verifies」。
- [x] 3.3 域校验：用 `sk-` 当工具面键、`wgk-` 当模型键，各被拒并指路。
  **验证**：两条拒绝路径各一条测试。
  - **落地**：`assertDomain(key,"model")` 拒 `wgk-`（指 `facet connect`）与非 `sk-`（指应以 sk- 开头）。
    测试 `scripts/test-facet-key-provision.mjs`「domain guard」两条拒绝路径。

## 4. 写入 harness LLM 配置 + 真跑回合验证

- [x] 4.1 为 claude/codex/gemini 三家加 LLM 配置写入（env 或原生文件），按 `SKILLS_SUBDIR` 同一套目标表分派。
  **验证**：写完后 `ANTHROPIC_BASE_URL`/`OPENAI_BASE_URL` + key 落在该 harness 实读的位置。
  - **落地**：`writeLlmConfig(target)`：claude-code 写 `~/.claude/settings.json` 的 `env.ANTHROPIC_{BASE_URL,API_KEY,MODEL,*_DEFAULT_*}`；
    gemini-cli 写 `~/.gemini/settings.json`（apiKey/baseUrl/model）；codex 写 `~/.codex/config.toml` 的
    `[model_providers.facet]`（env_key 引用，密钥不进文件）。**实测**：claude 的 `settings.json.env` 确实被读
    （tap 抓包见 `x-api-key` 来自该文件）。
- [x] 4.2 写入后触发一次最小回合，模型真回内容才算完成；写错位置判未完成。
  **验证**：真回一个回合 → 绿；故意写进不读的位置 → 红并报「位置不被该 harness 读取」。
  - **落地**：`verifyHarnessRound(target)`：写完后真跑 `claude -p`（清空 ANTHROPIC_* env，只靠写入的文件）要求回
    `FACET_KEY_OK`。**正例**：真回标记 → 印「真回了一个回合」。**负例**：键只写进 claude 不读的文件
    （`settings-BOGUS.json`）→ `Not logged in`，判未完成。gemini/codex 按各自 env 读取位置供键，二进制缺失/无账号即如实
    报未完成（不假绿）。
- [x] 4.3 复用 rig 的消费探针口径（`fd-infra-deploy/tools/host/windows-rig/lanes/consumption-probe.mjs`）
  作为「端到端真跑」的验收脚本，避免另造一套。
  **验证**：同一 marker-flip 探针在 facet key 写完后能判 OK/present。
  - **落地**：`verifyHarnessRound` 沿用该探针的诚实阶梯（二进制缺失→未验证；跑通且见 marker→OK；跑了无 marker→FAIL；
    超时→UNKNOWN），marker-flip 负例已在上条证。未直接 import 该文件（它是 rig 侧 ESM 且带 Windows 分支），
    按其口径在 CLI 内实现同一判定，避免把 rig 依赖塞进已发布的 facet 包。

## 5. 收口

- [x] 5.1 更新 `facet help` 与新子命令文档；`facet-editor-cli` spec 的 install 段补「凭据自检」一句。
  **验证**：`facet help` 有 `key` 段；`openspec validate auto-provision-caller-key` 通过。
  - **落地**：USAGE 增 `key provision|status` 段与域说明；新增 `specs/facet-editor-cli/spec.md` MODIFIED delta
    （install 末尾凭据自检 + 两域分述）。`openspec validate` 通过；`facet help` 有 key 段。

## Workflow follow-up

- 实施后按 openspec-archive-change 归档；归档前确认 1.x 结论写回 design（D2 走哪条定案）。