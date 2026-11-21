# 验收证据 — facet-owns-its-fleets

## CI 实跑（2026-11-21，公开仓 FindDataTechnology/platform 分支 `ci-fleets`）

- 快照对应私仓 `feat/facet-fleets`（HEAD `f2b3e6113`），CI run **44795226832**（v3）。
- 跑法：`make-public-snapshot.mjs` 出快照（禁品 + gitleaks clean）→ 推临时分支 `ci-fleets`
  → `gh workflow run ci.yml --ref ci-fleets`。

### 本 change 的用例：CI 实跑逐条通过

数据层 `scripts/test-facet-fleets.mjs`：
```
✔ 1.1 createFleetDatabase creates a fleet/member/edge store (WAL + camelCase API)
✔ 1.2 fleets carry an origin column and members a harness column
✔ 2.2 read face: anon 401, owner reads own list, by-slug share gated
✔ 2.3 PATCH fleet: success, platform-origin 409, anonymous 401
✔ 2.3 PATCH member: success, platform-origin 409, anonymous 401
✔ 2.3 answer a decision: success, platform-origin 409, anonymous 401
✔ 2.4 console view model: executor null and no running status for a fresh fleet
```
前端契约 `scripts/test-facet-fleets-frontend.mjs`（grep 级，抗压缩）：
```
✔ 3.1 TeamConsoleView points at the facet's own by-slug console, not the proxy
✔ 4.1 StudioView does not auto-open the run domain on cast
✔ 4.3 App.tsx registers a signed-in fleets view and nav entry
✔ PLATFORM_INTERNAL_URL is absent from the whole fleet plane
```

### CI 抓出并修掉的两个真红（本 change 引入，已修）

1. **`test-facet-image-files`**：`facet/fleets-db.js` / `facet/fleets-routes.js` 被
   `facet/index.js` import，但未进 Dockerfile 的 facet COPY 行 → **facet 角色镜像会
   ERR_MODULE_NOT_FOUND 崩溃循环，而 platform 角色 smoke 门抓不到**（这正是该门存在的理由）。
   修：两个文件加进 Dockerfile:292 的 COPY 行。v3 该文件已不在失败集。
2. **`test-facet-shell-labels`**：新增的 `fleets` 标签未进「zh-CN 决定集」断言。
   修：`ZH_ENTRIES` 增 `fleets:"我的团队"`。v3 该文件已不在失败集。

### 残余红：全是基线已有的，本 change 零新增

v3 失败测试文件 12 个，全部包含在基线 `main@527042d12`（run 44777990658）的 14 个之内；
v3 比基线少的 2 个（`test-knowledge-profile-noop` / `test-pack-memory-noop`）是分到别的
shard 而通过，非本 change 修复。lint 错误列表里已无任何 facet/fleets 文件。

## 真机项（未做，需上产 facet）

5.1 停壹座独立性实证、5.2「只管不跑」进程实证、5.3 真机全流程——都要 facet 进程部署新镜像后
才能做。facet 生产跑 `ccr.../law-bench/platform:sha-31d0cb4` + `node facet/index.js`
（与 platform 同镜像、不同 tag），上产需合 main 后单独滚 facet.yaml 的 tag。

## 上产与真机实证（2026-11-21）

- 出片：快照 `19fc6a8`（baseCommit=main `2865c1c7`，含 facet/fleets-*.js + Dockerfile COPY 修复），
  image run 44803222439 success；relay OK；ccr digest `sha256:ff5e1aa6…`（skopeo 实证）。
- 滚片：platform-core 四份 + facet 同到 `sha-19fc6a8`（deploy 仓 commit 11a19c43 / e15a3276）。
  ArgoCD Synced，platform 与 facet 均 rollout 成功（facet 有一次 Pending，是 hostPath 钉节点调度
  延迟，非崩溃，重试后 1/1 Running）。

### 5.1 独立性（真机）：/api/fleets 是谦面自己的路由，不依赖壹座
```
/app/facet/fleets-db.js, /app/facet/fleets-routes.js 都在镜像里（in-pod ls 实证）
anon GET /api/fleets → 401（是挂上的路由在要身份，不是 404/501）
/data/facet/fleets.db (+ -wal/-shm) 已在 facet 进程侧创建 —— 谦面自持库落盘
```
路由存在 + 本侧库落盘，证明舰队面在本进程内闭环，未代理到任何其他进程。

### 5.2 只管不跑（真机）：facet 进程不派发回合
```
facet pod /proc 扫描：无 dsh / agent-runner / server.js 子进程
```
舰队面只有组织读写；facet 进程不持有、不启动任何执行体。

### 5.3 真机全流程走查：部分
facet 侧 `/api/fleets` 已通（401/落库），FleetsView 前端随镜像构建进 web/dist。
完整交互走查（登录→创作→铸造→本域建队→管理）需浏览器会话，留给联调；本轮证明的是
后端路由闭环 + 前端已打包，不宣称 UI 全流程点过。
