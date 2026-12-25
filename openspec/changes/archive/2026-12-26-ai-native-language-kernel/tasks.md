# Tasks

## 1. 内核规格语言与解析

- [ ] 1.1 在 `research/ai-native-language/` 定内核行式语法（clause/modality/bound/extension 四类构造），写出 `kernel-spec.md` 规范文本，含情态、边界、扩展点三章
- [ ] 1.2 实现解析器原型 `parser.mjs`：文本 → AST，解析失败给行号不给猜测；配 `parser.test.mjs`（合法样本、含歧义样本、畸形样本各一组）

## 2. 检查器与三条诊断

- [ ] 2.1 `MODALITY_AMBIGUOUS`：一句承载两种以上情态时报歧义并列出候选构造；负例自证（显式情态后零诊断）
- [ ] 2.2 `BOUND_UNSPECIFIED`：「以上/以下」类区间未声明 `bound_inclusive`/`bound_exclusive` 即红；两个方向各一条负例（声明 inclusive 边界值命中、改 exclusive 后不命中）
- [ ] 2.3 `DIALECT_LEAK`：extension 块内标识符出现在内核区即红；负例：合法方言注册 → 内核检查零诊断
- [ ] 2.4 `diagnose.mjs` 聚合入口：`text -> Diagnostic[]`，`diagnose.test.mjs` 覆盖三条码的正负例

## 3. 真实法条红一次

- [ ] 3.1 用个税法速算表与量刑档解释的原文片段写内核规格样本（放 `research/ai-native-language/samples/`），检查器对未消歧版本必须红、对消歧版本零诊断
- [ ] 3.2 跑真实文本回归记录：每条诊断码至少有一次在真实法条文本上触发（附样本文件与诊断输出）

## 4. 验收

- [ ] 4.1 review：`openspec validate ai-native-language-kernel --strict` 通过；spec 三条 Requirement 均有对应实现与负例
- [ ] 4.2 verify：`node --test research/ai-native-language/`（parser + diagnose 全绿），并抽查 3.1 样本的诊断输出与预期一致

## Workflow follow-up

- 归档后：蓝图 `ai-native-language.yaml` 的 us-ainl-compile-time-disambiguation / us-ainl-kernel-dialect-seam 两条 story 标 verified；O2（黄金样本集）另起 change
