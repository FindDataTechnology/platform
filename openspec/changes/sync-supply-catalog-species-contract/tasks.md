# Tasks

## 1. 同步 spec 到 v3/七物种

- [ ] 1.1 `paas/openspec/specs/supply-catalog/spec.md`：把「exactly six / version 2」的 requirement 与 scenario 改为 v3/七物种（含 bench-asset），保留「版本可分支」语义；确保「facade 不是第七物种」的既有约束与 bench-asset 是独立物种不冲突（措辞区分）。
- [ ] 1.2 蓝图 `paas/docs/supply-domain-roadmap.md` F0：补注枚举已扩到含 bench-asset（版本化）。
- [ ] 1.3 若裁定 bench-asset 不算顶层物种：改代码从 `SUPPLY_SPECIES` 移除并回落 v2；二选一并记录依据。

## 2. 验收

- [ ] 2.1 真机 `GET /api/supply-catalog/species` 与 spec 文本一致。
- [ ] 2.2 文档内不再出现「exactly six/version 2」与线上矛盾。
