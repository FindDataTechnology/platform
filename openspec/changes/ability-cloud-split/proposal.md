---
lane: deep
stories:
  - us-ability-browser-control
  - us-ability-platform-image-split
  - us-wxr-harness-ephemeral-artifact
---

# Change: ability-cloud-split

## Why

云端能力托管是核心利润来源：用户把智能体托管到云端、调用云端 ability，整体更好用，也比在自己家里买一台电脑部署更划算。这条生意的前提是**分层干净**——ability 的规范层（`ability/1` 清单：契约 + op + 权限）与实现层（provider / runtime / 镜像）可分别发布；平台镜像是可再生产物，只留薄控制面，不把浏览器和 harness 运行时烘进同一层。

**现实红（2027-01-02 线上实证，cheap-4 节点 `ctr -n k8s.io images inspect`）**：

- `platform` 镜像 `zhiyantai-platform:sha-38eb4f8` 压缩 1196.2MB / 展开 ~3.5GB。层构成：浏览器 `/opt/browser-mcp` 288.4MB + `playwright install-deps chromium` 117.7MB + harness 运行时（`/opt/harness-acp` 173.5MB + `/opt/dsh` 148.4MB + `/opt/harness-acp-opencode` 104.5MB）+ `/app/node_modules` 205.2MB + …。**harness + 浏览器合计 ~833MB（约 70%）**。
- `facet` 镜像 `zhiyantai-facet:facet-dcec92b` 454MB，其中 `node_modules` 284.1MB 是主因；浏览器与 harness 不在内。
- cheap-8 磁盘 30G 已用 24G、出网 ~1.2MB/s：1.25GB 要拉约 13 分钟（用户实测「433MB 也不该这么慢」→ 实查为带宽 + 磁盘压力 + 镜像 GC 循环，另案诊断）。

**两条已确认但仓里没有对象承载的决定**：

1. **浏览器控制没有 ability**：线上 ability 目录 73 条里没有 browser；浏览器能力散在四处（`openspec/specs/browser-capability-domain` + `facet/browser-domain/broker.js`、`browser-lane-service` 侧车、`browser-use` 的 Playwright MCP、fd-prod 的 steel Deployment）。浏览器引擎（Chromium、steel、cdp、playwright）是 **provider**，浏览器控制才是 ability。
2. **harness 被写成「常驻槽位」**：`product-blueprints/wanxing-runtime.yaml` 的 `us-wxr-exec-plane-decouple` 写「会话按租约调度到按 harness 分类的常驻槽位」；而 `docs/agent-execution-plane-v2-benchmark.md` 已判定「每 harness 一个常驻 runner 会浪费巨大 → 每 harness warm pool + 会话认领 + 空闲即暂停」。用户 2027-01-02 拍板：harness 应像 ability 一样是**声明式制品**，按会话以 ACP 拉起、用完销毁，不占常驻槽位。

## Stories

- `us-ability-browser-control`：浏览器控制成为 `ability/1` 能力（judge / lease / context 三 op），浏览器引擎（steel / cdp / playwright）只是 provider 绑定；能力清单与 provider 目录一一对应。
- `us-ability-platform-image-split`：platform 镜像只留平台薄控制面，浏览器运行时与 harness 运行时拆到各自镜像、各自预算闸；平台镜像尺寸成为可回归的预算闸（`docker/image-budgets.json` platform-api ≤ 350MB）。
- `us-wxr-harness-ephemeral-artifact`：harness 是 `harness/1` 声明式制品（id、协议、镜像 digest、工具面、资源档）；会话按需以 ACP 拉起、会话结束即销毁；warm 池只是可缩到 0 的缓存，废掉「每 harness 常驻槽位」。

## Benchmark

- **frontier**：成熟平台把「能力」与「运行时」分层：能力目录只放契约/授权/计量（OpenAI Apps SDK、MCP registry、AWS Bedrock AgentCore 的 gateway 与 runtime 分离），运行时按需拉起（Lambda / Cloud Run / AgentCore Runtime 的会话级沙箱）；镜像走多阶段拆薄（distroless / 单二进制 + 独立 tool 镜像），浏览器与代码执行是独立服务/独立镜像而不是主控镜像的层。
- **gap**：本仓 platform 镜像 1196MB 里 70% 是 harness + 浏览器；浏览器控制不是 ability（73 条目录里没有它）；`us-wxr-exec-plane-decouple` 仍写「常驻 harness 槽位」与 v2 benchmark 相反；`docker/image-budgets.json` 的体积闸 `enforced:false`，没有把预算变成红绿判据。
- **lead_criterion**：① 能力目录里 `browser-control@1.0.0` 可解析，provider 换成 steel/cdp 不改能力契约；② 拆薄后 platform 镜像压缩 ≤350MB 且不含 Chromium/harness 运行时（预算闸 enforced）；③ harness 按会话拉起、会话结束实例数归零（warm 池可缩到 0），任意时刻不以 harness 种类数常驻占位。
- **milestone**：能力托管战役的 P0——先把「ability 是规范层、镜像是可再生产物」在浏览器与 harness 两处立成对象与闸门；计费/配额、跨 Hub 调度在下一 milestone。

