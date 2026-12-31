---
stories: [S-cp-naming-discipline]
---

# content-naming-discipline — 对外文案口径机检：旧口径逐句点名并给合规替代，检查器自带必红负例

## Stories

- `S-cp-naming-discipline` — 所有对外文案在一处口径下被机器检查：旧「六大领域都有现成的方案」这类封闭表述被点名并给出合规替代表述；全部物料按新口径改写后退出码 0，检查器自带必红负例证明它会响（`product-blueprints/content-production.yaml`）

## 为什么

统一口径只写在 `00-README.md` 的「发布前核对」节里，靠人记：真实发布文案 `01-多平台发布文案.md` 第 112、300 行仍写着「电商、ERP、交易、内容、客服、数据六大领域都有现成方案」，而口径要求的说法是「提供数百个 Ability、角色和 Pack，覆盖……等领域」。旧口径随复制粘贴流到新物料，人工核对抓不全。

## 做什么

1. **规则表**（`NAMING_RULES`，规则版本 1，来自 `00-README.md`「统一口径」）：`six_domains_closed_claim`（封闭式「六大领域都有现成方案」→「千面 FACET 提供数百个 Ability、角色和 Pack，覆盖电商、ERP、交易、内容、客服、数据等领域」）、`claude_md_filename`（CLAUDE.md → AGENTS.md）、`sqlite_legacy`（SQLite/TIDE_DB/~/.facet/tide.db → PostgreSQL 台账）、`sdd_bdd_as_umbrella`（BDD/SDD → 规范驱动开发 NDD）、`global_first_claim`（全球第一 → 全球领先 / 全球有竞争力）、`internal_model_terms`（概率推演/决策模型/JEV → 不对外提及）。
2. **按句扫描**：`evaluateNaming(text,{source})` 命中给 `rule/label/literal/line/sentence/replacement`；句中带「不要/避免/不再/不写/不对外/旧口径」等说明性否定语的引用不误报（如「不要写成 CLAUDE.md」）。
3. **批扫与 CLI**：`checkNamingFiles(paths)`、`listMarkdownFiles(dir)`；`scripts/check-content-naming.mjs --dir <目录> | <文件...> | --self-test [--json]`，干净 exit 0、违规 exit 1、用法/读盘错 exit 2。
4. **自带必红负例**：`NAMING_SELF_TEST_SAMPLE`（含「六大领域都有现成的方案」）必须被 `evaluateNaming` 命中，`runNamingSelfTest()` / `--self-test` 命中才 exit 0，否则 `NAMING_SELF_TEST_DID_NOT_FIRE` 报错。
5. **真实跑**：对 `tide-video-preproduction/output/promo-materials` 7 个 md 运行 exit 1，点名 `01-多平台发布文案.md:112` 与 `:300` 两处「六大领域都有现成方案」并给合规替代。
