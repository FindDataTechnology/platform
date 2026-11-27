# Tasks

## 1. 先读清 sub2api 铸键鉴权面（决定 D2 走哪条）

- [ ] 1.1 读 `sub2api/backend/internal/server/routes/user.go` 与 `handler/api_key_handler.go::Create`，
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
- [ ] 1.2 用测试账号实调一次：客户 token → `POST /api/v1/keys` → 得到的键在**客户**用量面板可见。
  **验证**：键归属账号 == 客户账号（不是平台账号），用量面板能查到它。
  - **2026-11-27 判：本机做不了，且不再是阻塞项**。这需要一次真登录会话（真浏览器 OIDC 进 sub2api），
    而本机是测试机、sub2api 生产面要真浏览器。1.1 已证明路由归属正确、代码路径确定，
    这条是「实证」，不是「前提」——它不阻塞 §2（凭据检测已独立落地）。留给验收阶段与 3.1 一起做。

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

## 3. facet key 子命令：设备授权铸键

- [ ] 3.1 新增 `facet key provision`：复用 `connect` 的浏览器授权 → 回填范式，调 sub2api 铸 `sk-` 键；
  存本地 0600；打印归属账号与用途；`--key sk-…` 作 headless 兜底。
  **验证**：测试账号跑通铸键，键落盘 0600，归属是客户账号；无浏览器时 `--key` 路径可用。
- [ ] 3.2 `facet key status`：看本地键是否在、归属谁、是否有效（调一次轻量端点）。
  **验证**：有键显示归属与有效期；无效键报「已失效」并指路重铸。
- [ ] 3.3 域校验：用 `sk-` 当工具面键、`wgk-` 当模型键，各被拒并指路。
  **验证**：两条拒绝路径各一条测试。

## 4. 写入 harness LLM 配置 + 真跑回合验证

- [ ] 4.1 为 claude/codex/gemini 三家加 LLM 配置写入（env 或原生文件），按 `SKILLS_SUBDIR` 同一套目标表分派。
  **验证**：写完后 `ANTHROPIC_BASE_URL`/`OPENAI_BASE_URL` + key 落在该 harness 实读的位置。
- [ ] 4.2 写入后触发一次最小回合，模型真回内容才算完成；写错位置判未完成。
  **验证**：真回一个回合 → 绿；故意写进不读的位置 → 红并报「位置不被该 harness 读取」。
- [ ] 4.3 复用 rig 的消费探针口径（`fd-infra-deploy/tools/host/windows-rig/lanes/consumption-probe.mjs`）
  作为「端到端真跑」的验收脚本，避免另造一套。
  **验证**：同一 marker-flip 探针在 facet key 写完后能判 OK/present。

## 5. 收口

- [ ] 5.1 更新 `facet help` 与新子命令文档；`facet-editor-cli` spec 的 install 段补「凭据自检」一句。
  **验证**：`facet help` 有 `key` 段；`openspec validate auto-provision-caller-key` 通过。

## Workflow follow-up

- 实施后按 openspec-archive-change 归档；归档前确认 1.x 结论写回 design（D2 走哪条定案）。