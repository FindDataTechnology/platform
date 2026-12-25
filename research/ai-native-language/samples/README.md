# ai-native-language kernel samples

原文片段来自：

- 个人所得税预扣率表（综合所得适用）/ 速算扣除数解释片段（`tax.*.ainl`）；
- 量刑档位解释原文片段「判处三年以上十年以下有期徒刑」（`sentencing.*.ainl`）。

`*.undisambiguated.ainl` 为未消歧版本，`diagnose.mjs --samples` 逐条断言三类诊断码
`MODALITY_AMBIGUOUS` / `BOUND_UNSPECIFIED` / `DIALECT_LEAK` 每码至少红一次；`*.disambiguated.ainl`
为显式声明后的版本，断言零诊断。与 `diagnose.test.mjs` 的负例自证共同证明检查器不恒红。
