# pack.distribute

`pack.distribute`（当前 `1.5.0`）是 FACET 的平台级分发 Ability：把任意 pack 投影到常见 Harness 与分享渠道。

它不重做现有能力：

- 安装到 WorkBuddy / Codex / Claude Code：复用 `facet install <packRef> --target <harness> --write-mcp`
- 静态托管、版本化分享、受控链接与二维码：优先交给 `fd-pages`
- 核心数据、RBAC、审计与实时调用：留在 FACET（需要实时数据走 API / MCP）

## 它产出什么

一个可独立托管的静态目录：

```text
dist/<pack-slug>/
├── index.html                 # 移动端优先的 pack 分发页（自包含样式/脚本）
├── release.json               # pack-distribution-plan/1：目标、步骤、文件指纹
├── share-copy.md              # 微信/企微、飞书、WorkBuddy、Codex、Claude Code、豆包工作 文案
├── qr.svg                     # 有公开链接时生成
├── README.md                  # 发布与重生成说明
├── targets/<target>.md        # 每个目标的安装/人工步骤
├── targets/doubao-workbench.md
├── targets/doubao/skills/...  # 豆包工作工作台可用的技能文件
└── dashboard/<id>/...         # manifest 内嵌看板静态文件（若有）
```

## 使用

```bash
# 生成发布包（本地静态目录）
facet distribute <pack目录或manifest.json> \
  --out <输出目录> \
  --pack-id <packId> \
  --targets workbuddy,codex,claude-code,doubao,wechat,feishu,fd-pages \
  --json

# 生成并通过 fd-pages 管理 API 真实发布（推荐）
# 凭据只从环境变量读取：FD_PAGES_URL、PAGES_API_TOKEN（或 FD_PAGES_TOKEN）
# 首次发布不带 --site-id；更新已有站点带 --site-id <siteId> 复用 active share
facet distribute <pack目录或manifest.json> \
  --out <输出目录> \
  --pack-id <packId> \
  --publish fd-pages \
  [--slug <slug>] [--site-id <siteId>] [--ttl-hours <h>] \
  [--telemetry [--telemetry-endpoint <url>]] \
  --json

# 已有公网链接时手工回填（与 --publish 互斥）
facet distribute <pack目录> --out <输出目录> --public-url <HTTPS 链接> --json

# 发布后写入 FACET PostgreSQL 发布台账
facet distribute <pack目录> --out <输出目录> --publish fd-pages --record --json

# 台账查询与撤回登记（list / record / show / revoke）
facet distribute releases list [--pack-id <id>] [--target fd-pages] [--status published|revoked] [--json]
facet distribute releases record <release.json> [--tenant <id>] [--actor <name>] [--json]
facet distribute releases show <releaseId> [--json]
facet distribute releases revoke <releaseId> --reason "<原因>" [--platform] [--json]
```

`--publish fd-pages` 的真实流程：`preflight --strict` → `publish` 新站点，或对已有站点 `shares --site` 复用 active share → 用平台返回的 `publicUrl` 重建页面与二维码 → `version upload` 上传最终版本。返回结果中的 `publish.publicUrl` / `publish.qrUrl` / `publish.expiresAt` 来自平台，`release.json` 的 `fd-pages` 目标标记 `status=published` 并带 `siteId`/`shareId`/`version`/`expiresAt`；其余目标保持 `ready`。

`--telemetry` 默认关闭；显式启用且拿到真实 `siteId`/`shareId` 后，`index.html` 才嵌入内联无 Cookie beacon，上报 `view`/`qr_click`/`copy_command` 到 `POST /api/pack-distribute/events`（可用 `--telemetry-endpoint` 覆盖，缺省 `${base-url}/api/pack-distribute/events`）。页面会如实披露是否启用；不采集身份信息、不写 cookie。

生成后：

1. 本地打开 `index.html` 核对文案、安装命令与看板链接；
2. 用 `--publish fd-pages` 真实发布（或自行用 fd-pages / 目标平台托管整个目录；只上传 `index.html` 的轻量发布会使 `dashboard/` 链接失效）；
3. 发布后核对 `release.json.publish` 与返回的 `publicUrl` / `qrUrl`（来自 fd-pages，不是本地拼的）；
4. 安装类目标按 `targets/<target>.md` 里的 `facet install` 命令执行；没有公开 API 的目标按人工步骤操作。

