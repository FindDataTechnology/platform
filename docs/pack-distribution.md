# pack.distribute — Pack 分发与推广能力

> 状态：v1 已落地（`pack.distribute@1.0.0`，`pack-distribution-plan/1`）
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
        ├─ 托管：建议 fd-pages（整目录）；WorkBuddy 轻量发布可只用 index.html
        ├─ 手动：豆包工作工作台、微信/企业微信、飞书
        └─ 后续：公开 API 自动适配器、短链/二维码遥测（draft 故事）
```

## 2. 设计原则与边界

1. **只读 manifest，生成物可复现**：同一输入 + `--now` 产出同一内容与文件指纹；不修改 pack 本体。
2. **复用优先**：安装走 `facet install`，静态托管走 `fd-pages`；不重做技能落盘、MCP 写入、静态托管或二维码服务。
3. **诚实状态**：目标 `mode` 取 `semi-auto` / `manual`；`status=ready` 只表示发布包已生成，**不是 published**。只有平台返回或用户确认的真实 URL 才能记为已发布。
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
| `fd-pages` | hosting | semi-auto | 给出 `fd-pages preflight/publish/share` 命令 | 不自动写令牌；默认 noindex，不擅自 `--allow-index` |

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

## 5. 命令

```bash
# 生成并写盘
node facet/cli/facet.js distribute <packDir|manifest.json> \
  --out <输出目录> \
  --pack-id <packId> \
  --targets workbuddy,codex,claude-code,doubao,wechat,feishu,fd-pages \
  --public-url <分发页真实发布后的 HTTPS 链接> \
  --json

# 只看计划
node facet/cli/facet.js distribute <packDir> --dry-run --json

# 校验能力声明
node facet/cli/facet.js ability validate --file abilities/pack-distribute/pack.distribute.json
```

实现位置：

- 构建内核：`lib/pack-distribute.js`
- CLI：`facet/cli/distribute-commands.mjs` + `facet/cli/facet.js`（早期拦截与 COMMANDS 登记）
- 能力声明与技能卡：`abilities/pack-distribute/pack.distribute.json`
- 测试：`lib/pack-distribute.test.mjs`、`facet/cli/distribute-commands.test.mjs`

## 6. 验收证据（v1）

- 单元测试：12 条（目标解析、ready≠published、bundle 文件、二维码降级、路径逃逸拒绝、可复现/自包含、文档互链、CLI 写盘/dry-run/错误）
- 真实样板：`fleet-packs/facet/model-training-workbench`（packId `0J-_Tt1Zb88ZlTLoQcgwRA`）生成 17 个内容文件 + `release.json`（共 18 个文件）
- 浏览器：Playwright 390×844 / 1440×1000，`scrollWidth === clientWidth`，无 console error / pageerror，二维码可见
- 蓝图检查：`node scripts/check-product-blueprint.mjs --strict`
- 验证链：`node scripts/verification-chain.mjs --strict --no-run`

## 7. 后续路线（与蓝图 draft 故事对应）

1. **自动适配器（`us-pack-distribute-adapters-telemetry` A1）**
   - 只在目标平台有稳定公开 API、可合规取得凭据时接入；
   - 发布结果写真实 URL/状态到 release 记录（持久化到 FACET PG），失败可撤回；
   - 优先评估：fd-pages（已有 CLI）、WorkBuddy 网站应用/轻量发布（若开放 API）、Codex Sites（若开放 API）、Claude Artifacts（若开放组织级 API）。
2. **遥测与归因（A2）**
   - 短链/二维码带 `releaseId`，记录浏览、打开、安装命令复制、调用事件，按 release 归因写入 FACET PostgreSQL；
   - 数据用于分发效果评估与后续 `pack.distribute` 决策模型训练；不把原始核心数据迁出 FACET。
3. **管理面与撤回**
   - release 列表、状态、过期/撤回、审计；`pack.distribute` 作为平台 Ability 通过能力库发布与挂载。
4. **多语言与品牌素材**
   - 英文/多语言页面与品牌模板（Brand Pack），但保持「不编造数据、不绕过合规闸」。
5. **与模型训练/决策模型的连接**
   - 将「什么受众 × 什么目标 Harness × 什么页面/文案 → 打开/安装/调用」沉淀为结构化样本；
   - 先在离线评测中验证，再考虑微调或决策模型；不在本能力内硬编码模型逻辑。
