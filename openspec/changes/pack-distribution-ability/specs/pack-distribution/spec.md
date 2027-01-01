# pack-distribution Specification

## Purpose

为 `pack.distribute` 第一版固定契约：从 pack manifest 生成确定性的分发计划与静态分发包，复用 `facet install` 与 `fd-pages`，诚实区分 ready 与 published，并提供蓝图/验证绑定供后续自动适配器与遥测迭代。

## ADDED Requirements

### Requirement: 分发计划 MUST 基于 manifest 且复用既有安装链路

`buildDistributionPlan()` MUST 输出 `pack-distribution-plan/1`，包含 pack 摘要、共享链接（publicUrl / packUrl / qrPath）、逐目标对象与护栏。每个目标 MUST 声明 `id`、`kind`、`mode`、`status`、`artifactPath`、`steps`；安装类目标（`workbuddy`、`codex`、`claude-code`）的 `installCommand` MUST 复用 `facet install <packId> --target <harness> --write-mcp`，不得另造一套安装器。

#### Scenario: A1 计划字段与安装命令可核对

- **WHEN** 对一个含 `name`/`version` 的 manifest 传入显式 `packId=pack-demo-123` 并构建 `workbuddy`、`doubao`、`fd-pages` 三个目标
- **THEN** 计划 schema 为 `pack-distribution-plan/1`，三个目标均带 `mode`/`status`/`artifactPath`；`workbuddy.installCommand` 为 `npx @finddatatechnology/facet install pack-demo-123 --target workbuddy --write-mcp`；`doubao` 是 `mode=manual` 且无安装命令；`fd-pages` 步骤包含 `fd-pages preflight`

#### Scenario: A2 未真实发布时禁止写成 published

- **WHEN** 构建计划后读取 `targets[].status` 与 `guardrails`
- **THEN** 所有目标 `status` 为 `ready`，不是 `published`；guardrails 明确不编造数据、不模拟点击、不保存凭据、不把核心数据迁出 FACET

### Requirement: 分发包 MUST 可独立打开、可复现且不逃逸输出目录

`buildPackDistributionBundle()` MUST 生成 `index.html`、`release.json`、`share-copy.md`、`targets/<target>.md` 与（有分享链接时）`qr.svg`，并把 manifest `dashboards[].files` 复制到 `dashboard/<id>/...`。静态页 MUST 自包含 CSS/JS、不发起外部网络请求；同一输入与 `--now` 的输出与文件指纹 MUST 一致；看板文件路径含 `..` 或绝对路径时 MUST 拒绝。

#### Scenario: A3 分发包内容与看板入口

- **WHEN** 用一个带技能、内嵌看板文件和 `--public-url` 的 manifest 构建分发包
- **THEN** 输出包含 `index.html`、`release.json`、`share-copy.md`、`qr.svg`、`targets/workbuddy.md`、`targets/doubao-workbench.md`、`targets/doubao/skills/<skill>/SKILL.md` 与 `dashboard/<id>/web/index.html`；`release.json` 的 `artifacts` 含各内容文件 sha256 且不含自身；`index.html` 引用内嵌二维码并展示目标卡片

#### Scenario: A4 真实浏览器手机/桌面视口验收

- **WHEN** 用 Playwright 以 390×844 与 1440×1000 打开由 `model-training-workbench` 生成的 `index.html`
- **THEN** `document.documentElement.scrollWidth <= clientWidth`，无 console error / pageerror，页面包含 pack 名称、安装命令、目标卡片、看板入口与二维码图片

### Requirement: CLI 与能力声明 MUST 可用且保持边界

`facet distribute` MUST 支持 `--out`、`--pack-id`、`--targets`、`--base-url`、`--public-url`、`--now`、`--json`、`--dry-run`；成功返回 0，参数/读取/构建失败返回非 0 并给出结构化错误。`abilities/pack-distribute/pack.distribute.json` MUST 通过 `ability/1` 校验，contract.verifiers 指向真实测试文件。

#### Scenario: A5 CLI 写盘与 dry-run

- **WHEN** 对测试 pack 运行 `facet distribute <packDir> --out <dir> --pack-id ... --json`
- **THEN** 退出码 0，输出单行 JSON 含 `outDir`/`files`/`targets`/`share`，磁盘存在 `index.html`、`qr.svg`、`release.json`；`--dry-run` 不创建输出目录；非法 `--public-url` 返回结构化错误

#### Scenario: A6 Ability 声明通过校验

- **WHEN** 运行 `node facet/cli/facet.js ability validate --file abilities/pack-distribute/pack.distribute.json`
- **THEN** 返回 `{"ok":true,"valid":true,"errors":[]}`

### Requirement: 蓝图、变更与验证绑定 MUST 可追溯

`product-blueprints/pack-distribution.yaml` MUST 含 ready 故事与后续 draft 故事；`openspec/changes/pack-distribution-ability/` MUST 记录 proposal/spec/tasks；`verification/bindings/pack-distribution.yaml` MUST 把 A1/A2 场景绑定到真实测试。

#### Scenario: A7 静态校验通过

- **WHEN** 运行 `node scripts/check-product-blueprint.mjs --strict`、OpenSpec 校验与 `node scripts/verification-chain.mjs --strict --no-run`
- **THEN** 新蓝图/变更通过校验，验证绑定包含 `us-pack-distribute-plan` 与 `us-pack-distribute-bundle` 的场景且指向存在的测试
