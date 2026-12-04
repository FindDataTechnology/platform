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

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无（文档/口径同步；`.openspec.yaml` 设 `skip_specs: true`）。

## Impact

- `facet/marketplace-json.js`（注释/准入）、`paas/docs/facet-wanxing-roadmap.md`（K1/5.2）。
- 影响人群：Claude 原生市场面消费方（收录口径）、里程碑审计口径。

**Non-goals**：不改浏览面策展；不改其它机器面。
