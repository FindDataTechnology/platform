# agent-rbac-decision-point — Tasks

## 1. 地基（本轮已交付）

- [x] 1.1 统一裁决点 `lib/rbac-decision.js`：主体 × 动作 × 资源 → allow/deny，同 schema 决策记录。
  > 判据：deny 优先压 allow；未知 action fail-closed；缺入参走默认档不抛；撤销（revokedAt）后不命中。
  > 验证：`node --test test/rbac-decision.test.mjs` → 11/11 pass（含 matchResource 三档、validatePolicy 具名拒收、team/owner 归集、影子档语义、decisionRecord 字段齐）。
  > 不缓存策略是「撤销即时生效」的实现前提，写在文件头注释里，不做进程内 memo。

- [x] 1.2 策略/决策 PG 面 `facet/rbac-routes.js`：表 `rbac_policies`（软删）/`rbac_decisions`，四读一写一撤一预演。
  > 判据：保存面复用同一 `validatePolicy`；非法策略 400 带 errors[]；撤销是软删（revokedAt）不物理删行。
  > 验证：`POST /api/rbac/policies` 传 `actions:["purge"]` → 400 `未知 action：purge（可选 read/create/update/delete/call）`。
  > 存储层 `createRbacStore({query})` 注入 query，单测不碰真库（与 lib/dispatch-policy 同一条纪律）。

- [x] 1.3 `/api` 写方法闸 `rbacMiddleware`：POST→create、PUT/PATCH→update、DELETE→delete，排除 `/api/rbac/*`。
  > 判据：默认档 allow 不炸既有链路；`mode=shadow` 记 deny 但放行；`mode=enforce` 才 403；策略读面 800ms 超时熔断 30s 且原因写进 reason。
  > 验证：真服务 3155 上 `POST /api/mypacks` 基线 501 → 建 enforce deny → 403 `RBAC_DENIED`（拦在 501 之前）→ 撤销 → 恢复 501。

- [x] 1.4 可见面 `#/rbac`（`facet/web/src/RbacView.tsx` + App.tsx 路由 + 五语言 `facetShell.entries.rbac`）。
  > 判据：活策略/强制档/影子档计数、新建表单、策略表（切档/撤销）、决策记录（按主体过滤）、顶部常显「当前默认档：放行」。
  > 验证：`node scripts/check-locales.js` → all 7 locale bundles OK；`npm --prefix facet/web run build` → exit 0。

- [x] 1.5 现场实测（运行中的 facet 3155，真 PG `127.0.0.1:5432/tide`）。
  > 验证：`POST /api/rbac/policies` 201 → `POST /api/mypacks` 403 → `GET /api/rbac/decisions?principal=owner%40local` 返回 3 条（含 verdict=deny 与 default-allow）→ `DELETE` 200 → `POST /api/mypacks` 501。

- [x] 1.6 蓝图补 `us-rbac-api-projection`（version 1→2，七故事变八故事）+ 校验通过。
  > 验证：`node scripts/check-product-blueprint.mjs product-blueprints/agent-rbac.yaml` → `OK — 8 story(ies), version 2`。

## 2. 待验（需要环境，不在本轮）

- [ ] 2.1 页面在真浏览器里点通（本机 8GB 只做构建，不做浏览器验收）。
  > 解除条件：CI 或真机环境打开 `http://127.0.0.1:3155/#/rbac`，签入态可见 tab，建/撤策略后端到端一次。

## 3. 后续切片（未开工，按依赖排）

- [ ] 3.1 岗位继承与「只许收窄」：团队策略 → 岗位策略，岗位只减不增；超范围保存具名拒收并点名字段（`us-rbac-role-inheritance`）。
- [ ] 3.2 packs 与既有四层闸取交集：pack `allowTools`/`toolkits[]` 与 RBAC 策略求交，不放大（`us-rbac-packs-compat`）。
- [ ] 3.3 目录读改运行时强制：文件读写进裁决，且 ACP 无权限请求面时如实呈现「未生效」而不是假装成功（`us-rbac-directory-permissions`）。
- [ ] 3.4 传统业务 API 动作级接入：403 跨系统可记，不只是进程内（`us-rbac-business-api`）。
- [ ] 3.5 AI 生成 CRUD 内嵌裁决：生成的资源与动作默认接入（`us-rbac-crud-generation`）。
- [ ] 3.6 双视图投影：同一策略渲染 Human 视图与 Agent 能力视图（资源 × 动作 + schema），MCP 工具由投影生成（`us-rbac-api-projection`）。
