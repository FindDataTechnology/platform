# Delta for wanxing-catalog-browse-evidence

## Purpose

锁定 wanxing 蓝图 `us-wx-catalog-browse`（目录里查得到服务，含定价与调用方式）两条验收场景的证据口径：`vaas-wanxing` MCP 的 `models_voices` 返回可用语音模型列表（含模型标识、音色标识与定价）；目录面 `wanxing.finddatatech.cloud` 的公开目录按类别可筛、每条可展开看调用方式。证据以兄弟仓 `fd-caas`（VAAS MCP 服务）与 `fd-wanxing`（wanxing-facade 公开目录）的真跑探针及 `scripts/test-wanxing-runtime-stories.mjs` 的 `acc-wx-1` / `acc-wx-2` 判据为准，并完成 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: models_voices 返回的语音模型列表逐条含模型标识、音色标识与定价
`us-wx-catalog-browse.acc-wx-1` 的判据 SHALL 真跑兄弟仓 `fd-caas` 的 `mcp-server`（真实 VAAS MCP 应用，`models_voices` 注册在工具清单）：用 fastmcp 真实客户端（in-memory MCP 协议，不触网）调用 `models_voices`，真读 `generators/voices_manifest.json` 并合 `lane_health`。返回的每个模型行 MUST 有非空模型标识 `public_model` 与定价说明 `price_note`，至少一个模型带非空音色列表且每个音色 MUST 有非空 `voices[].id`（即验收口径的 model_id / voice_id / pricing 三字段）。

#### Scenario: 调 models_voices 返回带 model_id/voice_id/pricing 的模型列表
- **GIVEN** 兄弟仓 `fd-caas` 的 VAAS MCP 服务实现（`mcp-server`）
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-catalog-browse --scenario acc-wx-1`
- **THEN** 退出 0：工具清单含 `models_voices`，调用不报错；返回 ≥1 个 provider、≥1 个模型、≥1 个带 `voice_id` 的音色，每个模型有 `model_id(public_model)` 与 `pricing(price_note)`

### Requirement: 公开目录按类别可筛，每条服务可展开看调用方式
`us-wx-catalog-browse.acc-wx-2` 的判据 SHALL 真跑兄弟仓 `fd-wanxing` 的 `createA2aFace` 公开目录（真实 Express 应用 + 真实 SQLite 账本，回环 127.0.0.1，不触网）：验证 facets 类别汇总、`?category=` 服务端过滤、按 `slug` 展开详情与 agent-card 调用入口，以及目录页类别 chips 与详情页「A2A 调用」表面（详见场景）。

#### Scenario: 按类别筛选服务，每条展开可见调用方式
- **GIVEN** 公开目录中 `模型` / `语音` / `生成` 三类各一条在役服务
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-catalog-browse --scenario acc-wx-2`
- **THEN** 退出 0：facets.categories 为 `{模型:1, 语音:1, 生成:1}`；`?category=模型` / `语音` / `生成` 各只命中对应服务、未知类别 0 条且 facets 保持全量 3 类；每条按 slug 展开返回详情行且 agent-card `url` 指向 `/api/wanxing/v1/a2a/<slug>`；目录页/详情页视图源码含类别筛选与 A2A 调用样例表面

### Requirement: 探针缺失兄弟仓或断言失败时具名报红，不得静态放绿
`scripts/test-wanxing-runtime-stories.mjs` SHALL 定位兄弟仓 `fd-caas`（`FD_CAAS_ROOT` 可覆盖并扫描 `git worktree list`，要求 `generate.py` 与 `voices_manifest.json`）与 `fd-wanxing`（`feature: "catalog-browse"` 校验 `createA2aFace` + `facets` + `q.category` 与两个视图文件，无可运行检出时临时检出钉住提交 `d88d9f9` 复用 `node_modules`）；找不到实现/依赖或任一真跑断言失败 MUST 以非零退出并输出具名 `fail`，不得 skip 或用静态文件锚放绿。

#### Scenario: 缺实现或缺依赖时报红
- **WHEN** 在无 `fd-caas` / `fd-wanxing` 实现对依赖的环境运行上述场景命令
- **THEN** 命令非零退出并输出 `fail us-wx-catalog-browse.acc-wx-1`/`acc-wx-2` 及缺失原因

### Requirement: 声明与蓝图双侧登记
`product-blueprints/wanxing.yaml` 的 `us-wx-catalog-browse` 的 `links.changes` MUST 含 `wanxing-catalog-browse-evidence`，且故事 status MUST 保持 ready（不手改 verified）。

#### Scenario: 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs wanxing-catalog-browse-evidence`
- **THEN** 2 条 dotted 场景声明 valid