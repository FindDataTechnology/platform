# 谦面（facet）独立镜像说明

> 一句话：**facet 有自己的片子、自己的 tag、自己的体积门；packs 是挂在它上面的数据，
> 不进镜像。** 本文是这条边界的唯一说明，变更见 `openspec/changes/slim-facet-image/`。

## 1. 三件东西的关系

| 东西 | 是什么 | 在哪 |
| --- | --- | --- |
| `law-bench/platform:<sha>` | 壹座本体：dsh 矩阵、harness、chromium、平台 SPA、agent-runner | 平台 deployment |
| `law-bench/facet:facet-<sha>` | 谦面服务：`node facet/index.js` + 薄 SPA + 门厅静态物 | `fd-prod/facet` deployment |
| `/data/facet`（hostPath） | 市场数据：`packs.db`（253 packs / 1648 versions / 59MB）、`tide.db`（370MB）、`evidence` | cheap-8 `/opt/platform/facet` |

三者版本互不绑定：滚 facet 不动 platform，换 pack 数据不动镜像。

**tag 语义**（这条是这次纠正的核心）：facet 的片打在**自己的仓** `law-bench/facet`，
钉版本用不可变 `facet-<7位sha>`，`main` 只是浮动指针；部署清单钉死 `facet-<sha>`。
不要再出现「facet 是 platform 片的第二个入口」这种读法——那是历史上的实际状态，
不是设计。packs 更不是镜像内容：它按账户/组织绑在 `packs.db`，镜像只提供模板骨架。

## 2. 镜像里到底装了什么

由 `Dockerfile.facet` 构建，runtime 只有：

- `facet/index.js` 的**本地导入闭包**：339 文件 —— `lib` 116、`server` 87、`facet` 44、
  根 `.js` 33、`fd-payments` 22、`packages` 15、`gateway` 14、`scripts` 7、`services` 1；
- root 生产 `node_modules`（`--omit=dev`，原生插件在 builder 里编好）；
- `facet/web/dist`（薄 SPA，约 16MB）+ `site-plaza` 页面资产；
- `packs/` 模板骨架（六个目录，444KB，boot 刷新内置清单用）。

**不装**：`/opt/dsh`、`/opt/dsh-home`、`/opt/harness-acp`、`/opt/browser-mcp`（chromium）、
平台 `web/dist`、`agent-runner`、`supervisor`、`bootstrap`、`dsh-matrix`、`electron`。

### 为什么这条边界要写成闸门

2026-12-20 线上实测（cheap-8 `facet-88558845-7xr4t`，当时还是平台同片）：

| 口径 | 同片（现状） | facet 本体 |
| --- | --- | --- |
| 压缩体积 | 1.25GB（47 层） | — |
| 展开 rootfs | ≈3.5GB（`/opt` 2.5GB + `/app` 955MB） | `/app/facet` **16MB** |
| 用户 pack 数据 | `/data/facet/packs.db` **59MB**（挂载，非镜像） | 同 |

节点 30G 盘、已用 25G（剩 5.5GB / 82%），facet 被 hostPath + hostNetwork 钉死在这台机，
历史上 DiskPressure 第一个驱逐它。所以 `facet-image.yml` 里有**体积门 1000MB**：
超门不是优化建议，是「有人把平台负重塞回来」的告警。

## 3. 出片（CI）

```bash
# 触发：push main 且命中 paths（facet/** gateway/** server/** lib/** packages/**
#       fd-payments/** scripts/** site-plaza/** packs/** Dockerfile.facet …）
gh workflow run facet-image.yml --ref main    # 或直接推
gh run watch
```

### 特性分支怎么出验证片（别踩 2026-11-14 那条线）

`FindDataTechnology/platform` 是**公开镜像仓**，只收干净快照；把私有分支推上去
等于把 `AGENTS.md`、`openspec/`、运维文档一起公开（`docs/incident-2026-11-14-private-tree-pushed-to-public-mirror.md`）。
所以 `workflow_dispatch` 只能对**已经在 GitHub main 上的** ref 生效，特性分支要走：

1. 私有真源推 gitee 分支（`git push gitee feat/facet-own-image`，本地 lint hook 缺 biome 时
   `SKIP_LINT_HOOK=1`，CI 仍会跑 lint）；
2. 出片时用 `node scripts/make-public-snapshot.mjs --ref feat/facet-own-image` 生成过滤后的
   快照，再按 `docs/opensource-release.md` 推到 `scs001/platform-image-verify` 触发构建；
3. 或等分支合入 main，由 `push: branches:[main]` 自动出片。

⚠️ 私有账号池 2000 分钟/月，本片构建按平台片量级预留 ~40 分钟；出片前先确认本月份额。

