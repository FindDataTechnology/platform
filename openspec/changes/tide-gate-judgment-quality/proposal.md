---
story: none
story_exempt_reason: "gate 判据质量（lint 判据 + 红绿对照纪律）合并一条——机制面"
---
# Proposal: tide-gate-judgment-quality

## Why（2026-12-12，两处实证合流）

同一病根的两种表现——**判据不区分好坏，闸就形同虚设**：

1. **lint 不是任何卡的判据**（快照 32 red，b7 定性）：rg 交付（mig61-task-flow-reassign）
   带进 `noAssignInExpressions` lint error，快照 CI 才拦下。mte 的同一形态已被单独修过
   ——「同病修一漏一」当晚第二例。实施卡的 acceptance 只判单测/契约，lint 债要等到
   快照才暴露，修复成本放大一轮快照 + 一轮 CI。
2. **file-contains 判据无区分力**（dls 3.1 verify 实证）：acceptance
   `expect: "new Set(built.map"` 在该文件 3 处命中，其中 2 处修复前就在——字面命中
   与「修复生效」无关。真正的判别力来自红绿对照（回退修复 → 测试红；恢复 → 绿）。

两条纪律同源：**验收判据必须在修复前红、修复后绿**，否则它只是字符串命中。
mig61 系列的「测试意图不许改恒真」是同一纪律的第三面。

## What Changes

1. gate 增 `lint` check：对本卡改动文件跑仓内 lint 入口（tide 仓 scripts → `npx biome lint`），
   error 级即 block 并在 evidence 点名 文件:行；无 lint 入口的仓（python 等）记
   `not_applicable`（显式，不静默 pass）。
2. 计划校验（planCardSpecs / tasks.yaml 校验）增判据强度 lint：
   `file-contains` 类 acceptance 的 expect 若在 base sha 的文件内容里已存在 → 校验
   警告（WARN，不阻断：有些判据本来就是防回归）。**WARN 行带「回退修复它不会红」提示**，
   让写卡人/审核岗自己看到无区分力的判据。
3. （文档）radius 纪律写进 gate 的 usage 文本与 openspec 模板：验收判据的默认强度是
   「修复前红、修复后绿」；做不到的必须在卡里写明为什么留弱判据。

## 判据

- 人为带 lint error 的交付 → 卡 settle blocked 且 evidence 点名 文件:行。
- 干净交付 → lint: pass；python 仓 → lint: not_applicable。
- 对 dls 反例真跑：`new Set(built.map` 判据在 base sha 已存在 → 计划校验 WARN 命名该判据。