## 发布台账

`--record` / `releases` 把真实发布记录写入 FACET PostgreSQL 表 `pack_distribution_releases`，并通过 `pack-distribution-api/1` 提供列表、详情、登记、撤回登记：

- HTTP：`GET/POST /api/pack-distribute/releases`、`GET /api/pack-distribute/releases/:releaseId`（返回 `eventStats`）、`POST /api/pack-distribute/releases/:releaseId/revoke`、`POST /api/pack-distribute/events`（公开访问统计上报），台账接口按登录用户租户隔离（匿名 401、跨租户 403、缺 PG 503）。
- 只接受 `status=published` 且带 http(s) `publicUrl` 的 `pack-distribution-plan/1`；ready-only 返回 `PACK_DISTRIBUTION_RELEASE_INVALID`。
- 同租户同 pack/target/site/platformVersion 重复入账幂等；平台版本升级生成新记录；`expiresAt` 来自 fd-pages 分享有效期，缺失为 null。
- revoke 默认只是台账审计登记（`platformRevoked:false`）；加 `--platform` 或 HTTP body `platform:true` 时，仅对带 siteId/shareId 的 fd-pages 记录调用 fd-pages `revoke` 真实撤回分享后再入账，返回 `platformRevoked:true`，已撤回的分享幂等返回 `alreadyRevoked:true`；非 fd-pages 或平台失败不改台账。
- 访问统计：`POST /api/pack-distribute/events` 公开、CORS `*`、按 IP+siteId 每分钟限流（默认 120，可用 `FACET_PACK_DISTRIBUTION_EVENTS_PER_MINUTE` 调整）；事件类型白名单 `view/qr_click/copy_command`，未知 site/share 返回 202 `recorded:false` 不泄露台账；事件写入 `pack_distribution_events` 并按 siteId+shareId 归因到最新发布记录；不保存 IP 或 Cookie。

## 管理面

登录后可打开 `/pack-distributions`（FACET 人侧协作面，与 `/artifacts` 同源）：

- 统计当前租户发布记录数、published/revoked 数与目标数；
- 按关键词/状态/目标筛选记录，点击查看公开发布链接、二维码、site/share、平台版本、分享有效期（7 天内「即将过期」/「已过期」徽标）、访问统计、入账/撤回审计与 `release.json` 快照；
- 「登记撤回」默认只写台账（返回/展示 `platformRevoked=false`）；勾选「同时真实撤回 fd-pages 分享」或 CLI 加 `--platform` 会先真实撤回 fd-pages 分享再入账；
- 未登录返回 401 时展示 `/auth/login?next=/pack-distributions` 登录入口；移动端窄屏单列布局无横向溢出。

## 边界

- 未真实发布时 `target.status=ready` 只表示发布包已生成，**不代表已经在目标平台发布**；只有 `fd-pages` 返回真实 `publicUrl` 后才标 `published`，其他目标不伪造 published。
- 不模拟点击客户端、不保存账号 cookie、不调用未公开接口。
- 不编造客户/数字/排名/实测结果；页面只使用 manifest 的公开描述与已声明内容。
- 不把密钥、令牌、数据库连接串写进输出目录；HTTP revoke 真实撤回依赖服务端环境变量 `FD_PAGES_URL`、`PAGES_API_TOKEN`（或 `FD_PAGES_TOKEN`），服务端直连 fd-pages 管理 API，不需要在 facet 容器里安装 fd-pages CLI。
- 不迁移核心数据、RBAC、审计；需要实时数据时走 FACET API / MCP。

## 验证

```bash
node --test lib/pack-distribute.test.mjs lib/pack-distribution-release-store.test.mjs \
  facet/cli/distribute-commands.test.mjs facet/pack-distribution-routes.test.mjs facet/pack-distribution-ui.test.mjs
node facet/cli/facet.js ability validate --file abilities/pack-distribute/pack.distribute.json
```

蓝图：`product-blueprints/pack-distribution.yaml`

变更记录：`openspec/changes/pack-distribution-ability/`

设计说明：`docs/pack-distribution.md`

验证绑定：`verification/bindings/pack-distribution.yaml`
