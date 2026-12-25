# 2026-12-24 特殊处置：Facet 级「一个 pack 多 dashboard / 多 toolkit」机制与 Tide 看板入口

## 为什么有这次处置

用户反馈两件事：

1. 之前在 Tide 看板里找不到此前做过的 dashboard；
2. 需要的是 **Facet 级通用机制**（不是给某个 pack 临时打补丁）：必须支持 **一个 pack 多个 dashboard、多个 toolkit**，因为后续很多 pack 都会用到。

原实现只有旧单数 `manifest.dashboard` 与包级 `mcpServers`：
- 一个 pack 只能带一块板，多块板无法分别命名、分别托管、分别发现；
- 岗位只能写 `resources.mcpServers`，无法把包级工具面拆成多个可复用的命名工具包；
- `#/tide` 与 `/tide` 并未接入新版 Facet SPA（`/tide` 落到 SPA 默认落地页），看起来像「没有 Tide 看板」；
- `derivePillars` 的看板派生只读旧 `console`，`AgentSpecSheet` 也不展示 `dashboards[]` / `toolkits[]`。

因此按用户授权走 **特殊处置（fix 车道直接落 main + paas-release 发布）**，先把机制做成 Facet 平台能力，再把参考团队包迁到新机制并补本说明。

## 机制（属于 Facet，不属于任何单个 pack）

### 1. 多 dashboard 声明与托管

`manifest.dashboards[]`（与旧 `dashboard` 并存，旧格式保持兼容）：

```json
"dashboards": [
  {
    "id": "fleet-overview",
    "entry": "web/index.html",
    "assetsDir": "web/",
    "title": "潮汐开发舰队",
    "height": 640,
    "files": { "web/index.html": "<html>…</html>" }
  }
]
```

- 每个入口有 URL-safe `id`（`[a-z0-9][a-z0-9._-]{0,63}`），每 pack 最多 8 块板（`DASHBOARD_LIMITS.maxDashboards`）。
- 校验共用 `lib/pack-dashboard-spec.js`：发布门、安装门、托管路由同源；资产仍随 `files` 声明进 manifest，无 URL/凭据注入面。
- 安装后资产落在 `<data>/pack-dashboards/<packId>/.dashboards/<id>/`（旧单板保持原路径）。
- 托管路由：`/api/pack-dashboard/<packId>/<dashboardId>/`；legacy 单板继续用裸 `/api/pack-dashboard/<packId>/`。响应带 `Content-Security-Policy: sandbox allow-scripts`。

### 2. 多 toolkit 声明与绑定

`manifest.toolkits[]` 是包内 MCP 引用的**命名视图**（只收窄、不引入新连接）：

```json
"toolkits": [
  {
    "id": "scout",
    "title": "侦察工具包",
    "description": "只读侦察",
    "mcpServers": [
      { "registryName": "fleet-architect", "allowTools": ["fleet_tree", "fleet_search"] },
      "facet-market-mcp"
    ]
  }
],
"agents": [
  { "id": "scout", "resources": { "toolkits": ["scout"] } }
]
```

- 校验共用 `lib/pack-toolkit-spec.js`：`id` 唯一、每个 `registryName` 必须已在包级 `mcpServers` 声明、`allowTools` 只能相对包级收窄。
- 岗位通过 `resources.toolkits` 绑定；`deriveToolkit` 记录 `roles[].toolkits` / `roles[].narrowed`，有效工具面 = 工具包 ∩ 岗位 ∩ 包级限制（逐岗位 `effectiveMcpTools` 迁移前后一致）。
- 旧 `agents[].resources.mcpServers` 保持兼容；旧 pack 无 `toolkits` 时行为字节级不变。

### 3. Facet 读面与可见面

- `GET /api/dashboards`：内置 Facet 看板 + 所有已安装 pack 声明的 boards；每块板带 `packId`、`dashboardId`、`title`、`href`、`origin`。
- `GET /api/toolkits`：所有已安装 pack 的命名 toolkit 与绑定岗位。
- SPA：
  - `#/dashboards`：统一「看板」总览（DashboardHubView），按来源（Facet / 套装）与 pack 分组，打开即走托管路由；
  - `#/packs?view=mine`：我的套装页展示每个 pack 的「N 个看板」「N 个工具包」；
  - `AgentSpecSheet`：按 `dashboard.boards` 逐块列出入口，工具包段展示标题/描述/MCP server/绑定岗位（未绑定显示「尚未绑定岗位」）。
