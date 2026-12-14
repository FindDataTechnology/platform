# Proposal

## Why

归档件 `2026-10-12-lex-platform-v1` 于 2026-10-12 按「契约不超前于现实」原则归档：其 27 项已全部完成，5 项依赖首客户 / 外部资源的义务从 spec delta 裁剪撤下，tasks.md 归档说明与四份主 spec（`lex-model-assets` / `lex-private-distribution` / `lex-mcp-surface` / `fd-find-data-business-mcp`）的边界注记均明确移交 follow-up change **`lex-private-distribution-full`**。

本 change 即该 follow-up。截至 2026-12-06 对 `gitee/main`（`de59d3b1` 或更新）复核：

- 在途 change（`onboard-commitment-market-solution`、`restore-solution-distinctiveness`、`wenshu-cause-filter`）与全部归档件**均未执行**这 5 项；仓库内检索 `AWQ` / `GGUF` / `全栈入包` / `重装式升级` / `Qwen3-Embedding-0.6B 本地化` / `供给收敛` 无对应落地记录。
- `wenshu-cause-filter/design.md`（2026-12-06）仍写明「business 别名正式退役不在本 change；退役由 `lex-private-distribution-full` 承载」；`finance-legal-value-realization/design.md` 亦把 business 法律域退役挂在本 change 名下。
- 即这 5 项义务今天仍然存在，但此前没有任何台账承接；本 change 先把义务立账，前置门槛满足后再按 tasks 执行。

归档件记录的原始卡点（逐条保留，作为前置取证基线）：

1. **量化产物试做（原 1.6）**：阻塞于 ① 1.5 lineage 审计未过、出货门槛未解；② 需 80GB+ GPU（本机 8GB 内存不可行）；③ box 可达性未证实。正确次序=先重训干净数据版（单卡可训，原训练单卡约 14h）再量化，未重训前量化无意义。部分进展：`xingyan-research-line`（2026-10-18/19）对 judge_c 训练集做了输入侧重审——泄露率 0%，但 verdict 侧仍为机器自评未人工复核、被丢弃子集存在非随机 fail 偏置；drafter_a 与干净数据版重训未见落地记录。
2. **全栈入包（原 6.4）**：挂起至首客户 / 资源触发；模型产物部分受 lineage 审计门槛阻塞（spec 自动拦截），届时交付介质 / 机器 / 许可审核才有依据。
3. **重装式升级演练（原 6.5）**：随 6.4 挂起。
4. **embedding 本地化（原 6.6）**：随 6.4 挂起；现役法律库向量由 SiliconFlow `Qwen3-Embedding-0.6B`（1024 维、plain chunk text）建成，本地化须对齐该口径。
5. **法律域供给收敛（原 7.2）**：随 7.1 双跑观察；收敛动作（wire 客户导流 / 工具下线）需与 wire 线协调，非单变更强制。

## What Changes

严格覆盖归档件 `2026-10-12-lex-platform-v1` 的 5 个未勾项，不多不少（编号沿用归档件移交标注）：

- **模型量化产物试做（原 1.6，移交本 change task 1.1 / 1.2）**：重训后的干净数据版 adapter 产出 AWQ / GGUF 量化产物，打通 vLLM / llama.cpp 私有推理路径一次；附 A/B 对照评测。前置=lineage 门槛复核通过、干净数据版重训完成、GPU 与 box 资源到位。
- **embedding 本地化（原 6.6，移交 task 2.1）**：`Qwen3-Embedding-0.6B` 权重随交付包提供，替换 SiliconFlow 外部 embedding API 依赖；验收=离线环境法条语义检索可用，向量口径与现役法律库对齐。
- **全栈入包（原 6.4，移交 task 3.1）**：壹座本地拓扑 + LawBench 应用栈 + legal MCP + 模型产物 + sidecars 进入版本化 bundle，单机 docker-compose 一键安装；验收=隔离环境（无外网）法条 / 类案检索与合同生成可用。
- **重装式升级演练（原 6.5，移交 task 3.2）**：版本 N→N+1 升级演练；验收=升级后客户数据（语料 / 生成物 / 配置）完整保留。
- **法律域供给收敛（原 7.2，移交 task 4.1）**：观察期结束、与 wire 线协调完成后，lex 入口为法律域对外唯一推荐供给；business-mcp 法律工具仅服务其存量客户，新客户不再经其开通。

## Capabilities

### New Capabilities

（无。本 change 不新增能力，只承接归档件裁下的既有义务。）

### Modified Capabilities

（无——本台账立项不新增、不放宽、不收窄任何既有 REQUIREMENTS，故 `skip_specs: true`。义务对应的 spec delta 在各任务执行时随落地另立；未来 delta 的落点规格为 `lex-model-assets`、`lex-private-distribution`、`lex-mcp-surface`、`fd-find-data-business-mcp`，归档边界注记在收口任务 5.2 更新。）

## Impact

- **代码 / 制品**：`fd-lex`（交付包构建器、compose 拓扑、升级脚本）、`fd-legal-search-mcp`（本地 embedding 接入与离线检索路径）、模型产物（重训 adapter / 量化权重 + 评测报告）、`fd-find-data-business-mcp`（法律域下线，需 wire 线协同）。
- **资源前置**：80GB+ GPU（量化 / 重训）、box 可达性证实、首客户触发的交付介质 / 机器 / 许可审核；上述任一未到位，对应任务保持挂起并如实标注阻塞，不提前宣称交付。
- **跨线协同**：wire 线存量法律客户导流与工具下线窗口；registry 聚合 401 凭据面已由 registry 线解决（归档 7.1 注记）。
- **不受影响**：LawBench 开源进程与其仓（仅走 HTTP / MCP 契约集成）；壹座 packs 机制与萬星品牌；云端已上线的 lex 平台面、控制台与计量结算链。

## Assumptions / Non-Goals

- **Assumptions**：归档 7.1 灰度双跑结论继续成立；归档 1.5 lineage 审计报告与 `xingyan-research-line` 重审结论是模型出货判断的基线事实；现役法律库向量口径（0.6B / 1024 维）在本地化前不整体换模型。
- **Non-Goals**：云端 GPU 推理与模型 API（仍列 v1.x）；企业级运维套件（原地升级 / 灰度 / 多节点）；文书包 175GB 全量选集口径（首文书包客户项目时定）；LawBench 仓改动；不新增归档 5 项以外的产品需求。
- **台账纪律**：本 change 是义务台账。各任务在前置门槛（审计 / 资源 / 首客户 / 观察期与跨线协调）满足后执行；门槛未满足时任务保持未勾，验收不得引用云端或在线环境代替隔离环境实测。
