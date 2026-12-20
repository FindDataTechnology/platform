# Proposal

## Why

谦面（facet）到今天为止**没有自己的镜像内容**：`facet-image.yml` 只是把 platform 的同一张片
（同一个 `Dockerfile`、同样的 `/opt/dsh` + harness + chromium + 平台 SPA + agent-runner）
打个 `law-bench/facet:facet-<sha>` 的名字发布出去。代价是硬的：

- 线上（cheap-8，`facet-88558845-7xr4t`）压缩 **1.25GB**、展开约 **3.5GB**，其中
  `/app/facet` 只有 **16MB**，`/app/packs` 只有 **444KB**；
- facet 被 hostPath + hostNetwork 钉在 cheap-8，那台 30G 盘已用 25G（剩 5.5GB、82%），
  历史上 DiskPressure 第一个被驱逐的就是它（市场面 502 半小时）；
- 市场面的发布节奏被平台的负重绑死：滚 facet 要先拉一张 1.25GB 的片，还要在
  4GB 内存的构建机上跑一遍 dsh 矩阵安装。

用户 2026-12-20/21 两次明确：**facet 是独立 tag、独立内容；packs 是挂在它上面、和用户
绑定的数据，不该塞进镜像里。** 本次把这个边界落到构建上。

## What Changes

- 新增 `Dockerfile.facet`：只装 `facet/index.js` 的**本地导入闭包**（实测 339 文件：
  lib 116 / server 87 / facet 44 / 根 .js 33 / fd-payments 22 / packages 15 /
  gateway 14 / scripts 7 / services 1）+ root 生产依赖 + `facet/web/dist` +
  `site-plaza` 门厅静态物。明确**不装** `/opt/dsh`、`/opt/harness-acp`、
  `/opt/browser-mcp`（chromium）、平台 `web/dist`、`agent-runner`、`supervisor`、
  `bootstrap`、`dsh-matrix`、`electron`。
- `facet-image.yml` 改用 `Dockerfile.facet`，并加两道闸：
  1. **体积门** 1000MB（压缩）：超门=有人把平台负重塞回来了，红；
  2. **角色自证冒烟**：`/api/health` 必须返回 `service:"facet"`（platform 角色没有这条
     路由，跑错片子直接红），再敲一条真实读路由 `/api/packs` 防「导入闭包缺文件」。
- `scripts/check-facet-image-modules.mjs` 支持「整目录 COPY」的片子（闭包 ⊆ 目录即可），
  平台那份逐文件白名单的片子判据不变。
- 发布链补登记：`fd-infra-deploy/tools/relay/repos.conf` 增加 `law-bench/facet`
  （此前 ccr 侧根本没有这个仓，所以 facet 的独立 tag 永远到不了部署侧）。

## Capabilities

### New Capabilities

- `facet-image`：谦面服务镜像的边界——独立于 paas 片、只含 facet 导入闭包、体积门、
  角色自证、pack 数据不进镜像（走 `/data/facet` 挂载）、发布链与回滚面。

### Modified Capabilities

无（`facet-market` 的「facet workflow 覆盖 packages/facet-market」条款由本变更的
paths 过滤继续满足）。

## Impact

- 代码：`Dockerfile.facet`（新）、`.github/workflows/facet-image.yml`、
  `scripts/check-facet-image-modules.mjs`。
- 部署：`fd-infra-deploy/tools/relay/repos.conf`（新仓登记）、
  `all-services/prod/facet.yaml`（图落地后把 image 从 platform 片换成
  `law-bench/facet:facet-<sha>`；回滚=改回原行）。
- 运行时：facet pod 不再携带 dsh/harness/chromium，镜像体积与拉取时间显著下降；
  `/data/facet`（packs.db 59MB、tide.db 370MB）与 `/srv/facet-site` 的挂载面**不变**。
- 不做：不拆仓（facet 源码仍在 paas）；不改 packs 数据模型；本轮不动平台片
  （平台侧 facet 角色的减法另开 change，避免一次改两个出片链）。
