## Context

见 proposal 「Why」。要点：跨线契约 `caas-delivery` 已定「形态知识只有一个实现点」，
paas 的 `artifact-contract` 是它在对话 persona 面的 profile，必须从同一张表派生。

`lib/caas-forms.json` 已随 `add-caas-delivery-contract` 落地，是 finddata 根权威文件的
逐字节副本（sha 由 `fd-industry-data/scripts/check_caas_conformance.py` 校验）。

## Goals / Non-Goals

**Goals:** 形态词汇单源；新增形态只改表；守卫仍然证明「运行时会拿到契约」。
**Non-Goals:** 不改契约的**平台规则**（echarts/markdown 链接/data: 禁令/落库纪律）——
那些是本平台的，不是权威表的；不扩到另外三类 persona 的注入缺口（见 proposal 风险）。

## Decisions

### D1 派生的是词汇，不是整句

不把整段话塞进 JSON。权威表提供形态名与标签（`label_zh`），平台规则仍是代码里的
散文。理由：`data:` URI 禁令、资源库落库纪律这些是**本平台交付机制**的规则，放进
跨线表会让一张本该语言中立的表长出部署细节。

### D2 尾部追加形态清单

`（本平台可交付形态：纯文本 / 图表 / 文件 / 资产 / 链接）`——从表生成。
理由：让读者一眼看出这句话与表是否还一致；也让模型知道全集边界，减少编造形态。

### D3 守卫判据从「源码有这行」改为「调用点真调 + 函数真产出」

原守卫 grep 中文字面量，派生后那行不存在了。改成 import 真函数并断言其输出含三条
硬规则。更严：验证运行时会拿到什么。已实测摘掉调用点会红。

## Risks / Trade-offs

- **文案变长 40 字符** → 241，仍远低于「baseline-skill sized」；且尾部清单有实用价值。
- **守卫依赖 `lib/artifact-contract.js` 可被 import** → 它是纯函数零依赖，已在 CI 的
  `test:lib` 步骤里跑。
