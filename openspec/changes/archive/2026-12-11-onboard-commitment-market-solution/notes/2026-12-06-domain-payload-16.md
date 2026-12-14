# 4.1 领域载荷归一：16 域、`data-flow` 退役、CM 扁平轴（2026-12-06）

## 决策（已拍板，此处只记结果与依据）

- **canonical payload = 16 域；`data-flow` 退役，不补登记进账本。**
  依据：`domain-catalog.json`/`domain-dossiers.json`/`domain-demo-channels.json`/
  `domain-demo-readiness.json`/`domain-demo-readings.snapshot.json`/coverage 六账本
  0 命中；载荷自述 `state=absent`、`status.kind=internal`、`evidence.present=false`、
  `demo=null`、`externalLinkAllowed=false`；代码侧除自身载荷外零引用。
  **入站链接核查**：`grep -rn "data-flow" fd-official-web/src paas/web/src
  paas/facet/web/src` 仅命中 prose（locale 文案、组件注释）与该载荷自身，**无
  `/domains/data-flow` 链接**，故不加重定向；官网动态路由 `domains/[id].astro` 在域
  缺失时走「找不到」分支（404），接受。
- **`commitment-market` 补域级扁平轴**，让官网 `DomainDetail.astro:96-97` 零改动渲染：
  - `distinct = {zh: dossier.distinct, en: dossier.distinct_en}`
  - `solves[i] = {problem_zh, problem_en, evidence_zh, evidence_en}`（由
    `dossier.solves[].step/evidence` 映射，3 条）
  - `uses = []` + `uses_reason`（新域待策展，不盲抄能力域表）

## 落点（三个仓，均只推分支）

| 仓 | 分支 / commit | 内容 |
|---|---|---|
| `fd-infra-deploy` | `s73/41-parity-spike` / `1aac4c3c`（父 `e1d273e5`） | 生成器 `_derive_flat()` + 幂等判据修正；`notes/2026-12-06-domain-payload-16.md` |
| `paas` | `s73/onboard-41-payload` / `41e7aa91` | 两面 `public/domains.json` = 16 域统一载荷 |
| `paas` | `s73/41-cta-vocab` / `f7500dcb` | `DomainSolutionView.tsx`：`WORKSPACE_FACE_KINDS={workspace,console}` + `readSolutionAxes()` 兼容两种 distinct/solves 形状 |
| `fd-official-web` | `s73/onboard-41-payload` / `1a02293` | `src/data/domains.json` = 同一份字节 |

## 验收实测

| 项 | 结果 |
|---|---|
| `check_domain_render_parity.mjs` | rc=0：`✓ 三面渲染集合一致（16 个可展示领域，同一份载荷）` |
| `sync_domains_site.py --check` | rc=0：`✓ 一致（16 个可展示领域，3 处）` |
| 幂等 | 连续两次生成三面同 sha `ea2c0b7c6e0a`，sha 不变 |
| 内容守恒 | `faces` 31 条/14 域、`capabilities` 15 条、15 个共有域 `uses` 全保留；仅 education.demo、yizuo-platform.demo/uses_reason 三个无消费者键未带过 |
| 官网渲染 | `astro build` rc=0；`dist/client/domains/commitment-market/index.html` 与 `dist/client/zh/…` 均 `dd-distinct=1`、`dd-solve-problem=3`、`dd-solve-evidence=3`；`dist/domains/data-flow` 不存在 |
| SPA 详情 | SSR 19/19 PASS：三域中英 CTA 在、`domain-distinct` 不再抛 `trim is not a function`、CM 中英三段齐、负例（data-ontology）无 CTA |
| typecheck | `tsc --noEmit` 139 错，与基线 `3f999e2cf` **错误集合逐字相同**（零新增） |

## 4.1 勾选结论（S74 更正）

4.1 自身的两条判据（parity rc=0、三面同载荷且 CM 的 `dossier`/`backing` 一致）已满足。
S74 把三仓分支集成到 `fd-infra-deploy e6fa2eb8` + `paas edc6611bb` + `fd-official-web b333521`，
在 `/tmp/s74-root` 实跑 parity **rc=0**、`sync --check` **rc=0**、三面同 sha
`ea2c0b7c6e0a` 且二次生成不变，故**已勾 4.1**。4.2（构建三命令）、4.3（出片与线上验收）、
4.4（证据与回滚点）仍为 `[ ]`，不影响 4.1 的独立判据；能力轴仍 `check_capability_used_by.py`
rc=1/17 处，是 4.x 之外的账本缺口，不能拿载荷绿冒充整面绿。

## 遗留

1. `uses`/`capabilities` 需回填 `domain-dossiers.json`/`domain-catalog.json`，之后才能删
   carry-over 并让能力轴转绿。
2. `faces[].kind` 已统一为官网词表（`site/mcp/console`）；`f7500dcb` 已合入
   `s74/int-paas2 edc6611bb`（`WORKSPACE_FACE_KINDS={workspace,console}`）。
3. carry-over 弱化「已提交 == 账本派生」不变式（手改 `faces` 能熬过重生成），属过渡手法。
