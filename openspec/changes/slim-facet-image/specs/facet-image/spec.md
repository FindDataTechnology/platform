# facet-image Specification

## Purpose

谦面（facet）作为独立产品的服务镜像边界：镜像里装什么、不装什么，怎么发、怎么证明它
跑的是 facet 而不是平台，以及用户 pack 数据与镜像的关系。

## ADDED Requirements

### Requirement: The facet image is built from its own Dockerfile and carries only the facet reachable set

facet 服务镜像 SHALL 由 `Dockerfile.facet` 构建（不是平台 `Dockerfile`），runtime 层
MUST 只包含 `facet/index.js` 的相对 import 闭包所需的目录（`facet/ gateway/ server/
lib/ packages/ fd-payments/ scripts/`、根 `*.js` 与运行时 JSON、
`services/search-relay/scoped-token.js`）、root 生产 `node_modules`、`facet/web/dist`、
`site-plaza` 页面资产与 `packs/` 模板骨架。
它 MUST NOT 包含 `/opt/dsh`、`/opt/dsh-home`、`/opt/harness-acp`、`/opt/browser-mcp`、
平台 `web/dist`、`agent-runner`、`supervisor`、`bootstrap`、`dsh-matrix`、`electron`。

#### Scenario: image builds without the platform load

- **GIVEN** `Dockerfile.facet` 与仓库树
- **WHEN** 构建 `linux/amd64` 镜像
- **THEN** 产物中存在 `/app/facet/index.js`、`/app/facet/web/dist`、`/app/packs`
- **AND** 产物中不存在 `/opt/dsh`、`/opt/browser-mcp`、`/app/web/dist`、`/app/agent-runner`

#### Scenario: missing closure member is caught before boot

- **GIVEN** 一次改动让 `facet/index.js` 新增了对某模块的相对 import
- **WHEN** CI 跑 `node scripts/check-facet-image-modules.mjs --dockerfile Dockerfile.facet`
- **THEN** 只要该模块在当前镜像目录里（整目录 COPY 覆盖），判为 OK；若目录裁剪规则排除了它，判红并点名

### Requirement: The facet image has a size budget and a role self-check

facet 镜像 MUST 有压缩体积门（默认 1000MB）；超门 MUST 让出片红。
推送前 MUST 启动镜像并验证 `/api/health` 返回 `service:"facet"`——平台角色没有这条
路由，这是「跑错片子」的唯一硬判据。

#### Scenario: oversize image is rejected

- **GIVEN** 一次把 `/opt/browser-mcp` 带回 facet 片的改动
- **WHEN** CI 记录 `docker image inspect -f '{{.Size}}'`
- **THEN** 体积超过 `SIZE_BUDGET_MB`，job 红，镜像不推仓库

#### Scenario: platform image cannot masquerade as facet

- **GIVEN** 有人把 `DOCKERFILE` 改回平台片
- **WHEN** 冒烟访问 `/api/health`
- **THEN** 拿不到 `service:"facet"`，冒烟红

### Requirement: User pack data never enters the image

用户/租户绑定的 pack 数据 MUST 只存在于挂载的 `/data/facet`（`packs.db` 等）；
镜像里的 `packs/` 只允许是内置模板骨架（boot 刷新用），MUST NOT 携带任何用户数据。

#### Scenario: image contains no user packs db

- **GIVEN** 生产 pods 使用 hostPath `/opt/platform/facet`
- **WHEN** 检查镜像层
- **THEN** 不存在 `packs.db`；`/app/packs` 只有模板目录

### Requirement: The facet image is published to a registry the deployment can pull

facet 镜像 MUST 走 `GHA → hkccr → tcr-relay → ccr` 链路，且 `law-bench/facet`
MUST 登记在 `fd-infra-deploy/tools/relay/repos.conf`；GitOps MUST 在 ccr 硬门
（`skopeo inspect`）通过后才把 `facet.yaml` 的 image 指到新 tag。

#### Scenario: relay covers the facet repo

- **GIVEN** `repos.conf`
- **WHEN** 运行 `tools/check_relay_manifests.py`
- **THEN** `law-bench/facet` 在清单里（不再出现「新 tag 永远到不了 ccr」）
