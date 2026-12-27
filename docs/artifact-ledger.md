# Artifact Ledger — 产出物账本与人类协作面

> Card 是执行态最小单元（调度 / 依赖 / 权限 / 状态）；**Artifact 是人侧成果载体（可读、可评、可追溯、可复用）**。本模块把“产出物”提升为一等对象，与 Card 分层。

## 为什么需要它

- 执行台账回答“谁在跑、跑到哪”，但不回答“人现在应该看什么、信什么、批什么”。
- 架构图、规范、报告、证据包、交互页在长期迭代里需要：稳定 id、版本/revision、状态、来源与证据、新鲜度、评审记录与发布门禁。
- 内容一改，旧审批必须失效——否则“看过 v1 的印象”会误批 v2。

## 契约（`lib/artifact-ledger.js`）

- schema：
  - `work-artifact/1`：`id / kind / title / summary / audience / status / version / revision / renderer / contentType / content / path / url / sources / evidence / tags / owner / metadata / checksum / contentChecksum / createdAt / updatedAt / publishedAt`。
  - `work-artifact-review/1`：绑定 `artifact_id + revision + version` 的 `decision`（`approve | reject | request_change | comment`）与 `note`。
  - `work-artifact-event/1`：`created / revision / status / reviewed / published / archived` 追加事件。
  - `artifact-ledger/1`：统计与摘要 schema。
- `kind`：`architecture / spec / diagram / document / report / dashboard / evidence / interactive / code / release_note / asset / other`。
- `audience`：`human / agent / both`。
- `status`：`draft / in_review / approved / changes_requested / published / archived`。
- 渲染器注册表：`markdown / diagram / html / image / evidence / json / pdf / code / link`，按显式 `renderer` 或 `kind + contentType + content/path/url` 自动推断。
- 版本规则：内容指纹（semantic checksum）变化 → `revision + 1`、`version` 默认 `rN`、状态回 `draft`、`publishedAt` 清空；旧 revision 的评审不参与当前状态计算；新产出物不能直接以 `approved/published/archived` 登记。
- 发布门禁：`canPublishArtifact` 先校验服务端 spec（`artifact-spec/1`，不合规返回 `ARTIFACT_SPEC_INVALID` + `fields/errors`），再要求未归档且当前 revision 的最新非 comment 决定为 `approve`；草稿保存不做 spec 校验（草稿随便改）。
- 新鲜度：有 `path` 时探测文件（存在、mtime、可选内容比对）给出 `ok / modified / missing`；无 path 有 url 为 `external`，否则 `unchecked`。

## 存储（`lib/artifact-ledger-store.js`）

- 共享本机 PostgreSQL 5432（`PG-only`，缺 PG 报 `ARTIFACT_PG_REQUIRED`）；连接复用 `resolveWorkNarrativePgUrl`（默认 `facet` 库）。
- 表：
  - `work_artifacts`（复合主键 `tenant_id + artifact_id`，内容 / 路径 / URL / sources / evidence / tags / metadata / checksum / created_by / updated_by / published_at）
  - `work_artifact_reviews`（`seq BIGSERIAL` 保证同毫秒顺序，复合主键 `tenant_id + review_id`，按 revision 绑定）
  - `work_artifact_events`（`seq BIGSERIAL` 追加审计）
  - `work_artifact_published`（线上快照，与 `work_artifacts` 的工作草稿行分离；改草稿只动工作行，显式发布成功才更新快照）
- 写操作在事务内带 `FOR UPDATE`；所有查询带 `tenant_id`，无跨租户路径。
- 草稿与线上分离：`saveArtifact` 改草稿递增 revision 但不动 `work_artifact_published`；旧版已发布行（切分前只有 `status='published'`）在首次读/改草稿前会先回填线上快照，避免草稿覆盖旧线上。
- `addReview`：拒绝非当前 revision/version；`reject/request_change` 置 `changes_requested` 并清 `published_at`；`approve` 置 `approved`（已发布态不降级）。
- `publishArtifact`：走 `canPublishArtifact`，未通过报 `ARTIFACT_SPEC_INVALID`（带不合规字段）或 `ARTIFACT_APPROVAL_REQUIRED`；归档报 `ARTIFACT_ARCHIVED`；只有成功才更新线上快照。

## HTTP（`facet/artifact-routes.js`，`artifact-api/1`）

需要登录（匿名 401）；tenant 解析与跨租户 403；缺 PG 503；校验 400；不存在 404；冲突 409。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/artifacts` | 列表 + `stats` + 摘要（过滤 `kind/status/audience/renderer/tag/q/limit`） |
| GET | `/api/artifacts/:artifactId` | 详情（含 content）+ renderer 信息 + reviews + events + freshness |
| GET | `/api/artifacts/:artifactId/draft` | 草稿预览（最新工作副本，`previewable: true`） |
| GET | `/api/artifacts/:artifactId/published` | 线上版本（最近一次显式发布快照） |
| POST | `/api/artifacts` | 登记 / 改草稿；新 201，变更 200（revision 自动 +1，不动线上） |
| POST | `/api/artifacts/:artifactId/reviews` | 评审当前 revision（`decision`, `note`, 可选 `revision/version` 校验） |
| POST | `/api/artifacts/:artifactId/publish` | 发布当前 revision（需结构合规且已通过评审） |
| POST | `/api/artifacts/:artifactId/archive` | 归档（归档后不可发布） |

## CLI（`facet artifact ...`）

```bash
facet artifact register --file architecture.html --title "Tide 产品架构" --kind architecture \
  --summary "一套底座，多种领域 Pack" --source goal:tide --evidence file:arch.png --tag architecture
