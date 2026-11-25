# Proposal

## Why

今天客户要用谦面的功能集，要**手动搞两把不同的钥匙**，且没有任何一步能自动：

- `facet connect` 铸 `wgk-` 调用键（授权访问谦面 MCP/工具面）——要开浏览器去 registry 控制台点了复制回来。
- `facet prefs` / 跑 agent 用 `sk-` 萬星词元键（付客户自己的模型调用费）——要去 `router.finddatatech.cloud` 登录、新建、复制。
- 编辑器里装完技能、MCP 指向了端点，**模型调用那一侧还是空的**——客户得自己意识到「还得有一把 LLM 键」。

用户原话：「谦面应该要可以解决 key 的问题吧，就是能够自动检测，帮客户用萬星词元的 key」。
这是获客漏斗最陡的一段：`install` 装完即止，真正让它跑起来的那把 `sk-` 键全靠客户自己补。

## What Changes

- **`facet install` 末尾自动检测并预备调用键**：装完技能后，检测本地有没有可用凭据（`~/.facet/credentials.json`、`FACET_CALLER_KEY`、`FACET_LLM_KEY`），缺就引导一步拿到，而不是留给客户猜。
- **一键铸一把萬星词元 `sk-` 键**：把 `facet connect` 已有的「浏览器授权 → CLI 收短命令牌」模式复用到词元网关——客户用已有账号登一次，CLI 铸一把属于**他自己**的 `sk-` 键（计入他自己的词元余额），存本地 0600，并把该键写进编辑器/agent 的 LLM 配置（`ANTHROPIC_BASE_URL`/`OPENAI_BASE_URL` + key）。
- **如实区分两把键**：`wgk-`（工具面授权）与 `sk-`（模型调用付费）是不同域，CLI 输出与检测都分开说，不混为一谈。
- **缺失即显式，不静默**：装完若某把键缺，打印「缺哪把、用它做什么、跑哪个子命令补」，MUST NOT 让客户以为装完就能跑。

## Capabilities

### New Capabilities

- `facet-key-provisioning`: 谦面客户凭据的自动检测与预备——检测本地缺哪把键、用设备授权流一键铸萬星词元 `sk-` 键（计入客户自己的余额）、写进对应 harness 的 LLM 配置，并把「wgk- 工具键 / sk- 模型键」两域如实分开呈现。

### Modified Capabilities

- `facet-editor-cli`: `install` 完成时新增「凭据自检 + 引导」一步——装完不是终点，缺模型键要显式提示并给出一步补齐路径。

## Impact

- **代码**：`paas/facet/cli/facet.js`（新子命令 `facet key` 或扩 `connect`；`install` 末尾加检测）；
  `paas/facet/` 服务端（词元网关的 OIDC/设备授权桥——复用 sub2api 已有的 key-create API
  `POST /api/v1/keys`，见 `sub2api/backend/internal/server/routes/user.go`）。
- **依赖**：sub2api 的鉴权桥（`SUB2API_ADMIN_*` 已有；客户级 token 铸造需确认最小权限面，
  不能拿 admin token 替客户铸键——要么客户 OAuth 进 sub2api 自铸，要么后端做「代客户铸」的服务账号 + 审计）。
- **安全**：`sk-` 键是客户的钱包，落盘 0600、不进日志、不进 git；铸键必须记审计（谁、何时、哪个 group）。
- **验收**：一个没有 `sk-` 键的新用户，`facet install` 后跟着提示一步拿到键，编辑器里 agent 能真跑一个回合
  （不是「配置写对了」而是「模型真回了」——同 `harness-delivery-matrix` 的消费证据口径）。
- **非目标**：不在本 change 做计费/套餐；不做「替客户充值」；不复刻 sub2api 控制台 UI。