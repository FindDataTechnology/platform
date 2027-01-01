# pack.distribute — Pack 分发与推广能力

> 状态：v1.5 已落地（`pack.distribute@1.5.0`，`pack-distribution-plan/1` + `pack-distribution-api/1`；支持 `--publish fd-pages` 真实发布、FACET PostgreSQL 发布台账、`releases revoke --platform` / HTTP `platform:true` 真实撤回 fd-pages 分享、`--telemetry` 无 Cookie 访问统计与按发布归因、分享有效期提示，以及人侧管理面 `/pack-distributions`）
> 蓝图：`product-blueprints/pack-distribution.yaml`
> 变更：`openspec/changes/pack-distribution-ability/`
> Ability：`abilities/pack-distribute/pack.distribute.json`

## 1. 为什么做

FACET 已经有两条成熟链路：

- `facet install <packRef> --target workbuddy|codex|claude-code|...`：把 pack 的技能与 MCP 配置装进多个 Harness（`docs/ecosystem/workbuddy.md`、`facet/cli/facet.js`）
- `fd-pages`：静态站点托管、版本化、受控分享、二维码

但 pack 发布后的「分发与推广」仍是断点：作者要为每个 Harness 手写安装说明、分享页、二维码和人工步骤，既没有一份机器可读的发布计划，也没有可核对的边界（哪些是自动、哪些是人工、哪些只是生成物）。

`pack.distribute` 补的是**投影层**，不是重造安装器或托管平台：

```text
pack manifest（技能 / 看板 / MCP / 公开描述）
        │
        ▼  facet distribute
pack-distribution-plan/1
  ├─ index.html（自包含静态分发页）
  ├─ release.json（计划 + 文件指纹）
  ├─ share-copy.md（各渠道分享文案）
  ├─ targets/<target>.md（每目标安装/人工步骤）
  ├─ targets/doubao/...（豆包工作工作台技能文件）
  ├─ dashboard/<id>/...（manifest 内嵌看板）
  └─ qr.svg（有公开链接时）
        │
        ├─ 安装：复用 facet install（WorkBuddy / Codex / Claude Code）
        ├─ 托管：`--publish fd-pages` 真实发布（preflight → publish/复用 share → 回填 publicUrl 重建 → version upload）
        ├─ 台账：`--record` / `facet distribute releases ...` / `/api/pack-distribute/releases` → FACET PostgreSQL
        ├─ 遥测：`--telemetry` 无 Cookie beacon → `POST /api/pack-distribute/events` → `pack_distribution_events` → `eventStats`
        ├─ 手动：豆包工作工作台、微信/企业微信、飞书
        └─ 后续：其他平台公开 API 自动适配器（draft 故事 us-pack-distribute-auto-adapters）
```

## 2. 设计原则与边界

1. **只读 manifest，生成物可复现**：同一输入 + `--now` 产出同一内容与文件指纹；不修改 pack 本体。
2. **复用优先**：安装走 `facet install`，静态托管走 `fd-pages`；不重做技能落盘、MCP 写入、静态托管或二维码服务。
3. **诚实状态**：目标 `mode` 取 `auto` / `semi-auto` / `manual`；`status=ready` 只表示发布包已生成，**不是 published**。只有 `--publish fd-pages` 拿到平台返回的真实 `publicUrl` 后，`fd-pages` 目标才记为 `published` 并写入 `siteId`/`shareId`/`version`/`expiresAt`；其他目标不伪造 published。发布台账只接受 `published` 且带真实 `publicUrl` 的记录；台账撤回默认只做审计登记（响应 `platformRevoked:false`），显式加 `--platform`（CLI）或 `platform:true`（HTTP）才调用 fd-pages `revoke` 真实撤回分享后再入账（响应 `platformRevoked:true`）。
4. **不模拟点击、不存凭据**：没有稳定公开 API 的平台输出导入包与人工步骤，不保存 cookie/令牌，不调用未公开接口。
5. **核心留在 FACET**：不迁移数据库、RBAC、审计；需要实时数据时走 FACET API / MCP，不把私有数据静态写出。
6. **公开内容合规**：页面只使用 manifest 的公开描述与已声明技能/看板，不编造客户、数字、排名、实测结果；不把 experimental 说成已上线。
7. **豆包工作工作台 ≠ 公网页面**：它导出的是配置包（说明 + 技能文件），对外访问依赖发布后的页面链接或目标平台自身能力。

## 3. 目标适配器

