# Proposal

## Why

M5 开门前置「marketplace.json 收录口径收敛到已策展、与浏览面一致」已被反转为「全量公开」，roadmap / 对账表 K1 仍挂旧判据 ✅：

- roadmap 5.2 前置与闸（`docs/facet-wanxing-roadmap.md:348,356,389`）：K1 原判据 = `公开 ∧ ¬unlisted ∧（category ∨ featured）`。
- 实际 `facet/marketplace-json.js:33-41`：代码注释明写「Admission is VISIBILITY, not curation」，规则 `!unlisted && visibility==="public"`；同文件 `:4/:28-29` 仍写「curated (category or featured)」——**文件自身注释互相矛盾**。`scripts/plaza-export.mjs:166` 记「category||featured 曾静默丢掉 16 个公开可装包」而改可见性。
- 真机 `GET /api/marketplace/marketplace.json`：155 条，其中 **30 条既无 category 也无 featured**（未策展包被收录）。这是 2026-11-20 一次刻意产品决策反转（注释自陈「both sides agreed on the wrong answer」），但 roadmap 与 K1 未同步。

## What Changes

二选一并记录裁定：
- (a) 恢复策展准入（`category ∨ featured`），与浏览面一致；或
- (b) 把 roadmap 5.2 前置与 K1 改写为「可见性准入」，删除「收敛到已策展」的过时判据，并统一 `marketplace-json.js` 的自相矛盾注释。

## 裁定：选 (b) 可见性准入（2026-12-04）

理由：2026-11-20 `7849cec9f` 已把收录判据**刻意反转**为「未 unlisted ∧ visibility=public」，并留下实测证据——旧策展判据静默丢掉 16 个公开可装包（13 个 facade），且 G1 对账门拿两个同一错判据互比永远相等（假绿）。`pack-marketplace` spec 亦明写「Curation state SHALL be presentation-level only」。浏览面早就是 public-only；策展是呈现信号（分组/精选），不是准入信号。恢复 (a) 会重犯已证伪的错误，并把 30 个公开可装材料重新藏起来。故裁定 (b)：代码行为（已是可见性）为准，反向修正注释/roadmap，并补漂移测试。

同时修正一处更深的自相矛盾：主 spec `pack-marketplace/spec.md` 的「Claude marketplace manifest endpoint」需求仍写「lists public curated packs / Uncurated public packs SHALL be absent」，与同 spec 的「presentation-level only」及 2026-11-20 决策冲突。本次一并把该需求与三个 scenario 改写为可见性准入（规范裁判与实现对齐）。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

`pack-marketplace`：仅就地纠正「Claude marketplace manifest endpoint」需求及其 scenario 的准入表述（无 delta 目录，`skip_specs: true` 保持——主 spec 直接改到与既有 presentation-level 需求一致）。

## Impact

- `facet/marketplace-json.js`（注释/准入）、`paas/docs/facet-wanxing-roadmap.md`（K1/5.2）。
- 影响人群：Claude 原生市场面消费方（收录口径）、里程碑审计口径。

**Non-goals**：不改浏览面策展；不改其它机器面。