- 路由：`/dashboards` → 302 `/#/dashboards`；`/tide` → 302 `/#/tide`（保留查询串）。
- `facet/index.js` 启动时幂等 `db.initDb()`，修复 standalone facet 下 `/api/mypacks`、`/api/dashboards`、`/api/toolkits` 恒 `store_not_ready`、已装包看不到板/工具包的问题；初始化失败只告警并保留诚实 not-ready 态。
- Facet 核心没有任何按 pack 名硬编码的看板/工具包逻辑：新增带板/带工具包的 pack 只需安装，不需要改 Facet 代码或重新发版。

## Tide 看板现在在哪里

| 面 | 地址 | 说明 |
|---|---|---|
| Tide 人工看板 | `http://127.0.0.1:3155/#/tide`（或 `/tide`，302 到 hash） | 旧 `HumanBoardView` 的人工看板，含 attention / 故事全景 / 活动等视角；这次补回 `App.tsx` 的 `#/tide` 路由与「Tide 看板」标题 |
| 统一看板总览 | `http://127.0.0.1:3155/#/dashboards` | Facet 平台级 dashboard hub：列出所有已装 pack 的看板 |
| 潮汐开发舰队看板 | `/api/pack-dashboard/tide-coding-fleet/fleet-overview/`（hub 中点开） | `tide-coding-fleet` 的 `dashboards[0]`，标题「潮汐开发舰队」 |
| 我的套装 | `http://127.0.0.1:3155/#/packs?view=mine` | 按 pack 展示看板/工具包数量；点开看详情 |

之前「Tide 看板里没有」的根因：`#/tide` 与 `/tide` 在 SPA 视图路由中缺席，访问 `/tide` 落到默认落地页；同时旧的 pack 看板只有单数 section，hub 只认 `console` 派生，未展示 pack 自带码面看板。

## 参考包迁移结果（本次已落）

| pack | 位置 | 迁移内容 |
|---|---|---|
| `facet-steward-team` | `packs/facet-steward-team/manifest.json` | 新增命名工具包 `memory` / `library` / `zhiyu`；5 个岗位（steward/scout/planner/strategist/scribe）由 `resources.mcpServers` 改为 `resources.toolkits: ["memory","library","zhiyu"]`；逐岗位 `effectiveMcpTools` 不变 |
| `invest-team-forge` | `~/finddata/fleet-packs/invest/invest-team-forge/{template,manifest}.json` | 新增岗位工具包 `scout` / `design` / `decide` 与 3 个 agent 的 `resources.toolkits` 绑定；模板重铸 `cast --check` OK；`effectiveMcpTools` 不变 |
| `tide-coding-fleet` | `~/finddata/fleet-packs/tide/tide-coding-fleet/{template,manifest}.json` | 旧单数 `dashboard` → `dashboards: [{ id:"fleet-overview", entry:"web/index.html", assetsDir:"web/", title:"潮汐开发舰队", height:640, files:{…} }]`；模板重铸 `cast --check` OK |
| `cast_fleet_template.py` | `~/finddata/fleet-packs/tooling/cast_fleet_template.py` | 转发键表补 `dashboards` / `toolkits`，否则铸造丢声明 |
| `tide-coding-roles` | 未迁移（留痕） | 该仓当前 `cast.json` / `template.json` / `manifest.json` 被其它并发会话改脏，本任务未触碰；待其清理后按同一模式迁移 |

## 本地实测（2026-12-24，3155）

```bash
# 本地 facet 服务（launchd cloud.finddata.facet-broker，工作树 paas-tide-local-wt）
curl -s http://127.0.0.1:3155/api/dashboards | jq '.dashboards[] | {packId,dashboardId,title,href}'
# → tide-coding-fleet / fleet-overview / 潮汐开发舰队 / /api/pack-dashboard/tide-coding-fleet/fleet-overview/

curl -sI http://127.0.0.1:3155/api/pack-dashboard/tide-coding-fleet/fleet-overview/ | grep -i 'HTTP/\|content-security-policy'
# → 200；Content-Security-Policy: sandbox allow-scripts

curl -s http://127.0.0.1:3155/api/toolkits | jq '.toolkits[] | {packId,toolkitId,title}'
# → invest-team-forge: scout/design/decide；facet-steward-team: memory/library/zhiyu
# 岗位绑定关系看 /api/mypacks 的 toolkit.roles 或 #/packs?view=mine 详情
```

内置浏览器可见面验证：
- `#/dashboards` 显示「套装看板 → 潮汐开发舰队」，点开即舰队看板；
- `#/packs?view=mine` 中两个团队各显示「3 个工具包」；
- `#/tide` 显示 Tide 人工看板；`/tide` 302 到 `/#/tide`。

