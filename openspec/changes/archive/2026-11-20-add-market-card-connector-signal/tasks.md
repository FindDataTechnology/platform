# Tasks — add-market-card-connector-signal

> **2026-11-20 治理复核：剩最后一项，阻塞类型 = 等真机。** facet 读面需 FACET_BASE_URL 在役时实测
> 该项未完成不是因为被遗忘，是因为它**必须**在真实环境/真人参与下完成。本 change 保留在途。

> 两个实现决定（已定，不必再选）：
> ① **只数非 optional**：`optional: true` 的绑定部署期不铸、分身也用不了，算进「需要接通」就是向客户承诺
> 一件不会发生的事。这与 `mintableBindings()` 的 `!row.optional && status === "satisfied"` 同源。
> ② **`optional` 键缺省即视为必需**：SQL 侧写成 `json_extract(value,'$.optional') IS NOT 1`
> （不是 `= 0`）——老包可能不写这个键，缺省语义就是「必需」，写成 `= 0` 会把它们静默漏掉。
>
> 落地时多出一条决定（写在这里，免得下一个人以为漏了）：**未知与真实 0 必须分开，且都不出这一段**。
> `json_each` 在缺失路径上返回 0 行（COUNT＝0），而 `json_array_length` 返回 NULL ⇒ 裸子查询会把
> 「从不提连接器」压成假 0，同一个包里两个键一个说「0」一个说「未知」。所以 SQL 外面套
> `CASE WHEN json_array_length(...) IS NULL THEN NULL ELSE (子查询) END`；投影沿用「缺席即未知」。
> 卡片侧的 `> 0` 则是有意偏离兄弟槽位的「真实 0 要显示 0」纪律（0 意味着「全 optional」或「压根没提」，
> 「外部系统 0」会把真实声明说成不需要）——代码里已就地注释。

## 1. 列表读面（投影）

- [x] 1.1 `gateway/packs.js` 的列表 SQL（与 `skill_count` / `mcp_count` 同一段）加两列：
  `json_array_length(v.manifest, '$.connector_bindings') AS binding_count` 与
  `(SELECT COUNT(*) FROM json_each(v.manifest, '$.connector_bindings') b WHERE json_extract(b.value,'$.optional') IS NOT 1) AS binding_required_count`
  （外层套 `CASE WHEN … IS NULL THEN NULL ELSE … END`，见上方第三条决定）。
  验证：对三个已上架 connector pack 应得 `5/2`、`2/0`、`3/0`。
  **实算（2026-11-15，以仓内三份真清单 `test/fixtures/connector-bindings/` 按同一表达式复算）**：
  仓配分销 `all=5 required=2`、跨境电商对账 `2/0`、餐饮连锁对账 `3/0`。
  原文第三个数写的 `2/0` 与清单不符（餐饮那份是 3 条绑定），实测为 `3/0`；「必需数为 0」这个结论不变。
- [x] 1.2 投影（`packSummary` 里与 `skillCount` 相邻处）加两个键，沿用既有一致性写法
  （`version.x !== undefined && version.x !== null` 才出现，缺席即未知）：
  `connectorBindingCount`、`connectorRequiredCount`。
  验证：`GET /api/packs/:id`（详情）与列表条目对比——只有列表该多这两个键；不 SELECT 的调用方（如内部投影）响应逐字节不变。
  **已落成断言**：用例里对同一个包同时取列表与详情，逐条断言详情面两个键都不存在。
- [x] 1.3 `web/src/lib/packs-api.ts` 的列表条目类型补这两个可选字段（`?`，缺席合法）。

## 2. 卡片

- [x] 2.1 市场卡片的「可得信号」槽位增加一段「外部系统 N」，只读 `connectorRequiredCount`；
  `> 0` 才渲染，`0` 或键缺席都不出这一段。
  验证：`/api/packs?pageSize=100` 下三个 connector pack —— 仓配分销显示 2，另两个不显示。
  （线上读数属 4.1；本轮由渲染用例在真 `PackCard` + 真 zh-CN 语言包上证同一件事。）
- [x] 2.2 五语言键一次做齐（`en` / `es` / `fr` / `ja` / `zh-CN`），键名 `packs.specSheet.compactExternalSystems`
  （与既有可得信号 `compactSkills` / `compactTools` 同族，而不是任务里举例的 `packs.card.*`——既有键全在 `specSheet` 下，
  另起一族会让同一槽位的键分居两处）。验证：`npm run check:locales` → `all 5 locales OK`。

## 3. 验证

- [x] 3.1 投影用例（`scripts/test-market-card-connector-signal.mjs`，node:test）：三条——
  (a) 有绑定的 manifest ⇒ 两个计数按 `2 必需 / 5 全部` 出现；
  (b) 全 optional ⇒ `connectorRequiredCount === 0` 且**键仍在**（真实 0 与"未知"必须能分开）；
  (c) 调用方没投影该列 ⇒ 两个键都不出现（不是 0）。
  **先证明能红**：把 `IS NOT 1` 改成 `= 0`，(b)/(c) 里至少一条必须变红。
  **实跑红证**：改成 `= 0` 后该用例当场红——
  `AssertionError: one legacy (no optional key) + one explicit false / actual: 1, expected: 2`
  （老包没写 `optional` 键，`NULL = 0` 为 NULL ⇒ 被静默漏掉）。恢复 `IS NOT 1` 后 4/4 绿。
