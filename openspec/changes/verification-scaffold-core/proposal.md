---
stories: [us-vs-kernel-tri-state, us-vs-ability-manifest, us-vs-provider-contract, us-vs-label-signature, us-vs-domain-scan, us-vs-sample-fan]
domain: facet
---

# Proposal：AI-native 验证脚手架（判定核 · manifest · provider · 标签 · 扫描 · 样板）

## 背景

生成侧已经被 AI 化，瓶颈移到校验侧。`product-blueprints/verification-scaffold.yaml` 把这一判断收敛为六条故事：一个纯确定性判定核（三态 + 误差界 + 最弱环）、一份不含实现的 ability manifest 契约、五类 provider 化的平台件、只受标注不受许可的分发标签、一个四问领域扫描器、以及一个零配置样板（长尾轴流风扇首案）。

本 change 只做这六条故事的**最小可跑内核**：全部落在本地可复跑的 node 命令上，不接线上注册表、不接外部仿真引擎、不做图形化可见面。目的不是先做出「产品」，而是先把**判据**立起来——没有可执行 falsifier 的能力面不许进蓝图。

## 范围

- 判定核 `lib/verification-kernel.js`：claim/证据/误差界 → pass / fail / undetermined，组合取最弱环，父误差界不小于子件最大值。
- manifest 契约 `lib/ability-manifest.js` + `schemas/ability-manifest.schema.json`：六槽必填、实现字段具名拒绝、绑定缺失降级 `binding_missing`。
- provider 注册表 `lib/verification-providers/*`：memory / rbac / verifier(L0–L3) / ontology / paradigm-runner 接口固定，未实现等级显式 `undetermined`。
- 标签与签名 `lib/ability-label.js` + `scripts/ability-label-sign.mjs`：`platform` / `verified@L2` / `unverified` 三档可签可验，组合打 `weakest`。
- 领域扫描 `lib/verification-scan.js` + `scripts/verification-scan.mjs`：四问结论 + 两个死法（校验器拿不到 → 分层标注；目标不可测 → 要求签指标契约）。
- 样板与零配置入口 `samples/verification/fan-axial/*` + `scripts/ability-init.mjs`：一条命令生成样板并自检。

## 不在本 change 范围

- 不接入 `ability-layer` 注册表与线上解析（由 `ability-layer` 蓝图承载，v2 接）。
- 不自研 L2/L3 校验器实现，不引入外部物理引擎依赖。
- 不做图形化面板；v1 用户可见面 = CLI + 生成的样板工程目录。

## Stories

- `us-vs-kernel-tri-state`
- `us-vs-ability-manifest`
- `us-vs-provider-contract`
- `us-vs-label-signature`
- `us-vs-domain-scan`
- `us-vs-sample-fan`

## 验收目标

12 条 Given/When/Then 全部由仓内可复跑的 `node scripts/probe-*.mjs --story <id> --scenario <id>` 探针判定（`acceptance.yaml` 以 `command-succeeds` 声明，探针输出 `pass <story>.<scenario>`）。探针必须对反例给出区分力：缺证据 → `undetermined`、越界 → `fail`、篡改标签 → 验签失败、内容不可测 → `blocked`。不接受「只跑通 happy path」的探针。

## 风险与对策

- **自证风险**：探针与被测代码同包容易一起错。对策：探针里放反例（越界/缺证据/篡改），并要求不同态各自具名，happy path 单测不构成验收。
- **无法验的实现**：L2/L3 没有真实引擎可跑。对策：接口先固定、未实现显式 `undetermined`，绝不 fail-open；实测引擎接入留后续批次。
- **并行冲突**：六个包文件集不相交（kernel / manifest / providers / label / scan / sample 各自目录与探针），公共约定写在 `design.md` D1–D6，包内不互相 import 未落地的符号。