| target | kind | mode | 自动化部分 | 人工/边界 |
|---|---|---|---|---|
| `workbuddy` | harness | semi-auto | `facet install <packId> --target workbuddy --write-mcp` | `index.html` 上传轻量发布；需要看板整套文件时用网站应用或 fd-pages |
| `codex` | harness | semi-auto | `facet install <packId> --target codex --write-mcp` | 页面可放 Codex Sites 或其它静态托管；不调用未公开 Sites API |
| `claude-code` | harness | semi-auto | `facet install <packId> --target claude-code --write-mcp` | 页面可发布为 Artifact；需要后端的数据接口不放 Artifact |
| `doubao` | workbench | manual | 生成 `targets/doubao-workbench.md` 与 `targets/doubao/skills/` | 在豆包工作里新建/分享工作台，受账号可用范围限制 |
| `wechat` | share | manual | `share-copy.md` + `qr.svg` + 公开链接 | 不调用微信接口；遵守外链/合规规则 |
| `feishu` | share | manual | `share-copy.md` + 公开链接 | 不自动写飞书文档/发消息 |
| `fd-pages` | hosting | auto | `facet distribute ... --publish fd-pages`：preflight → publish 新站点或复用 `--site-id` 的 active share → 用平台返回的 `publicUrl` 重建页面/二维码 → `version upload` | 凭据只从 `FD_PAGES_URL` / `PAGES_API_TOKEN` 环境变量读取，不写入文件或日志；默认 noindex，不擅自 `--allow-index` |

新增目标的步骤：

1. 在 `lib/pack-distribute.js` 的 `DISTRIBUTION_TARGETS` 增加定义（mode、summary、steps、是否 installable）；
2. 若需要新产物，在 `buildPackDistributionBundle` 增加输出文件并更新测试；
3. 更新蓝图/本文件的目标表与 `verification/bindings/pack-distribution.yaml`；
4. 只有接入真实公开 API 且能验证返回 URL 时，才允许把状态从 ready 升级为 published（走 draft 故事 `us-pack-distribute-adapters-telemetry` 的验收）。

## 4. 数据契约 `pack-distribution-plan/1`

`release.json` 的核心字段：

```json
{
  "schema": "pack-distribution-plan/1",
  "ability": { "id": "pack.distribute", "version": "1.0.0" },
  "generatedAt": "2027-01-01T00:00:00.000Z",
  "pack": {
    "id": "0J-_Tt1Zb88ZlTLoQcgwRA",
    "name": "模型训练工作台",
    "version": "1.0.0",
    "counts": { "skills": 1, "dashboards": 1, "mcpServers": 0, "outcomes": 3 },
    "packUrl": "https://facet.finddatatech.cloud/#/packs/...",
    "skills": [{ "name": "model-flywheel-collab", "description": "..." }],
    "dashboards": [{ "id": "model-flywheel-overview", "entry": "web/index.html", "bundleEntry": "dashboard/model-flywheel-overview/web/index.html" }],
    "outcomes": [{ "title": "...", "detail": "..." }]
  },
  "share": {
    "publicUrl": "https://…/index.html",
    "packUrl": "https://facet.finddatatech.cloud/#/packs/...",
    "shareUrl": "https://…/index.html",
    "qrPath": "qr.svg"
  },
  "targets": [
    {
      "id": "workbuddy",
      "label": "WorkBuddy",
      "kind": "harness",
      "mode": "semi-auto",
      "status": "ready",
      "installCommand": "npx @finddatatechnology/facet install <packId> --target workbuddy --write-mcp",
      "artifactPath": "targets/workbuddy.md",
      "steps": ["..."]
    }
  ],
  "artifacts": [
    { "path": "index.html", "bytes": 18609, "sha256": "…" }
  ],
  "guardrails": ["..."],
  "nextActions": ["..."]
}
```

- `share.publicUrl` 为空时，`shareUrl` 回退到 `packUrl`（FACET 市场详情页）；二维码指向 `shareUrl`。
- `artifacts` 覆盖除 `release.json` 自身外的生成文件（含 `README.md`），用于审计与复现。
- 看板文件来自 manifest `dashboards[].files`，输出到 `dashboard/<safeId>/<safePath>`；绝对路径与 `..` 段会被拒绝。

### 4.1 发布台账 `pack-distribution-api/1`

表 `pack_distribution_releases`（随连接角色 search_path 建表，facet 库为 `packs` schema；主键 `id = pdr_<sha256前16位>`）：

| 字段 | 含义 |
|---|---|
| `tenant_id` | 租户隔离维度（默认 `default`，可用 `--tenant` / `FACET_PACK_DISTRIBUTION_TENANT_ID` / `FACET_ARTIFACT_TENANT_ID` / `FACET_COLLAB_TENANT_ID` 指定） |
| `pack_id`, `pack_name`, `pack_version` | 被分发 pack |
| `target_id`, `target_label` | 分发目标（如 `fd-pages`） |
| `status` | `published` / `revoked` |
| `site_id`, `share_id`, `slug`, `public_url`, `qr_url` | 真实发布返回信息 |
| `platform_version`, `published_at` | 平台版本与发布时间 |
| `release_json` (jsonb) | 完整 `pack-distribution-plan/1` 快照 |
| `summary` (jsonb) | 列表用摘要（pack 名/版本、publicUrl、平台/命令行与 actor） |
| `created_by`, `created_at`, `updated_at` | 创建/更新审计 |
| `revoked_at`, `revoked_by`, `revoke_reason` | 撤回登记审计 |

