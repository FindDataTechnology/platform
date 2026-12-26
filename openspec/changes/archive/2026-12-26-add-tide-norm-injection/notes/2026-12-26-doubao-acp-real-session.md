# 2026-12-26 doubao harness 真跑取证（任务 2.2）

工作树：`/tmp/tide-direction-exempt-wt`（gitee/main）
命令（本机豆包 ACP 官方 CLI，2.41.1）：

```
node facet/cli/facet.js chat \
  --harness doubao \
  --pack /Users/chengsishi/finddata/fleet-packs/tide/tide-coding-roles \
  --agent tide-implementer \
  --work /tmp/norm-doubao-work \
  --json \
  --prompt "请复述系统提示里的规范术语与硬约束：Pack 的 _Avoid_、集群主人 (_Avoid_)、硬约束共几条、第五条 subproject-task 的约束。"
```

## 通道确认

- harness 解析到官方 ACP 二进制：`/Users/chengsishi/.local/share/doubao-native/node_modules/.bin/doubao acp serve`
- 模型：`DeepSeek V4.1 Flash`，effort `max`
- 7 个 pack 技能正文全部解析（含 `tide-norm-carrier`，3379 字）；预算 used=22456/32000
- 实际发出的 system prompt 落盘：`/tmp/norm-doubao-work/.facet/pack/tide-coding-roles/tide-implementer/system-prompt.md`（38673 bytes）
  - `_Avoid_` 出现在第 365 / 370 / 373 行
  - `集群主人` 出现在第 372 行
  - `subproject-task` 出现在第 275 / 282 行

## 真会话结果

1. run1：`sessionId=facet-acp-my3lrdfi-9xllgl`，`elapsedMs=14938`，`ok:true`
   - 模型回答引用「功能集 (Pack)」的 `_Avoid_: 扩展包、bundle、插件包`
   - 回答「硬约束共 7 条」，第五条为 `subproject-task → 一子项目一任务`
2. run2：`sessionId=facet-acp-my3ls0o5-fosber`，`elapsedMs=26202`，`ok:true`
   - 模型直接照抄 `tide-norm-carrier` 原文：
     - `集群主人 (Owner)` → `_Avoid_: 用户、管理员、操作员`
     - `功能集 (Pack)` → `_Avoid_: 扩展包、bundle、插件包`
   - 硬约束共 7 条，第五条 `subproject-task`（一子项目一任务）

结论：豆包 harness 的真实 implementer 回合收到了 Facet 注入的规范承载技能，模型输出直接命中 `_Avoid_` 词汇约束与 `subproject-task` 硬约束，2.2 取证成立。
