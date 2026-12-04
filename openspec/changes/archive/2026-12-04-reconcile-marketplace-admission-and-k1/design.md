# Design — reconcile-marketplace-admission-and-k1

## 决策

采纳 (b) 可见性准入。`marketplace.json` 收录判据 = `¬unlisted ∧ visibility=public`；策展（`category`/`featured`）只作为条目呈现字段。

## 依据

1. **一次已被证据推翻的旧决策**：2026-11-20 `7849cec9f` 明确把判据从 `category ∨ featured` 改为可见性，并记录：旧判据静默丢掉 16 个 public、可安装的包（13 个 facade），且 G1 对账门拿两个用同一错判据的实现互比，永远相等（常年假绿）。恢复 (a) 会重现该缺陷。
2. **规范内部一致性**：`pack-marketplace` spec「Packs carry a curation category and featured flag」明写「Curation state SHALL be presentation-level only」。策展决定分组/精选呈现，不决定材料能否进目录。
3. **浏览面同口径**：匿名浏览面本就是 public-only；marketplace.json 作为同一 listing 的机器面，必须同口径，否则「浏览看得到、市场清单看不到」。

## 做法

- `facet/marketplace-json.js`：文件头作用域注释与 `loadListedPacks` 规则注释由「admission = curated」改写为「admission = visibility」，与函数体既有注释统一。
- `docs/facet-wanxing-roadmap.md`：5.2 行、5.2 闸、K1 三条改判为可见性准入，删「收敛到已策展」。
- `openspec/specs/pack-marketplace/spec.md`：就地纠正「Claude marketplace manifest endpoint」需求与「One command / Uncurated / whitelist」三个 scenario。该需求此前与同 spec 的 presentation-level 需求及实现三方冲突；不修则规范裁判仍强制旧口径。`skip_specs: true` 保持（无 delta，主 spec 直接对齐）。
- `scripts/test-facet-marketplace-json.mjs`：新增「口径防漂移」测试——行为锚（未策展公开包必须入列）+ 文本锚（代码注释/roadmap/spec 不得再声称策展准入）。

## 红绿

红（旧态）：新测试在 `marketplace-json.js` 注释仍声称 `admission = curated` 处失败（推而广之 roadmap 的「收敛到已策展」与 spec 的 `lists public curated packs` 同样为红）。
绿（改后）：7/7 通过，行为与三处文本一致。

## 风险 / 非目标

- 不改浏览面策展、不改其它机器面、不改白名单覆写语义。
- 真机 marketplace.json 155 条含 30 条未策展，本就符合可见性准入；本次不重出片，仅代码注释/文档/测试/spec 对齐（运行时行为零变化）。
- 若未来真要「市场面只收策展」，须作为新 change 重新裁定并同时回改 spec/roadmap/注释/测试。