幂等键：`tenant + packId + packVersion + targetId + (siteId 或 shareId/publicUrl) + platformVersion`；同一平台发布重复入账复用同一 id（`created=false`），平台版本升级生成新记录。

## 5. 命令

```bash
# 只生成并写盘（不对外发布，fd-pages 目标保持 ready）
node facet/cli/facet.js distribute <packDir|manifest.json> \
  --out <输出目录> \
  --pack-id <packId> \
  --targets workbuddy,codex,claude-code,doubao,wechat,feishu,fd-pages \
  --json

# 生成并通过 fd-pages 管理 API 真实发布（推荐）
# 凭据通过环境变量传入，例如：
#   FD_PAGES_URL=http://127.0.0.1:18080 PAGES_API_TOKEN=... \
#   FD_PAGES_CLI=/path/to/fd-pages/bin/fd-pages.js \
#   node facet/cli/facet.js distribute <packDir> --out <dir> --publish fd-pages \
#     [--slug <slug>] [--site-id <siteId>] [--ttl-hours <h>] --json
# 首次发布不带 --site-id；更新已有站点带 --site-id <siteId> 复用 active share。
# 输出 publish.publicUrl / publish.qrUrl 来自 fd-pages 返回值。

# 已有公网链接时手工回填（与 --publish fd-pages 互斥）
node facet/cli/facet.js distribute <packDir> --out <dir> --public-url <HTTPS 链接> --json

# 发布后写入发布台账（与 --dry-run 互斥）
node facet/cli/facet.js distribute <packDir> --out <dir> --publish fd-pages --record --json

# 发布台账管理（list / record / show / revoke）
node facet/cli/facet.js distribute releases list [--pack-id <id>] [--target fd-pages] [--status published|revoked] [--json]
node facet/cli/facet.js distribute releases record <release.json> [--tenant <id>] [--actor <name>] [--json]
node facet/cli/facet.js distribute releases show <releaseId> [--json]
node facet/cli/facet.js distribute releases revoke <releaseId> --reason "<原因>" [--platform] [--json]

# 只看计划
node facet/cli/facet.js distribute <packDir> --dry-run --json

# 校验能力声明
node facet/cli/facet.js ability validate --file abilities/pack-distribute/pack.distribute.json
```

实现位置：

- 构建内核：`lib/pack-distribute.js`
- 真实发布适配：`lib/fd-pages-publisher.js`（调用 fd-pages CLI/管理 API：preflight、publish、shares、version upload；只读环境变量凭据）
- 发布台账存储：`lib/pack-distribution-release-store.js`（PostgreSQL + 内存实现；规范化校验、幂等 id、租户隔离、撤回登记）
- HTTP API：`facet/pack-distribution-routes.js`（挂载于 `facet/index.js`：`GET/POST /api/pack-distribute/releases`、`GET /api/pack-distribute/releases/:releaseId`、`POST /api/pack-distribute/releases/:releaseId/revoke`）
- 人侧管理面：`facet/web/public/pack-distributions.html`（`/pack-distributions` 路由挂载于 `facet/index.js`，artifacts 页有入口；统计/筛选/详情/撤回登记，同源调用上述 API）
- CLI：`facet/cli/distribute-commands.mjs` + `facet/cli/facet.js`（早期拦截与 COMMANDS 登记）
- 能力声明与技能卡：`abilities/pack-distribute/pack.distribute.json`
- 测试：`lib/pack-distribute.test.mjs`、`lib/pack-distribution-release-store.test.mjs`、`facet/cli/distribute-commands.test.mjs`、`facet/pack-distribution-routes.test.mjs`、`facet/pack-distribution-ui.test.mjs`

## 6. 验收证据（v1.1 / v1.2 / v1.3 / v1.4）