测试与构建（干净发布 worktree `paas-tide-release-pack-wt`，基于 `origin/main 29ba90421c`）：

```bash
node --test scripts/test-pack-pillars-unified.test.mjs scripts/test-pack-pillars.mjs \
  scripts/test-pack-pillars-type-mirror.mjs scripts/test-capability-layer.mjs \
  scripts/test-agent-spec-sheet.mjs lib/pack-dashboard-multi.test.mjs \
  lib/pack-toolkit-spec.test.mjs facet/dashboard-routes.test.mjs \
  facet/toolkit-routes.test.mjs facet/mypacks-routes.test.mjs \
  scripts/test-facet-shell-labels.mjs
# → 137 pass / 0 fail

cd facet/web && npm run build
# → ✓ built in 16.72s
```

## 发布与线上验证（2026-12-24 晚已完成）

按 paas-release 特殊流程完成：

- 平台源 `gitee/main e0dcdc5d73`（feature `ce2f679ae8` + docs `d1d23433e5` + Dockerfile 修复 `e0dcdc5d73`）；公开快照仓 `FindDataTechnology/platform` commit `4be1577`。
- `image` / `facet-image` / `image-build-check` GHA 全绿；ccr 实证：
  - `platform:sha-4be1577` digest `sha256:85b42f5147961ee16ed4eb93088d8fe7338db71bec3326147622b1920056c6a4`
  - `facet:facet-4be1577` digest `sha256:6186098a57f59a52aef95b46cb84352ecc727f74f938f75819c14c04dd41b021`
- `fd-infra-deploy` commit `18c9f6b8`（`platform.yaml` / `platform-demo.yaml` / `agent-runner-c.yaml` / `agent-runner-serving.yaml` + `facet.yaml`），已推 GitHub 并镜像到 gitee；ArgoCD `all-services-prod` hard refresh 对齐到 `18c9f6b8`，sync 成功。

线上实证（`kubectl --context cheap -n fd-prod`）：

```text
facet                  facet:facet-4be1577         READY 1/1  (pod facet-656bb7c546-q4zfl)
agent-runner-serving   platform:sha-4be1577        READY 1/1  (pod agent-runner-serving-58b84bf966-hfsfj)
```

- facet pod 内 `/app/facet/dashboard-routes.js`、`/app/facet/toolkit-routes.js`、`/app/facet/rbac-routes.js` 在位；
  `GET /tide` → `302 /#/tide`；模块探针返回内置看板「Facet 观测看板」「Tide 人工看板」；
  资产已包含 `DashboardHubView` / `/api/dashboards`。
- 公网验证：`https://facet.finddatatech.cloud/tide` → `302 /#/tide`；`/dashboards` → `302 /#/dashboards`。
- agent-runner-serving pod 内同样可见 `dashboard-routes.js` / `toolkit-routes.js` / `rbac-routes.js`。
- 遗留（发布前已存在，不是本次引入）：`platform` 与 `agent-runner-c` 旧 pod 因 `cheap-7 NotReady` 卡在 Terminating，deployment spec 已指向 `sha-4be1577`，新 pod 待节点恢复/旧 pod 清理后才创建；`platform-demo` 副本数原本为 0。

## 2026-12-26 跟进（cheap-7 恢复后）

- `cheap-7` 已恢复 `Ready`；`platform` 与 `agent-runner-c` 已由后续发布滚到 `platform:sha-a85f9d6`（各 `1/1`，pod 在 cheap-7 Running）。
- `facet` 已由后续发布滚到 `facet:facet-12e500f`（deployment `READY 1/1`，pod `facet-5f5c87c786-4k94t`，ArgoCD 对齐 `fd-infra-deploy 1618f9a9`）。
- 新 facet pod 内 `dashboard-routes.js` / `toolkit-routes.js` / `rbac-routes.js` 在位；`GET /tide` → `302 /#/tide`、`/dashboards` → `302 /#/dashboards`，公网同；`/api/dashboards` 未登录返回 `401`（路由在位、auth gate 正常）；前端资产包含 `DashboardHubView` / `/api/dashboards`。
- 注：ArgoCD 全局仍 `OutOfSync/Progressing` 来自历史 ConfigMap/PV 及其他非本机制资源（如 `image-keeper`、`fd-erp-vertical-api`）；关键四项 deployment 均已 `1/1` 对齐。

注：本次只改 Facet 平台机制与 pack 清单，不改 Tide 常规流程定义；Tide 值守/派发仍沿用既有约束（18 槽位并发等）。
