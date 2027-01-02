# ability-cloud-split Specification

## Purpose
云端能力托管的前提是分层干净：ability 的规范层（`ability/1` 清单）与实现层（provider / runtime / 镜像）可分别发布；平台镜像是可再生产物，只留薄控制面；harness 是 `harness/1` 声明式制品，按会话以 ACP 拉起、用完销毁，warm 池是可缩到 0 的缓存而不是常驻占位。

## Requirements

### Requirement: 浏览器控制是 ability，浏览器引擎是 provider

浏览器控制 SHALL 以 `ability/1` 清单（`abilities/browser-control/ability.json`）存在于能力目录，声明三件 op：`judge`（steps → `pass|fail|unknown` + evidence）、`lease`（acquire → sessionId + cdpEndpoint）、`context`（owner 登录态按 owner 隔离复用）。浏览器引擎（`steel`、`cdp`，以及后续接入的 `playwright`）MUST 只是 provider 绑定（`providers` 列举），MUST NOT 以引擎名充当能力 id。`providers` 列举 SHALL 与 `facet/browser-domain/providers/` 下的真实实现文件一一对应；provider 不支持的调用 MUST 如实失败，MUST NOT 换成另一个 provider 假成功，`unknown` MUST NOT 被改写成 `pass`。

#### Scenario: 清单与 provider 目录一一对应

- **WHEN** 运行 `node --test abilities/browser-control.test.mjs`
- **THEN** 清单通过 `validateAbilityManifest` 与 `validateAbilityComposition`，`declared_surfaces` 为 `["contract"]`，`contract.ops` 恰为 `judge` / `lease` / `context` 三件，`providers` 列举与 `facet/browser-domain/providers/` 下实际文件（`cdp.js`、`steel.js`）逐一对应，多一个或少一个都判红

#### Scenario: 换 provider 不改能力契约

- **WHEN** 同一份 browser-control 清单分别以 `steel` 与 `cdp` 两个 provider 执行 `judge` 与 `lease` 调用
- **THEN** 调用的入参/出参形状不变（`{status, evidence}` 与 `{sessionId, cdpEndpoint}`），provider 只经 `providers` 声明内的名字选择，能力 id 与契约不随引擎改变

#### Scenario: 声明的 op 与既有调用面对得上

- **WHEN** 比对能力清单声明的 op 与 `facet/browser-domain/broker.js` 注册的 `/api/browser/*` 路由（run / acquire / release / live-view / evidence）
- **THEN** 三件 op 均能在既有实现里找到对应入口，不存在只在清单里声明、实现里没有的 op，也不存在未在契约里的新调用面

### Requirement: 平台镜像不烘 ability 运行时，尺寸是预算闸

线上 `platform` 镜像 SHALL 只包含平台薄控制面（网关、会话路由、静态资源）；浏览器运行时（Chromium / Playwright / `/opt/browser-mcp`）与 harness 运行时（`/opt/harness-acp`、`/opt/dsh`、`/opt/harness-acp-opencode`）MUST NOT 出现在 `platform` 镜像层清单里，它们各自有独立镜像（`docker/tool-browser.Dockerfile`、`docker/harness-runtime.Dockerfile`、`docker/harness-dsh.Dockerfile`）与独立摘要。`docker/image-budgets.json` 中 `platform-api` 的 350MB 预算 SHALL 在拆薄落地后由 `enforced:false` 收为 `enforced:true`，由 `scripts/image-size-budget.mjs` 给出红绿判定；未实测前 MUST NOT 把预算改成已达标。

#### Scenario: 拆薄前如实判红

- **WHEN** 用线上 `zhiyantai-platform:sha-38eb4f8`（压缩 1196.2MB，harness 运行时 ~426MB + 浏览器 ~406MB）与预算表比对
- **THEN** 预算检查如实判红并列出超出的层（`/opt/browser-mcp`、playwright 依赖、`/opt/harness-acp`、`/opt/dsh`、`/opt/harness-acp-opencode`），不得以 `enforced:false` 静默通过

#### Scenario: 拆薄后镜像层不含浏览器与 harness

- **WHEN** 检查拆薄后的 `platform` 镜像层清单
- **THEN** 镜像中不存在 Chromium/Playwright 相关路径与三个 harness 运行时目录；压缩体积 ≤350MB，预算闸 `enforced:true` 通过

#### Scenario: 能力升级不带动平台镜像

- **WHEN** 发布一个新版本 ability（如 browser-control@1.0.1）或切换 provider
- **THEN** `platform` 镜像无需重建、Pod 无需重启；能力版本线（注册表 version/digest）与镜像摘要线各自独立

### Requirement: harness 是声明式制品，按会话拉起、用完销毁

harness SHALL 以 `harness/1` 声明式制品描述（id、协议 `protocol`、镜像摘要 `imageDigest`、工具面 `toolSurface`、资源档 `resourceProfile`），缺任一字段 MUST 被拒绝。会话 SHALL 按需以 ACP 拉起 harness 实例，会话结束（release）后实例 MUST 被销毁。warm 池只是可缩到 0 的缓存：空闲超过阈值 SHALL 回收到 0；系统 MUST NOT 以「每个 harness 常驻一个槽位」作为默认形态。

#### Scenario: 制品缺字段被拒

- **WHEN** 校验一份缺少 `protocol`、`imageDigest`、`toolSurface` 或 `resourceProfile` 任一字段的 harness 制品
- **THEN** 校验失败并指出缺失字段；合法制品可按 id 解析到唯一运行时来源

#### Scenario: warm 池为 0 时会话仍能跑完并归零

- **WHEN** warm 池为空（0 槽），一个会话请求某 harness 并于随后结束
- **THEN** 会话期间存在该 harness 的一个实例、结束后实例被销毁，空闲期常驻实例数为 0，不因 harness 种类数常驻占位

#### Scenario: warm 池账与实例账对账一致

- **WHEN** warm 池启用（N 个空槽）且空闲超过阈值
- **THEN** warm 槽回收到 0；被会话认领的槽转化为该会话实例，释放后回池或销毁，池账与实例账对账一致