- 单元测试：30 条（v1.1 原有 17 条 + 台账 store 3 条 + HTTP 路由 3 条 + CLI 台账/平台撤回 5 条 + 管理面静态/接线 2 条），`node --test lib/pack-distribute.test.mjs lib/pack-distribution-release-store.test.mjs facet/cli/distribute-commands.test.mjs facet/pack-distribution-routes.test.mjs facet/pack-distribution-ui.test.mjs` 全绿
- 真实样板：`fleet-packs/facet/model-training-workbench`（packId `0J-_Tt1Zb88ZlTLoQcgwRA`）生成 17 个内容文件 + `release.json`（共 18 个文件）
- 浏览器：Playwright 390×844 / 1440×1000，`scrollWidth === clientWidth`，无 console error / pageerror，二维码可见
- **真实发布（v1.1 新增）**：
  - 命令：`node facet/cli/facet.js distribute fleet-packs/facet/model-training-workbench --out ... --pack-id 0J-_Tt1Zb88ZlTLoQcgwRA --publish fd-pages --site-id sit_fba99c0567bdcc6c --json`
  - 发布结果：`siteId=sit_fba99c0567bdcc6c`，`shareId=sh_02934e2b16ff1c23`，`slug=pack-dist-model-training`，`version=2`，分享有效期已延长到 `2027-01-31T09:53:16.031Z`（30 天）
  - 公网页面：`https://pages.finddatatech.cloud/p/pack-dist-model-training/` → HTTP 200，标题「模型训练工作台 · Pack 分发页」，页面含真实公网链接与内嵌二维码
  - 公网二维码：`https://pages.finddatatech.cloud/p/pack-dist-model-training/qr.svg` → HTTP 200（SVG，2077 bytes）；`.../qr.png` → HTTP 200（PNG，2118 bytes）
  - 公网页面浏览器复验：Playwright 打开上述公网 URL，390×844 与 1440×1000 均 HTTP 200、无 console error、无横向溢出（scrollWidth===clientWidth），页面内嵌二维码 SVG 与本地 `qr.svg` 字节一致，正文含真实公网链接
  - `release.json` 的 `publish` 记录含 `publicUrl`/`qrUrl`/`siteId`/`shareId`/`version=2`，`fd-pages` 目标 `status=published`，其他目标仍为 `ready`
- **发布台账（v1.2 新增）**：真实 model-training-workbench 发布通过 `facet distribute ... --record --json` 入账 facet 库 `packs.pack_distribution_releases`，`releaseId=pdr_999e53fb7dd1c96c`（tenant `default`），list/show 可查回 `https://pages.finddatatech.cloud/p/pack-dist-model-training/` 与 `platformVersion=2`；自测租户 `pack-dist-self-test` 验证 record→list→show→revoke（`revokedBy=smoke`，`revokeReason=自动化验证`，`platformRevoked=false`）后已清理，不污染台账。详见第 8 节。
- **人侧管理面（v1.4 新增）**：`/pack-distributions` 经临时 express 挂载真实 PG 路由 + Playwright 实测：1440×1000 与 390×844 均加载 2 条记录（真实 published + 临时 published）、无横向溢出（overflow=0）、无 console error；点击记录详情显示 publicUrl 与 `release.json` 快照；界面填写「界面撤回冒烟」登记撤回后 badge 变 revoked、显示 revokedBy/revokeReason/revokedAt、toast 明确 `platformRevoked=false`；临时记录与截图见第 8 节。
- **平台侧真实撤回（v1.3 新增）**：临时 pack `pack-revoke-e2e` 真实发布到 fd-pages 并入账（`pdr_f22e66386b36bf16`，site `sit_9f2aa79b35af7d5f`，share `sh_93463f4281b639ef`）→ 公网 `https://pages.finddatatech.cloud/p/pack-dist-revoke-e2e/` HTTP 200 → `releases revoke ... --platform` 返回 `platformRevoked=true`、台账 `revoked` → 公网 HTTP 404 → 重复执行幂等返回 `alreadyRevoked=true` → 删除测试站点与测试租户台账（清理后 0 行）。详见第 8 节。
- 蓝图检查：`node scripts/check-product-blueprint.mjs --strict`
- OpenSpec：`openspec validate pack-distribution-ability --strict`
- 验证链：`node scripts/check-verifiability.mjs --base origin/main --head HEAD`

> 注意：fd-pages 分享有 TTL，示例分享当前到 `2027-01-31T09:53:16.031Z`；过期前可用 `fd-pages share update <siteId> <shareId> --ttl-hours <h> --json` 延长或重新发布。凭据令牌不属于验收证据，不写入文档或输出。

## 7. 后续路线（与蓝图 draft 故事对应）

1. **自动适配器（`us-pack-distribute-adapters-telemetry` A1）**
   - 只在目标平台有稳定公开 API、可合规取得凭据时接入；
   - 发布结果写真实 URL/状态到 release 记录（持久化到 FACET PG），失败可撤回；
   - fd-pages 已接入（`--publish fd-pages`，v1.1 真实发布验证完成）；
   - 优先评估：WorkBuddy 网站应用/轻量发布（若开放 API）、Codex Sites（若开放 API）、Claude Artifacts（若开放组织级 API）。
2. **遥测与归因（A2）**
   - 短链/二维码带 `releaseId`，记录浏览、打开、安装命令复制、调用事件，按 release 归因写入 FACET PostgreSQL；
   - 数据用于分发效果评估与后续 `pack.distribute` 决策模型训练；不把原始核心数据迁出 FACET。
