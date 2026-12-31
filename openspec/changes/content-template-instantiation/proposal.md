---
stories: [S-cp-template-instantiation]
---

# content-template-instantiation — 只改槽位数据就能套出五个模板 + 两档封面；缺槽位即中止不产半成品

## Stories

- `S-cp-template-instantiation` — 换一个主题只改槽位数据，就能套出钩子/预热/纯口播/标准片/结尾卡与 3:4、16:9 两档封面，且时长与比例符合清单；槽位缺必填字段时明确报出缺哪个槽位并中止，不产出半成品（`product-blueprints/content-production.yaml`）

## 为什么

模板库 `tide-video-preproduction/output/content/PROMO-TEMPLATES/template-manifest.json`（`promo-template/1`，v1.0.0）里已有 T01–T05 五个模板的时长/比例/槽位定义与两档封面，但「换主题实例化」只有 README 的三步说明，没有可执行的校验与产出：槽位数据缺字段时没有机器会喊停，也没有一份可验收的实例化计划（哪五个模板、几秒、什么比例、哪两档封面）。

## 做什么

1. **模板清单校验**：`validateTemplateManifest` 要求 `schema=promo-template/1`、`templates[]` 非空且每条有 `id/duration/aspectRatios`；不合法抛 `TEMPLATE_MANIFEST_INVALID`。
2. **槽位校验**：`validateTopicSlots(topic)` 逐槽位点名 `slot + field` ——
   `hook`（3 条变体 lines）、`body`（teaser.body_headline / body_sub）、`proof`（kind=real→source；kind=schematic→badge 含「示意」）、`cta`（cta_line1/2）、`voiceover`（teaser.voice ≥4 句）、`captions`（teaser.cues）、`cover`（title_3x4 / title_16x9）、`endcard`（wordmark / hierarchy / positioning / cta1+cta2）。
3. **实例化**：`instantiatePromoTopic({manifest, topic})` 校验通过才产出 `promo-instantiation/1` 计划 —— T01–T05 五个模板（时长与比例逐项取自清单；含 `audio-only` 的为 `kind=audio`）＋ `cover-3x4`（3:4，1080x1440）与 `cover-16x9`（16:9，1920x1080）两档封面。任一槽位缺失即抛 `TEMPLATE_SLOT_MISSING`（`details.missing` 全量列出，消息含「已中止，未产出任何半成品」）。
4. **对账**：`assertPlanMatchesManifest(plan, manifest)` 复核计划里每个模板的时长与比例和清单逐项一致、封面两档齐全，否则 `TEMPLATE_PLAN_MISMATCH`。
5. **CLI**：`scripts/instantiate-promo-topic.mjs --manifest <template-manifest.json> --topic <topic.json> [--out <plan.json>] [--json]` —— 成功才写 `--out`（临时文件 + 原子改名），缺槽位 exit 1 且不写任何文件；用法/读盘错 exit 2。
