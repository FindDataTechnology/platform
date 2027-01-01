---
stories: [us-pack-distribute-plan, us-pack-distribute-bundle, us-pack-distribute-iterate]
---

# pack-distribution-ability — pack.distribute 统一分发 Ability（第一版）

## Stories

- `us-pack-distribute-plan` — 从 pack manifest 生成 `pack-distribution-plan/1`：每个 target 带 mode/status/installCommand/artifactPath（`product-blueprints/pack-distribution.yaml`）
- `us-pack-distribute-bundle` — 生成可独立托管的静态分发包：`index.html`、`release.json`、`share-copy.md`、`targets/`、`qr.svg`、内嵌看板文件
- `us-pack-distribute-iterate` — 用蓝图、变更与验证绑定把第一版边界固定下来，后续自动适配器/遥测作为 draft 继续迭代

## 为什么

`facet install <packRef> --target workbuddy|codex|claude-code|...` 已经能把技能与 MCP 配置装进多个 Harness，`fd-pages` 也已经有静态托管/分享/二维码；但 pack 做好后仍缺一个统一出口：为每个目标手写安装说明、分享页和二维码，没有发布描述、适配器边界与可核对的 release 记录。这个变更补上 `pack.distribute` 第一版：**只读 manifest，生成确定性的静态分发包与逐目标步骤**，不重做安装/托管，不调用平台私有接口。

## 做什么

1. **纯构建内核 `lib/pack-distribute.js`**
   - `normalizePackManifest` / `parseDistributionTargets` / `buildDistributionPlan` / `buildPackDistributionBundle`
   - 目标登记表：`workbuddy`、`codex`、`claude-code`（semi-auto，复用 `facet install --write-mcp`）、`doubao`（manual，工作台配置包）、`wechat` / `feishu`（manual 分享）、`fd-pages`（semi-auto 托管）
   - `pack-distribution-plan/1`：pack 摘要、share（publicUrl/packUrl/qrPath）、targets（mode/status/installCommand/artifactPath/steps）、guardrails、artifacts（sha256）
   - `index.html`：移动端优先、自包含样式/脚本，含技能、看板、目标安装卡、分享二维码；`dashboard/<id>/...` 原样复制 manifest 内嵌看板（路径逃逸拒绝）
   - 公开链接缺省回退到 FACET 市场详情页；有 `--public-url` 时生成 `qr.svg` 并指向真实公开页
2. **CLI 入口 `facet distribute`**
   - `facet/cli/distribute-commands.mjs` + `facet/cli/facet.js` 早期拦截与 COMMANDS 登记
   - 支持 `--out`、`--pack-id`、`--targets`、`--base-url`、`--public-url`、`--now`、`--json`、`--dry-run`
   - 写盘输出目录，返回单行 JSON 摘要；错误结构化并区分退出码
3. **Ability manifest `abilities/pack-distribute/pack.distribute.json` + README**
   - 两张技能卡：`pack-distribute`（使用指引）、`pack-distribute-harness-targets`（目标边界与人工步骤）
   - `ability/1` 校验通过；contract 绑定两个测试文件
4. **蓝图与持续迭代文档**
   - `product-blueprints/pack-distribution.yaml`：3 条 ready 故事 + 1 条 draft（自动适配器/遥测）
   - `openspec/changes/pack-distribution-ability/`（本变更）
   - `docs/pack-distribution.md`：架构、目标适配器边界、数据契约、后续路线与验收
   - `verification/bindings/pack-distribution.yaml`：A1/A2 场景绑定真实测试
5. **测试与样板验收**
   - `lib/pack-distribute.test.mjs` + `facet/cli/distribute-commands.test.mjs`
   - 用真实 `fleet-packs/facet/model-training-workbench` 生成样板包，在 390px / 1440px 真实浏览器验无 console error、无横向溢出

## 不做什么

- 不重写 `facet install` 或 fd-pages；只复用并给出命令
- 不模拟点击 WorkBuddy / 豆包工作 / Codex / Claude 客户端，不保存凭据
- 不把 ready 写成 published；真实发布 URL 必须由平台或用户确认
- 不接自动遥测、短链归因、模型训练回流（draft 故事 `us-pack-distribute-adapters-telemetry` 后续迭代）
- 不迁移核心数据、RBAC、审计；不把豆包工作工作台配置包说成公网网页

## 验收

- `node --test lib/pack-distribute.test.mjs facet/cli/distribute-commands.test.mjs` 全绿
- `node facet/cli/facet.js ability validate --file abilities/pack-distribute/pack.distribute.json` 返回 valid
- `node scripts/check-product-blueprint.mjs --strict` 通过
- 真实样板生成产物含 `index.html`、`release.json`、`share-copy.md`、`targets/*`、`dashboard/model-flywheel-overview/...`，手机/桌面视口无横向溢出