3. **管理面与撤回（v1.2 台账/API/CLI、v1.3 平台侧撤回、v1.4 人侧管理面已完成；部分待做）**
   - 已完成：`pack_distribution_releases` 持久化、HTTP API 列表/详情/登记/撤回登记、CLI `releases` 子命令与 `--record`、租户隔离与审计字段；CLI `releases revoke --platform` 通过 fd-pages `revoke` 真实撤回分享后再入账（已撤回幂等）；人侧管理面 `/pack-distributions` 统计/筛选/详情/撤回登记；
   - 待做：过期提示、HTTP revoke 联动平台撤销（当前只有 CLI 带凭据执行真实撤回）、能力库挂载展示。
4. **多语言与品牌素材**
   - 英文/多语言页面与品牌模板（Brand Pack），但保持「不编造数据、不绕过合规闸」。
5. **与模型训练/决策模型的连接**
   - 将「什么受众 × 什么目标 Harness × 什么页面/文案 → 打开/安装/调用」沉淀为结构化样本；
   - 先在离线评测中验证，再考虑微调或决策模型；不在本能力内硬编码模型逻辑。


## 8. 发布台账、平台撤回与管理面（v1.2 / v1.3 / v1.4）验证记录

**数据与接口**

- 存储：`lib/pack-distribution-release-store.js` → PostgreSQL 表 `pack_distribution_releases`（`CREATE TABLE IF NOT EXISTS`，facet 库由 `facet` 角色连接时落在 `packs` schema）；测试用同形内存实现。
- API（`pack-distribution-api/1`，挂载于 `facet/index.js`）：
  - `GET /api/pack-distribute/releases?packId=&targetId=|target=&status=&limit=&offset=` → `{ ok, schema: "pack-distribution-api/1", tenantId, count, releases }`（列表项含 summary，不含完整 `release_json` 快照）
  - `GET /api/pack-distribute/releases/:releaseId` → `{ schema, release }`
  - `POST /api/pack-distribute/releases`（body `{ release, targetId? }` 或直接 release；`target` 可由查询参数或 body 覆盖自动选中的已发布目标）→ 201 新建 / 200 幂等更新，`{ schema, release, created }`
  - `POST /api/pack-distribute/releases/:releaseId/revoke`（body `{ reason? }`）→ `{ schema, release, platformRevoked: false, note }`
  - 鉴权：无登录 401（`Authentication required`，带 `loginUrl: /auth/login`）；跨租户 403 `PACK_DISTRIBUTION_CROSS_TENANT`（`platform-admin` 组或 `FACET_PACK_DISTRIBUTION_ADMINS`/`FACET_ARTIFACT_ADMINS` 允许跨租户）；缺 PG 503 `PACK_DISTRIBUTION_PG_REQUIRED`；校验失败 400 `PACK_DISTRIBUTION_RELEASE_INVALID`；不存在 404 `PACK_DISTRIBUTION_RELEASE_NOT_FOUND`。
- CLI：
  - `facet distribute ... --publish fd-pages --record --json` → summary 增加 `releaseId`、`record`（含 `created` 与台账记录摘要）
  - `facet distribute releases list|record|show|revoke ... --json`
  - 默认 actor 取 `--actor` / `FACET_OPERATOR` / OS 用户；`--record` 与 `--dry-run` 互斥；ready-only release 写台账被拒（`PACK_DISTRIBUTION_RELEASE_INVALID`）。

**真实 PG 实测（2027-01-01）**

