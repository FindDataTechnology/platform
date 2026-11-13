# Tasks — fix-precedent-grade-derivation

## 1. 纯函数

- [x] 1.1 `lib/precedent-grade.js` 加 `deriveOwnerGrade({ recommendation, resolution })`：无推荐 → owner-authored；选择≠推荐（含 reject 的 null choice）→ owner-authored；选择=推荐 → owner-approved
- [x] 1.2 单测：无推荐 / 选不同 / 选相同 / reject / 空值 / 与 `classifyProvenance` 的关系

## 2. 实时路径

- [x] 2.1 `server/routes/fleets.js` 主人拍板处：显式 `sourceKind` 仍走 `classifyProvenance`；未声明时用 `deriveOwnerGrade`
- [x] 2.2 注释改准：不再是「调用方声明」，而是「服务端可推就推，声明只作覆盖」

## 3. 守卫

- [x] 3.1 路由级用例：主人 reject（无 recommendation 匹配）→ `owner-authored`；主人 approve 选推荐值 → `owner-approved`；两者都**必须可引用**
- [x] 3.2 证明能红：临时把推导退回 `deputy-ruled` ⇒ 用例失败
- [x] 3.3 既有 `test-fleet-delegation.mjs` / `lib/precedent-grade.test.js` 全绿

## 4. 规格与实证

- [x] 4.1 `openspec validate fix-precedent-grade-derivation --strict`
- [ ] 4.2 归档并 validate `agent-fleet-decision-delegate --type spec --strict`
- [ ] 4.3 出片并实证：主人裁决一条后 `precedent_candidates` 出现行、常务岗 evidence 引到判例
