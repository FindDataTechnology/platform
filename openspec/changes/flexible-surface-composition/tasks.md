# Tasks

## 1. 可变更性轴（capability-layer 第四轴）

- [ ] 1.1 在 `lib/capability-layer.js` 顶点加 `MUTABILITY = ["locked","forkable","editable","owner-only"]` 与 `defaultMutabilityFor(origin)`（pack→locked，其余按声明），验证 `scripts/test-capability-layer.mjs` 的轴枚举断言通过
- [ ] 1.2 改 `evaluateCapabilityWrite()`：按条目 `mutability` 逐条判定（locked 拒/forkable 落 scope=local 带 lineage/editable 接受/owner-only agent 落待审）；`origin==="pack"` 无非显式 mutability 时仍拒；验证新增单测覆盖四档 + 向后兼容（无 mutability 的 pack 条目仍被拒）
- [ ] 1.3 在条目标准形状 `entry()` 里带上 `mutability` 字段（缺省按 origin 推），验证三种作用域推导结果都含该字段且形状一致

## 2. surface spec 校验器（零依赖）

- [ ] 2.1 新建 `lib/surface-spec.js`：校验 `{id,audience,items[],layout[],mutability,authored_by,version}`，禁取数方式复用 `console-blocks-spec` 的 `FORBIDDEN_DECLARATION_KEYS` 逐层查；验证单测覆盖合法通过 + 携带 url/endpoint/query 被拒 + 缺必填字段被指名
- [ ] 2.2 加 `surface-spec.test.js`，验证 `audience` 闭集、`layout[].block` 必须引用已注册块 id、`items[]` 引用形状合法
- [ ] 2.3 `lib/pack-pillars.js::deriveDashboard` 输出追加标记「此为默认 surface spec」（形状不变），验证既有 pillar 派生单测仍绿、输出逐字节兼容（缺省时）

## 3. 候选存储与 AI 编排入口

- [ ] 3.1 新建 surface 候选存储（复用 `skill-evolution` 的候选存储模式，版本化 + 审计），验证候选可落库、带证据三元组、缺证据结构化拒绝
- [ ] 3.2 新建 `server/surface-routes.js`：候选列表/详情 + accept / lock / fork（owner 手势，照 `skill-evolution-routes.js` 的 auth 语义），验证 REST 测试：AI 侧不可达 accept、owner 可接受后生效 surface 变化
- [ ] 3.3 新建 `server/surface-mcp.js`：唯一工具 `surface_compose`，stdout 只出 JSON-RPC、只打 `/propose`（照 `persona-evolution-mcp.js`），验证工具列表只含一个动作且调 accept 路径非法
- [ ] 3.4 端到端：agent 提议 → 候选落库 → owner accept → 读面呈现覆盖后 surface 且标注「已覆盖」，验证一条脚本覆盖此链

## 4. AI-to-AI 分享授权

- [ ] 4.1 新建 `lib/share-grant.js`：校验 `{grantId,surfaceSpec,itemRefs[],audience,expiresAt}`，投影复用 `projectForAudience()`，验证不可见条目变 opaque 且过期授权读取时惰性失效
- [ ] 4.2 验证分享授权不触达 `market-revenue-share` 路径——读取一份 grant 后成交账无新增行（断言）

## 5. 市场投影读点核对（D1 风险封口）

- [ ] 5.1 grep 全部 `manifest.console` 读点，确认均经 `derivePillars.deriveDashboard`；凡直读 `console` 的读点改为经派生，验证改后 facet/壹座 两宿主读面输出一致
- [ ] 5.2 跑 `design-lint.mjs` + `check-locales.js` + web typecheck，验证无回归

## Workflow follow-up

- 归档前在 paas 真源 `gitee/main` 从 CI 验绿；出片走 `paas-release`。
- Archive the change after the project's review requirements are satisfied.
