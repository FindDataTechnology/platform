## Why

2026-11-11 11:05，平台侧的 `FD_MEMORY_DIGEST_MERGE_OWN_SHARED=1` 上产，**线上的记忆注入形状变了**：
一个回合不再按 own → shared 发两次 `/digest`，而是让服务端一次返回两个分区、统一预算、逐条带来源。
实测每回合请求数 3.05→2.00、每回合耗时 p50 8,831→5,883ms（`fd-infra-deploy` `tools/yongyi-digest-turn-cost.mjs`）。

问题在于**评测的 digest 臂没有跟着变**。`fd-memory` `scripts/eval-continue.mjs` 的 `digestBlock()`
只对一个 project 调一次检索与渲染（scratch root 里固定为 `agentEval`），也就是说它注入的是
**只有 own、没有 shared** 的块。而生产现在注入的是 own+shared 合并块。于是：

- 三臂门（v4 注入线解锁依据）测的**已经不是线上形状**；
- 合并带来的构成变化没有任何臂在测。实测注入总量基本持平（每回合 items+notes 8.2→7.9），
  但构成从 L1 回合日志转向 L2/L3 沉淀条目（items 2.2→3.3、notes 6.1→4.6，n=21）；
- 因此「合并是否降低续作质量」这件事**目前无证据**。它现在是线上的默认行为，却没有任何科学门看着。

这不是理论风险：合并让两个分区的标条目在同一个预算里竞争，优先级最低的条目会被挤出去
（同根同成员实测：合并块缺 5 行 own、3 行 shared，虽然总字符 1,593→1,782）。被挤掉的条目
如果恰好是回答该场景所需的那一条，续作质量就下降，而现有任何评测都不会报警。

## What Changes

- **新增两个对照臂**：`digest-merged`（own+shared 一次请求、统一预算、逐条来源标注）与
  `digest-split`（两段各一次请求、各半预算）。除分区分段与预算分配外，两臂其余完全相同。
- **夹具扩出 shared 分区**：场景前史可落在 own 与 shared 两个分区；且场景集 MUST 含
  **只有单一分区有前史** 的场景——否则测不到「另一分区把这一分区挤空」这个风险。
- **非劣判定入档**：两臂场景级配对，给「胜+平」比例与两指标平均分差设阈值；不达即判回归，
  指向平台开关回滚。裁决与既有三臂门**分列两条记录**，不混算。
- **不动既有三臂**：`none` / `titles` / `digest` 三个臂与其门阈值一字不改。

## Capabilities

### New Capabilities

（无。）

### Modified Capabilities

- `memory-eval`: 新增「合并/分读两态对照臂」与「非劣裁决与入档」两条要求；既有三臂门保持原样。

## Impact

- **fd-memory**：`scripts/eval-continue.mjs`（臂构建与判定）、`src/continue-scenes.ts`（场景类型与校验）、
  `fixtures/eval/continue-scenes.json`（场景集加 shared 分区与单分区场景）。均为评测代码，与生产路径隔离。
- **不动生产**：不改 `/digest`、不改 SDK、不改平台清单；跑评测用 scratch root，不碰生产数据。
- **成本**：一轮两臂 ≈ 场景数 × 2 臂 ×（1 次被评 + 1 次 judge）次模型调用；首轮可用 `--only` 取
  ≥12 场景（既定最小样本量）。
- **不做完的代价**：线上默认行为无科学门，回归只能靠人肉发现。