## What Changes

- **`abilities/browser-control/ability.json`（新）**：`ability/1` 清单。contract 声明三件 op：`judge`（steps → pass|fail|unknown + evidence）、`lease`（acquire → sessionId + cdpEndpoint）、`context`（owner 登录态按 owner 隔离复用）；`providers` 列出 `steel` / `cdp`（与 `facet/browser-domain/providers/` 下的真实文件一一对应，`playwright` 作为 bundled MCP 形态留待接入）。实现仍落在 `facet/browser-domain/broker.js` 与既有 `/api/browser/*` 路由，不重写引擎。
- **`abilities/browser-control.test.mjs`（新）**：把清单接到真实数据上——`validateAbilityManifest` + `validateAbilityComposition` 通过、`declared_surfaces=["contract"]`、ops 恰为三件、providers 列举与 providers 目录实际文件一致、`/api/browser` 路由与声明的 op 对得上（缺一即红）。
- **镜像分层（任务化，P0 后续实现）**：platform 镜像去掉 `/opt/harness-acp`、`/opt/dsh`、`/opt/harness-acp-opencode`、`/opt/browser-mcp`、`playwright install-deps chromium`，改由 `docker/tool-browser.Dockerfile`、`docker/harness-runtime.Dockerfile`、`docker/harness-dsh.Dockerfile` 各自成像；`docker/image-budgets.json` 的 `platform-api` 预算 350MB 从 `enforced:false` 收为 enforced，`scripts/image-size-budget.mjs` 在 CI 里红绿判。
- **`harness/1` 声明式制品（任务化）**：`lib/harness-catalog.json` 的每个 harness 记录补成制品：`protocol`（acp 等）、`imageDigest`、`toolSurface`、`resourceProfile`；调度层按会话拉起 ACP 实例、release 即销毁；warm 池按 harness 分池但可缩到 0。
- **蓝图**：`product-blueprints/ability-layer.yaml` 增两条故事（`us-ability-browser-control`、`us-ability-platform-image-split`）；`product-blueprints/wanxing-runtime.yaml` 改 `us-wxr-exec-plane-decouple` 的「常驻槽位」措辞并增 `us-wxr-harness-ephemeral-artifact`。

## Capabilities

### New Capabilities

- `ability-cloud-split`：能力与运行时分层契约——browser-control 作为 ability/1 的 op 集合与 provider 绑定；platform 镜像不烘 browser/harness 运行时且受预算闸约束；harness 是 harness/1 声明式制品、按会话以 ACP 拉起并销毁、warm 池可缩到 0。

### Modified Capabilities

（无：本轮只立新对象与新闸；`execution-plane-decoupling` 的「常驻 ACP 进程内多会话」仍作为能力保留，不删旧判据。）

## Impact

- **新增文件**：`abilities/browser-control/ability.json`、`abilities/browser-control.test.mjs`、`openspec/changes/ability-cloud-split/*`。
- **修改文件**：`product-blueprints/ability-layer.yaml`（+2 故事，version 20→21）、`product-blueprints/wanxing-runtime.yaml`（+1 故事 + 措辞，version 16→17）。
- **未动**：`facet/browser-domain/*` 运行时代码、`facet/index.js` 接线、集群 Deployment（Dockerfile 与 fd-prod 改造在 tasks 里，需 CI 构建与实测后再动）。
- **依赖**：无新增 npm 依赖。

## Assumptions / Non-Goals

- **非目标**：不重写浏览器 broker；不把 `browser-control` 做成带 toolkit/components/dashboards 的完整 kit（`declared_surfaces` 只到 contract）；不在本轮改 Dockerfile 与线上 Deployment（P0 后续卡）；不做按次计费与配额（下一 milestone）。
- **前提**：线上能力目录重生成/发布走既有 `facet ability publish` 路径（本次只落仓内清单与校验，未推线上注册表）。
- **风险**：新增 manifest 会被 `loadAbilityManifests` 在 `abilities/**` 递归扫到，`validate-abilities` 的 abilities 计数会 +1；`scripts/check-product-blueprint.mjs --strict` 必须继续通过（已本地实测）。