- 目标：facet CLI 默认加载的 `FACET_PG_URI` 指向 facet 库（经本机隧道到集群 PostgreSQL，端口 15432；库内 `facet` 角色 search_path 落在 `packs` schema）。直接 Node store 在无 core-env 时回退到本机 5432/facet，两条路径连接的是不同实例，因此用 CLI 路径做真实验收，并已用 node 脚本直接查 `15432/facet` 核验落库。
- 入账：真实发布记录 `pdr_999e53fb7dd1c96c`（tenant `default`，pack `0J-_Tt1Zb88ZlTLoQcgwRA`「模型训练工作台」，target `fd-pages`，status `published`，publicUrl `https://pages.finddatatech.cloud/p/pack-dist-model-training/`，platformVersion `2`，createdBy `doubao`，首次 `created=true`、重复登记 `created=false`）。
- 列表/详情：`facet distribute releases list --pack-id 0J-_Tt1Zb88ZlTLoQcgwRA --json` 返回 1 条；`releases show pdr_999e53fb7dd1c96c --json` 返回完整 `release_json` 快照。
- 撤回：自测租户 `pack-dist-self-test` 记录 `pdr_c0eaa9b00a32e928` 执行 `releases revoke --reason 自动化验证 --actor smoke --json` → status `revoked`，响应 `platformRevoked=false`，`revokedBy=smoke`、`revokeReason=自动化验证`、`revokedAt` 已写入；随后按 tenant 清理该自测记录。
- HTTP 路由单测：`facet/pack-distribution-routes.test.mjs` 用 stub 存储 + stub 鉴权覆盖登记/幂等/列表/详情/撤回/401/403/503/400/404。
- 真实 HTTP+PG 冒烟（2027-01-01，临时 express 挂载 `registerPackDistributionRoutes` + 真实 `createPackDistributionReleaseStore` 连 facet 库，HTTP fetch 实测后清理 `pack-dist-http-test` 租户）：
  - 匿名 `GET /api/pack-distribute/releases` → 401 `Authentication required`
  - 普通用户 `GET /api/pack-distribute/releases?packId=0J-_Tt1Zb88ZlTLoQcgwRA` → 200，count=1，列表项不含完整 release 快照
  - `GET /api/pack-distribute/releases/pdr_999e53fb7dd1c96c` → 200，`release.schema=pack-distribution-plan/1`、`publicUrl=https://pages.finddatatech.cloud/p/pack-dist-model-training/`
  - 普通用户跨租户 `POST`（tenant `pack-dist-http-test`）→ 403 `PACK_DISTRIBUTION_CROSS_TENANT`
  - platform-admin `POST` → 201 新建 `pdr_f7ec39d5c2f4ebe1`；`POST .../revoke` → 200，`platformRevoked=false`，status=`revoked`，`revokedBy=ops@test.local`；列表可见 revoked；不存在记录 → 404 `PACK_DISTRIBUTION_RELEASE_NOT_FOUND`
  - 冒烟后已删除测试租户记录，默认租户真实记录仍为 published。

**平台侧真实撤回（v1.3，2027-01-01）**

- 端到端：`facet distribute /tmp/pack-dist-revoke-e2e-pack --pack-id pack-revoke-e2e --publish fd-pages --slug pack-dist-revoke-e2e --ttl-hours 1 --record --tenant pack-dist-revoke-e2e --actor e2e --json` → 发布成功并入账 `pdr_f22e66386b36bf16`（site `sit_9f2aa79b35af7d5f`，share `sh_93463f4281b639ef`，version 2），公网链接 `https://pages.finddatatech.cloud/p/pack-dist-revoke-e2e/` 返回 HTTP 200。
- 撤回：`facet distribute releases revoke pdr_f22e66386b36bf16 --tenant pack-dist-revoke-e2e --actor e2e --reason '端到端撤回验证' --platform --json` → `ok=true`、`platformRevoked=true`、`alreadyRevoked=false`、台账 `status=revoked`、`revokedBy=e2e`；随后公网链接返回 HTTP 404。
- 幂等：再次执行 `--platform` → `ok=true`、`platformRevoked=true`、`alreadyRevoked=true`（fd-pages 返回 share_not_found 后查 revoked 列表确认），台账保持 revoked，不报错。
- 清理：`fd-pages delete sit_9f2aa79b35af7d5f --json` 成功；`delete from pack_distribution_releases where tenant_id='pack-dist-revoke-e2e'` 删除 1 行（剩余 0 行）；公网链接仍为 HTTP 404；默认租户的 model-training-workbench 记录保持 `published` 不受影响。
- 错误码解析：fd-pages CLI 失败时输出纯文本 `error: share_not_found (HTTP 404)`；`runFdPages` 已支持从文本提取错误码，避免 `--platform` 幂等判断退化为 `fd_pages_error`。

**人侧管理面（v1.4，2027-01-01）**

- 页面与路由：`facet/web/public/pack-distributions.html`；`facet/index.js` 注册 `/pack-distributions`（兼容 `/pack-distributions/`、`/pack-distributions.html`），`/artifacts` 顶栏增加「分发台账」入口；页面文案位于 `/auth/login?next=/pack-distributions` 401 分支。
- 真实 UI 冒烟：临时 express 挂载 `/pack-distributions` 与真实 `registerPackDistributionRoutes` + `createPackDistributionReleaseStore`（facet 库），Playwright 执行：
  - 1440×1000：标题「分发台账 · Facet」，租户 default，2 行记录（真实 `pdr_999e53fb7dd1c96c` + 临时 `pdr_d77bec2e42546843`），overflow=0，console error=0；
  - 点击临时记录 → 详情显示「模型训练工作台」与临时 publicUrl、`release.json` 快照；填「界面撤回冒烟」点「登记撤回」并确认 → badge 变 `revoked`，显示撤回人 `doubao@test.local`、原因与时间，toast：`已登记撤回（platformRevoked=false）…`；
  - 390×844：2 行记录，overflow=0，console error=0，单列布局可用；
  - 截图：`/Users/chengsishi/Doubao/chats/2027-01-01/new-chat-2041/pack-distribution-demo/pack-distributions-ui-desktop.png`、`.../pack-distributions-ui-mobile.png`；
  - 清理：临时记录 `where tenant_id='default' and share_id='sh_ui_temp'` 已删除，重启后默认租户只剩真实 published 记录。