三道闸（红则不出片）：

1. `check-facet-image-modules.mjs --dockerfile Dockerfile.facet`：闭包 ⊆ 镜像目录；
2. **体积门**：`docker image inspect -f '{{.Size}}'` ≤ 1000MB；
3. **角色自证**：容器起来后 `/api/health` 必须 `{"ok":true,"service":"facet"}`，
   且 `GET /api/packs` 不是 5xx（闭包缺文件会在这里炸）。

产物：`hkccr.ccs.tencentyun.com/law-bench/facet:main` + 不可变 `facet-<7位sha>`；
tcr-relay ≤5 分钟回灌 `ccr.ccs.tencentyun.com/law-bench/facet`。

## 4. 上线（GitOps）

```bash
# 1) ccr 硬门（没落地就 bump = 停机）
ssh cheap9 'source /etc/tcr-relay/env && skopeo inspect --creds "$TCR_USER:$TCR_PASS" \
  docker://ccr.ccs.tencentyun.com/law-bench/facet:facet-<sha>'

# 2) 改 fd-infra-deploy/all-services/prod/facet.yaml 的 image 行（注释写 sha+digest）
#    只 git add 这一行；push gitee main

# 3) ArgoCD 对齐
kubectl --context cheap -n argocd annotate application all-services-prod \
  argocd.argoproj.io/refresh=hard --overwrite
kubectl --context cheap -n fd-prod rollout status deploy/facet --timeout=420s
```

facet 是 `Recreate` + hostNetwork + hostPath：滚动窗口内市场面有秒级中断，属预期。

## 5. 回滚

一条 yaml：把 `facet.yaml` 的 image 改回**上一张片**（今天是
`law-bench/platform:<上一 sha>`，facet 角色靠 `command: node facet/index.js` 覆盖启动），
push + ArgoCD refresh。数据面（`/data/facet`、`/srv/facet-site`）两侧同构，不涉及迁移。

## 6. 和 packs 的关系（用户最常问的那句）

- **用户/租户的 pack**：在 `packs.db` 里，按账户/组织绑定；部署侧是 `/data/facet` 挂载，
  备份走 `facet-packs-backup`。**镜像换版本不影响它**。
- **镜像里的 `packs/`**：只是 `knowledge/memory/zhiyu` 的模板骨架（444KB），boot 时用来
  刷新内置清单；没有它镜像能起，但 surfaces 空（2026-12-10 静默回归过一次）。
- 因此「Facet 的镜像有多大」的正确读法：**facet 本体 16MB 量级 + node 运行时**；
  1.25GB 那个数是平台同片的，不是 facet 的。

## 7. 发布记录

| 日期 | tag | digest | 压缩体积 | 备注 |
| --- | --- | --- | --- | --- |
| 2026-12-21 | `facet-<sha>` | 待出片 | 待出片（门 ≤1000MB） | 首个独立瘦身片（本变更，代码在 `feat/facet-own-image`） |

### 本变更的实际进度（2026-12-21）

已完成：`Dockerfile.facet`、`facet-image.yml`（Dockerfile 切换 + paths 扩容 + 体积门 +
角色自证）、`check-facet-image-modules.mjs` 整目录 COPY 判据、OpenSpec 变更（validate 通过）、
本文档、`repos.conf` 登记 `law-bench/facet`。

未做（都在上面 §3/§4 的命令里）：首片出片与 ccr 硬门、`facet.yaml` 换镜像、线上验证、
回填本表。因此**线上此刻仍是 `law-bench/platform:sha-db66aff`**，facet 体积仍是平台片的
1.25GB —— 这一栏不改成实测数字就说明还没上线。

### 一个必须知道的坑：ccr 上已有的 `facet-*` 不是瘦身片

2026-12-21 把 `law-bench/facet` 登记进 relay 后，ccr 侧的 `law-bench/facet` 仓是**新开的**，
relay 正在把 hkccr 上的 43 个历史 `facet-*` / `main` 标签逐个回灌（每个约 1.25GB、30–45 秒）。
这批标签是当时 `facet-image.yml` 还用 `Dockerfile`（平台同片）时铸的，**内容就是 platform 片**，
只证明回灌通道通了，**不能拿去部署**。要认瘦身片，看两条：tag 时间晚于本变更合入，
且 `skopeo inspect` 的体积明显小于 1000MB。

## 8. 后续（不在本变更内）

- 平台片里的 facet 角色（那 40 项 COPY + 16MB SPA）可以再减一版——平台 deployment
  不再需要 `node facet/index.js`；单独开 change，避免一次改两个出片链。
- facet 源码拆仓（`facet-own-repo`）与本文无关：镜像构建仍从 paas 树取闭包。