facet artifact register --file artifact.json          # 描述文件（JSON）批量/可复现登记
facet artifact list [--kind architecture] [--status published] [--audience human] [--q 架构]
facet artifact show <artifactId>
facet artifact preview <artifactId>               # 预览最新草稿，线上版本保持旧版
facet artifact review <artifactId> --decision approve --note "通过"
facet artifact publish <artifactId> --note "发布"
facet artifact archive <artifactId> --note "被新版替代"
facet artifact stats
```

- 单行 JSON 输出；错误 JSON 落 stderr；参数错误退出码 2，业务/运行错误 1。
- 文件自动推断 renderer：`.html`→html，`.md`→markdown，`.svg`→image，`.mmd/.puml/.d2`→diagram；文本文件内容内联入账本（≤ 500000 字符），二进制只存路径。
- 租户/操作者：`--tenant`、`--actor`，或 `FACET_ARTIFACT_TENANT_ID` / `FACET_OPERATOR`；默认 `default` 与系统用户名。

## 人侧看板（`/artifacts`）

- 入口：`/artifacts`（`facet/web/public/artifacts.html`）；观测看板顶栏与内置 dashboard 目录（`BUILTIN_DASHBOARDS.artifacts`）均有入口。
- 布局：左侧筛选（类型/状态/读者/搜索）+ 统计卡（全部/人可读/已发布/待评审/需修改）；右侧详情。
- 详情：状态与评审徽标、renderer/owner/时间、来源/证据/标签、新鲜度说明、按 renderer 预览（Markdown 渲染、HTML sandbox iframe 可滚动、SVG/图片、证据 JSON、链接/代码）、评审按钮与说明、发布/归档按钮、评审记录与事件血缘。
- 评审/发布按钮实时调 API；内容变更后旧审批失效并在 UI 标明“需当前版本通过评审后发布”。

## 架构产出物 skills（`packs/architecture-artifacts`）

吸收 arc42 / C4 model / Structurizr DSL / ADR / Mermaid / PlantUML C4 / D2 / Backstage TechDocs 的最小纪律，提供 3 个技能：

- `architecture-artifact`：按 arc42-lite 8 节 + C4 + ADR 写架构成果，补 owner/sources/evidence，登记进账本并验证 `/artifacts` 可见面。
- `diagram-as-code`：按 C4 选视图，用 Mermaid / PlantUML C4 / D2 / Structurizr 编写与渲染图示，登记 diagram 产出物并挂 SVG/PNG 证据。
- `artifact-review`：按检查表审新鲜度/来源/证据/预览，绑定当前 revision 给结论，发布与归档。

结构校验：`node scripts/check-skill-structure.mjs --pack packs/architecture-artifacts --strict`。
manifest 校验：hydrate SKILL.md 后过 `validatePackManifest`（见测试/命令）。

## RBAC

`node scripts/rbac-host-wire-gen.mjs` 已把 `/api/artifacts*` 读写路由收编进 `lib/rbac-host-routes.js` 与 `rbac/services/facet-host.json`（actions：`artifacts-get / artifacts-post / artifacts-artifact-id / ...-reviews / ...-publish / ...-archive`）。

## 测试与验证

```bash
node --test lib/artifact-ledger.test.mjs facet/artifact-routes.test.mjs facet/cli/artifact-commands.test.mjs
node scripts/check-skill-structure.mjs --pack packs/architecture-artifacts --strict
```

真实运行：本机 PG `facet` 库 + `PORT=3399` 起 Facet，用 CLI 登记 `tide-architecture-intro`（v3），API 评审通过并发布；看板 `/artifacts#artifact=tide-architecture-intro` 截图验证列表、sandbox HTML 预览、新鲜度、来源/证据与状态。随后架构图升级 v4（协作面加入“成果与产出物”），同 id 重新登记触发 revision 2、旧审批失效，再评审发布。

## 已吸收的开源资料

- arc42 / arc42-template：https://github.com/arc42/arc42-template
- C4 model：https://c4model.com/
- Structurizr DSL：https://github.com/structurizr/dsl
- C4-PlantUML：https://github.com/plantuml-stdlib/C4-PlantUML
- ADR：https://adr.github.io/ · https://github.com/joelparkerhenderson/architecture-decision-record
- Mermaid：https://mermaid.js.org/ · D2：https://d2lang.com/ · LikeC4：https://likec4.dev/
- Backstage TechDocs：https://backstage.io/docs/features/techdocs/
- iSAQB ADOC：https://public.isaqb.org/curriculum-adoc/curriculum-adoc-en.html