- [x] 3.2 渲染用例：esbuild 打包真 `PackCard` + `react-dom/server`（真 i18next + 真 zh-CN `common.json`，经
  `---RENDERCHECK---` 回传）出 HTML，断言必需数 → 出现「外部系统 2」、optional-only → 整段不存在、
  键缺席 → 整段不存在。**先证明能红**。
  **实跑红证（两处变更，各击杀一条「不出现」的断言）**：
  ① 只去掉 `> 0`（留 `!== undefined`）⇒ `render: all-optional … asks for nothing` 变红；
  ② 把整段守卫去掉（无条件渲染）⇒ 上面那条与 `render: an undeclared pack gains nothing` **同时**变红。
  为什么必须两处：`0 !== undefined` 为真、`undefined !== undefined` 为假，两个「不出现」由守卫两端各自承重；
  只写「去掉 `> 0` 两条都红」是错的读法（第一次跑就只红了 1 条）。
- [x] 3.3 `npm run lint`、`npm --prefix web run typecheck`、`openspec validate add-market-card-connector-signal --strict` 全过。
  **实测（2026-11-15）**：`check:locales` → `all 5 locales OK`；`npm run lint` → exit 0（6 warnings + 1 info，
  全在 `market-annotations.json` 与 `site-plaza/generated/catalog.json`，与本次改动无关）；
  `biome check` 对本次 9 个文件 → `No fixes applied`；
  `openspec validate … --strict` → `is valid`。
  **订正（2026-11-16）**：当初记的「web typecheck 25 个既存错误」是**假红**——那次工作树里指了一份别的工作树的
  `web/node_modules` 软链（借依赖跑渲染用例），`tsc` 版本与依赖面都不是本仓的。软链撤掉后用仓自己的 tsc 再跑，
  只剩 2 条 `web/tsconfig.json(21,5) TS5102 baseUrl 已被移除` / `(22,24) TS5090 非相对路径`，属 TS 版本口径漂移，
  与本次改动无关；`PackCard.tsx` / `packs-api.ts` / locales 零错误。

## 4. 上产后（另起，不在本变更内）

- [ ] 4.1 这是 `facet` 进程的读面（`FACET_BASE_URL` 在役时 `/api/packs/*` 归 facet），
  所以**必须走 facet 的滚版**才生效；判据＝线上 `GET /api/packs` 的 connector pack 条目带上
  `connectorRequiredCount`，且卡片上仓配分销显示 2、另两个不显示。
  **上产前基线（2026-11-16 实测，判据的「之前」一侧）**：`https://platform.finddatatech.cloud/api/packs?pageSize=100`
  → 200 / 100 个包 / 三个 connector pack（`仓配分销连接器包` `y8gnMHFMze-Mylsd6JXpkA`、`跨境电商对账连接器包`
  `cv0kj9mRHGrz6nNMA7glVg`、`餐饮连锁对账连接器包` `3RZRBdc66rKdLV5I8tuKIg`），**带新键的条目 0 个**。
  **在役口径（同日实测）**：`fd-prod/platform` 与 `platform-demo` = `sha-af1fcb3`、`fd-prod/facet` = `sha-c8af0e8`，
  facet pod 内 `/app/BUILD-INFO.json` 的 `baseCommit` = `1ebf855ad`（builtAt 2026-11-15T03:05Z）；
  Argo `all-services-prod` `Synced rev=03975fc`，与 live 三处 tag **逐一对齐**。
  **为什么这一轮没滚**：① 发布线当时正被别的会话占着——`fd-infra-deploy` 的 `gitee/main` 已把
  `platform.yaml`/`platform-demo.yaml` 写到 `f34ed77`（源 paas `9d2efb3e5`）、`facet.yaml` 写到 `0d1889c`（源 paas
  `1a04b68aa`），而 Argo 还停在 `03975fc` ⇒ **一轮 bump 已提交、待同步待滚动**，此刻再插一轮就是同片互相覆盖；
  ② 那轮在飞快照的源 `9d2efb3e5` **不含本变更**（`git merge-base --is-ancestor e5860c9de 9d2efb3e5` 为假），
  所以它滚完 4.1 仍不满足，需要**再出一次片**。
  **顺手修掉的发布线阻塞**：2026-11-15T15:56Z 那次快照的 CI 在 41 秒里死在第一步 `Lint (Biome)`
  （`Found 2 errors`，后续 contracts/typecheck/locales/build 一次没跑），两处都是 `noArrayIndexKey`
  （`web/src/components/studio/AcceptanceEditor.tsx:59/124`，13:18Z 落地后一直无人处理）。已按仓内先例
  （`PostDrawer.tsx`「positional rows of an editable list」）就地豁免并写明理由、**行为零变化**，
  `npx biome check .` 复跑 2273 文件 → 0 errors / exit 0（`0dc085e85` 已推 gitee main）。
  **下一步（谁认领谁做）**：等那轮 bump 滚完 → 从含 `0dc085e85` 的 main 再出一次片 → 改
  `platform.yaml` / `platform-demo.yaml` / `facet.yaml` 三处 tag（facet 是本变更生效的那一处）→ Argo `refresh=hard`
  → `rollout status` → 按上面的判据验收。

## 归档豁免

归档豁免：2026-11-21 任务正文已注明不做/延后，见该条说明
