# Design

## 上下文

- facet 进程 `node facet/index.js`，单角色、单端口（3200）。
- 它的相对 import 闭包横跨 `facet/ gateway/ server/ lib/ packages/ fd-payments/ scripts/`
  与根 `.js`；2026-12-21 实测 **339 个文件**（含 `services/search-relay/scoped-token.js`
  一个窄拷贝）。
- 平台片 `Dockerfile` 的负重：`/opt/dsh`（npm 矩阵，219MB 依赖 + 解包）、
  `/opt/harness-acp`（~80MB）、`/opt/browser-mcp`（chromium ~250MB + playwright 系统库）、
  `/app/web/dist`（平台 SPA）、`agent-runner`。facet 一条都不需要。

## 决策

### D1 镜像边界 = 导入闭包，不是「平台片减一点」

新 `Dockerfile.facet` 的 runtime 只 COPY：`node_modules`（root 生产依赖）、`facet/`、
`gateway/`、`server/`、`lib/`、`packages/`、`fd-payments/`、`scripts/`、
`services/search-relay/scoped-token.js`、`packs/`（模板骨架）、`site-plaza` 页面资产、
根 `*.js` 与运行时 JSON、`package.json`、`BUILD-INFO.json`。

判据是**闭包的目录集合**，所以闭包长大（比如 lib 新增一个目录 import）时不会静默漏文件：
`scripts/check-facet-image-modules.mjs --dockerfile Dockerfile.facet` 在出片前跑一遍。

### D2 整目录 COPY + 构建期裁剪，而不是逐文件白名单

平台片那条 40 项白名单已经漂移过（2026-11-21 `plaza-export-schedule.js` 漏了，
镜像构建绿、平台冒烟绿，facet Recreate 卷上去 0/1）。facet 片反过来做：builder 里
`rm -rf facet/cli facet/web/src facet/web/node_modules facet/web/public web electron resources`，
runtime 直接 `COPY /app/facet ./facet`。没有清单可漏；裁掉的都是构建输入或 npm 包源码。

### D3 体积门 1000MB

同片现状 1.25GB（压缩）/ ~3.5GB（展开）。去掉 dsh/harness/chromium/web-dist/agent-runner 后
预期落在 600-700MB 区间（root `node_modules` 884MB 展开是主要项）。门设在 1000MB：
留 40% 余量给正常增长，同时任何一次「顺手把平台负重带回来」都会红在 CI 而不是节点磁盘上。
超门不是「优化建议」，是边界被破坏。

### D4 pack 数据的边界

- **用户/租户的 pack 数据**：`/data/facet/packs.db`（59MB，253 packs / 1648 versions），
  hostPath 挂载，按用户绑定；SQLite 由迁移脚本管理，**永远不进镜像**。
- **`/app/packs`（444KB）**：`knowledge/memory/zhiyu` 等六个**模板骨架**，boot 时
  `refresh-builtin-pack-manifests-on-boot` 读它刷新内置清单；不带则镜像能起、但
  surfaces 空（2026-12-10 已经踩过一次静默回归）。它是代码资产，不是用户数据。

### D5 发布链与部署切换

```
push(main, paths) → GHA facet-image → hkccr law-bench/facet:main (+facet-<sha>)
                  → tcr-relay（repos.conf 已登记 law-bench/facet）→ ccr 广州
                  → GitOps: fd-infra-deploy all-services/prod/facet.yaml image 行
```

- **ccr 硬门**：`skopeo inspect --creds ... ccr.../law-bench/facet:facet-<sha>` 通过才改 yaml
  （relay 有 ≤5min 延迟；没落地就 bump = 停机）。
- **回滚**：把 `facet.yaml` 的 image 行改回 `law-bench/platform:<上一 sha>`（即今天线上那片），
  滚动一次即可；数据面（`/data/facet`、`/srv/facet-site`）两侧同构，不涉及迁移。
- 本变更**不**在 CI 里自动 bump GitOps：出片与上线分开（同平台线的纪律）。

### D6 风险

| 风险 | 处理 |
|---|---|
| 闭包缺文件，首请求 500 | 冒烟敲 `/api/packs` + 模块闸；真跑路径见 tasks 的验证项 |
| facet 某条路由偷偷依赖 dsh/chromium（如 studio 预览、hosted turn） | 冒烟覆盖 boot + 读面；上线后 24h 观察 `/api/health` 与 packs 5xx；必要回滚一条 yaml |
| relay 未登记，ccr 拉不到 | 本次一并登记 `law-bench/facet`，并用 `tools/check_relay_manifests.py` 核 |
| 体积门误杀（正常增长） | 超门先看 `docker history` 哪层涨的；确属业务增长再评审调门，不静默放宽 |
