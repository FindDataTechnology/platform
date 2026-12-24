---
stories:
  - us-rbac-single-decision-point
  - us-rbac-role-inheritance
  - us-rbac-packs-compat
  - us-rbac-directory-permissions
  - us-rbac-business-api
  - us-rbac-crud-generation
  - us-rbac-live-revocation-audit
  - us-rbac-api-projection
---

# agent-rbac-decision-point — 一颗裁决点 + 策略/决策面 + /api 写闸

（蓝图故事：`product-blueprints/agent-rbac.yaml` 八条；用户 2026-12-18 定方向「智能体权限管理 + 权限管理与 API 分层」，2026-12-24 19:5x 追问「这块很重要，我不知道你现在有没有完成」，并拍板「直接接手，走 Tide 特殊流程，我马上要用」。）

本 change 只做**地基**：让「主体 × 动作 × 资源 → allow/deny」有唯一答案，且这笔答案落成可检索的记录。岗位继承、packs 交集、目录强制、业务 API 接入、CRUD 生成、双视图投影留作后续切片，见 tasks.md 第 3 节。

## Why（2026-12-24 逐点核实）

| 现状 | 证据 |
|---|---|
| 权限散在五处，各判各的 | `ADMIN_GROUPS`（facet/index.js:398）、registry 组∩scope、pack `allowTools`、public-facing deny 集、只管表现层的 role-system —— 蓝图 `agent-rbac.yaml` problem 段自陈，本轮 grep 复核仍在 |
| 没有任何统一裁决实现 | 全库 `grep -rn "openfga\|spicedb\|casbin"` 只命中蓝图注释与 `package-lock.json`；`lib/agent-authorization.js` 只有 105 行、3 个策略开关（`auditorMayReadDeputyQueue`/`delegateMode`/`summonAutoAccept`） |
| 蓝图之外一张卡都没派 | `grep -rn "us-rbac-"` 除蓝图自身零命中；`ls openspec/changes \| grep -i rbac` 为空 |
| 「能力视图」与权限无关 | `lib/capability-layer.js` 是 origin/visibility/scope/mutability 四轴的能力清单推导，不接权限输入、不出 allow/deny |

## 落地形态

**纯函数裁决点** `lib/rbac-decision.js`
- `evaluate({principal, action, resource, policies, defaultEffect})` → `{verdict, decision, enforced, policyId, mode, reason}`
- 判序固定：主体匹配 → 动作匹配 → 资源匹配 → **deny 优先** → allow → 默认档
- 资源只支持三档模式（`*` / `prefix:*` / 精确），**故意不支持正则**：策略是给人审的
- 入参缺失不抛异常、走默认档并写明原因；未知 action **fail-closed**
- 策略由调用方每次传入、**进程内不缓存** —— 这正是「撤销下一请求即生效」的实现前提

**策略/决策面** `facet/rbac-routes.js`
- 表 `rbac_policies`（软删 `revoked_at`）、`rbac_decisions`
- `GET/POST /api/rbac/policies`、`DELETE /api/rbac/policies/:id`、`GET /api/rbac/decisions`、`POST /api/rbac/check`（预演，不落库）
- 保存面复用 `validatePolicy`，未知 action / 非法 effect / 非法 mode 具名 400，不静默补默认

**运行时闸**
- `app.use(rbacMiddleware(...))` 拦 `/api` 写方法（POST→create、PUT/PATCH→update、DELETE→delete），排除 `/api/rbac/*`
- 默认档 `allow`：一句话没配也照旧跑，每条记 `default-allow`，于是「谁在裸奔」可读
- 策略 `mode=shadow` 只记录不拦，`enforce` 才真拦 —— 不做一次性 fail-closed 切换（那会把没配策略的服务全打死）
- 策略读面 800ms 超时 → 熔断 30s → 走默认档并把降级原因写进 reason；审计写失败不影响业务

**可见面** `#/rbac`
- 活策略/强制档/影子档计数、新建策略表单、策略表（可一键切影子↔强制、可撤销）、决策记录流（按主体过滤）
- 顶部常显「当前默认档：放行」，不把收编期的既有事实藏起来

## 边界（本轮不做，写明）

- 团队→岗位继承与「只许收窄」：`principalMatches` 已支持 team/owner 归集，但**没有**岗位级 deny 压 team allow 的链路测试与策略生成面
- packs 与既有四层闸的交集：未接
- 目录读改运行时强制：未接（当前闸只覆盖 HTTP 面）
- 传统业务 API 动作级接入、AI 生成 CRUD 内嵌裁决：未做
- 双视图投影（`us-rbac-api-projection`）：本 change 只补了故事，未实现

## 验收（本轮实测，运行中的 facet 3155）

`POST /api/mypacks` 基线 501 → 建 `enforce` deny 策略 → 403 `RBAC_DENIED` → 决策记录可查（含 revoke 前后相反判定）→ 撤销 → 恢复 501。
`node --test test/rbac-decision.test.mjs` 11/11。