- 单测：`facet/pack-distribution-ui.test.mjs` 校验页面结构、同源 API、401 登录入口、`platformRevoked=false` 与 `--platform` 提示、路由与 artifacts 导航接线。

**v1.5 变更摘要（2027-01-01）**

- 遥测：`--publish fd-pages --telemetry [--telemetry-endpoint <url>]`；`release.json.telemetry`（enabled/endpoint/attribution/cookies:false/events）；仅在拿到真实 siteId/shareId 后于 `index.html` 嵌入内联 beacon（`sendBeacon` 发送 text/plain 避免预检，服务端 `readEventBody` 兼容解析；无外链脚本、无 Cookie）；未启用时页面保持“不自动采集访问数据”。
- 事件接口：`POST /api/pack-distribute/events` 公开、CORS `*`、按 IP+siteId 每分钟限流（`FACET_PACK_DISTRIBUTION_EVENTS_PER_MINUTE`，缺省 120）；事件白名单 `view`/`qr_click`/`copy_command`；未知 site/share 返回 202 `recorded:false`；非法事件 400；不保存 IP/Cookie，仅存事件类型、path、referrer、user-agent（截断）。
- 存储：`pack_distribution_events`（按 tenant_id/release_id 与 site_id/share_id 建索引）；`expires_at` 列并带 `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` 兼容旧表；`recordEvent` 按 siteId+shareId 归因到最新发布记录；`getReleaseEventStats` 返回 `{releaseId,total,byType,lastEventAt}`。
- 台账 API/CLI：`GET /api/pack-distribute/releases/:releaseId` 与 `facet distribute releases show` 返回 `eventStats`；记录/列表/详情持久化并返回 `expiresAt`（来自 fd-pages publish/shares 的 `share.expiresAt`）。
- HTTP 撤回联动：`POST .../revoke` 传 `platform:true` 时先调用 `fdPagesRevokeShare` 再入账，成功 `platformRevoked:true` 并带 `platformRevocation`（重复撤回 `alreadyRevoked:true`），非 fd-pages 返回 400 `PACK_DISTRIBUTION_PLATFORM_REVOKE_UNSUPPORTED` 且台账不变，fd-pages 失败返回 502 `PACK_DISTRIBUTION_PLATFORM_REVOKE_FAILED` 且台账不变；HTTP 路由走 `fdPagesRevokeShareHttp` 直连 fd-pages 管理 API（`DELETE /v1/sites/:site/shares/:share`，`share_not_found` 时查 revoked 列表幂等确认），**不依赖容器内 fd-pages CLI**，服务端只需配置 `FD_PAGES_URL` 与 `PAGES_API_TOKEN`（或 `FD_PAGES_TOKEN`）。生产 facet pod 是 hostNetwork + Tailscale DNS，`fd-pages.fd-prod.svc.cluster.local` 在 pod 内 ENOTFOUND，部署改用 fd-pages Service ClusterIP `http://10.43.151.22`（实测 `/v1/meta` 200）。
- 管理面 `/pack-distributions`：列表/详情显示分享有效期（≤7 天「即将过期」、已过期「已过期」）；详情增加访问统计面板（总事件/页面浏览/二维码点击/复制命令/最近事件时间）；撤回区增加「同时真实撤回 fd-pages 分享」勾选。
- 自动适配器：WorkBuddy / 豆包工作 / Codex Sites / Claude Artifacts 仍无稳定公开发布 API，继续保留 semi-auto/manual，不模拟点击、不存 cookie；蓝图保留 draft 故事 `us-pack-distribute-auto-adapters`。

**真实端到端验收（v1.5，2027-01-01）**

