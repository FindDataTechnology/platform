# Tasks — fix-mandate-write-preserves-deputy

## 1. 无损往返

- [x] 1.1 `legacyFieldsFromOps()` 补 `mode → enabled` 反向映射（advise→false，其余→true）
- [x] 1.2 确认 `deputyMemberId` / `routes` 在 v2 往返后不变（当前它们也被重置）
- [x] 1.3 单测：扁平启用 → v2 写 → 三项不变量全等

## 2. 路由与授权同源

- [x] 2.1 `routeForItem` 加 `if (!policy?.enabled) return "owner"`
- [x] 2.2 2.3 等价性用例仍绿（此时两视图对 enabled 已一致）

## 3. 守卫

- [x] 3.1 路由级用例：未启用委托的舰队升级 routine-ops → route=owner（不是 deputy 死项）
- [x] 3.2 证明能红：分别撤掉 1.1 与 2.1 ⇒ 对应用例失败
- [x] 3.3 既有套件全绿（mandate / delegation / orchestration）

## 4. 规格与实证

- [x] 4.1 `openspec validate fix-mandate-write-preserves-deputy --strict`
- [x] 4.2 归档并 validate `agent-personal-mandate --type spec --strict`
- [x] 4.3 出片并实证：镜像 `sha-389a5f7` 上产、四份同片、四 pod Ready；pod 内实测 `enabledForOpsMode`（advise→false / draft→true / act-silent→true）、`preserveUnmentionedLegacy` 只搬 deputyMemberId 不越界搬 routes、`routeForItem` 未启用返回 owner