- 临时 pack `pack-dist-v15-e2e`（`/tmp/pack-dist-v15-e2e-pack`），真实 fd-pages 发布：site `sit_bd64217d4aaa0a08`、share `sh_36d05c7ff0ee8fc4`、slug `pack-dist-v15-e2e`、version 2、expiresAt `2027-01-01T11:35:30.852Z`（`--ttl-hours 1`）；公网 `https://pages.finddatatech.cloud/p/pack-dist-v15-e2e/` 与 `qr.svg` 均 HTTP 200，HTML 含 telemetry endpoint 与「无 Cookie 访问统计」披露。
- 入账：真实 PG 记录 `pdr_8d6878dac5f57125`（tenant `pack-dist-v15-e2e`，status published，`release.expiresAt` 与 `summary.expiresAt` 均为平台返回时间）。
- 浏览器 beacon 联调：临时 express 同源托管发布页 + 真实 `registerPackDistributionRoutes` + 真实 PG store + Playwright：打开页面触发 `view`、点击二维码触发 `qr_click`、点击复制命令触发 `copy_command`；`GET` 详情返回 `eventStats={total:3, byType:{view:1, qr_click:1, copy_command:1}}`，console error 0。
- 管理面：Playwright 1440×1000 与 390×844 打开 `/pack-distributions`：显示「即将过期」徽标、访问统计 total=3，横向溢出 0、console error 0；截图 `pack-distributions-v15-desktop.png`、`pack-distributions-v15-mobile.png`（位于 `.../pack-distribution-demo/`）。
- HTTP 真实平台撤回：`POST /api/pack-distribute/releases/pdr_8d6878dac5f57125/revoke {platform:true}` → 200 `platformRevoked:true`、`alreadyRevoked:false`、台账 revoked、revokedBy `e2e@test.local`；公网链接随即 HTTP 404；重复调用返回 `platformRevoked:true`、`alreadyRevoked:true`（幂等）。
- 清理：`fd-pages delete sit_bd64217d4aaa0a08` 成功；`DELETE FROM pack_distribution_events/releases WHERE tenant_id='pack-dist-v15-e2e'` 共删除 3 事件 + 1 记录，残留 0/0；默认租户真实记录不受影响。
- 单测：5 个测试文件共 34 条全绿（新增遥测、限流、HTTP 平台撤回、expiresAt、UI 过期/遥测静态断言）。

**复验命令**

```bash
node --test lib/pack-distribute.test.mjs lib/pack-distribution-release-store.test.mjs \
  facet/cli/distribute-commands.test.mjs facet/pack-distribution-routes.test.mjs facet/pack-distribution-ui.test.mjs
node facet/cli/facet.js ability validate --file abilities/pack-distribute/pack.distribute.json
node scripts/check-product-blueprint.mjs --strict
openspec validate pack-distribution-ability --strict
node scripts/check-verifiability.mjs --base origin/main --head HEAD
```

**生产上线与复验（2027-01-02）**

- 生产环境首次上线 `facet-346ca56`（公开快照 `346ca56`，源 `origin/main fbc1936a91`，ccr digest `sha256:4dd14c1e2fcf4baeede855c6540039866883dae5f611b36c4eaddb13988377a9`；ArgoCD `all-services-prod` `6f04cda1063814cb0a042326ecad607c1c0ecf78` Synced/Healthy，`deploy/facet` 镜像 `facet-346ca56` 1/1）。
- 修复的问题：生产全局 `rbacMiddleware` 在 `RBAC_IDENTITY_REQUIRE=1` 下将所有 POST 写请求拦截为 401 `RBAC_IDENTITY_INVALID / RBAC_IDENTITY_REQUIRED`，导致公开遥测 beacon 不可用；`facet/rbac-routes.js` 将 `/api/pack-distribute/events` 纳入公开写路径豁免（该路由自身限定事件白名单、按 IP+siteId 限流、只按 siteId+shareId 归因，不读身份凭据），并补充 `facet/pack-distribution-routes.test.mjs` 严格身份模式回归用例。
- 生产 pod 内实测：`FD_PAGES_URL=http://10.43.151.22`、`GET /v1/meta` 200；`/app/facet/rbac-routes.js` 含公开事件路径；`BUILD-INFO.json` 的 `baseCommit=fbc1936a9111e788dd708c7238e9186f56a776d5`。
- 公网实测（`https://facet.finddatatech.cloud`）：
  - `GET /api/health` → 200 `{"ok":true,"service":"facet"}`；
  - `GET /pack-distributions` → 200（24083 bytes）；
  - `POST /api/pack-distribute/events`（text/plain，未知 site/share）→ 202 `{"ok":true,"recorded":false}`（不再 401）；
  - `POST /api/pack-distribute/events`（非法事件）→ 400 `PACK_DISTRIBUTION_EVENT_INVALID`；
  - 默认租户真实发布记录 `sit_fba99c0567bdcc6c` / `sh_02934e2b16ff1c23` 上报 `view` → 202 `recorded:true`，生产 PG `pack_distribution_events` 实测新增 1 行（total=1，latest `2027-01-01T21:01:12.438Z`）。
- 发布过程中另有既有阻塞：facet pod 固定在 cheap-8（hostNetwork），滚动时镜像拉取耗时约 12m43s 且曾因节点 ephemeral-storage 低触发驱逐；清理未使用镜像（`crictl rmi --prune`）释放 2G 后磁盘压力解除，新 pod `facet-6db8d5bf4d-hkj26` 拉镜像完成并 1/1 Running。镜像同步链路本次 `facet-346ca56` 经 cheap9 tcr-relay 同步成功（日志 `OK finddata/zhiyantai-facet:facet-346ca56 (1540s)`）。
