---
name: rbac-onboarding
description: 给任意业务系统（ERP、投研、Coding 等）接入或维护统一 RBAC：先读服务清单与接入文档，跑 rbac-onboarding check，补清单/挂清单业务闸或接入代理，按 shadow→enforce 切档并留证据。用户说接入权限/业务 API 切权限/内部系统按规则建权限/外部系统接 RBAC 时使用。
allowed-tools: Bash(node:*), Bash(tide:*), Bash(facet:*), Bash(git:*)
license: MIT
metadata:
  author: finddata
  version: "1.14.0"
---

# 业务系统接入 / 维护 RBAC（rbac-onboarding）
> **第 0 步：入口自检**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide` 逐级试；档位与降级见 `tide-onboard`。

统一口径：主体 × 动作 × 资源 × 条件 → allow/deny，只接 Facet 这一个裁决点。内部系统按清单构建、漏写路由就红；外部系统不改代码走接入代理。

## 入口分型
- 模糊进入（没点名流程，只说「给 X 加权限 / 接 RBAC」）：先按第 1 步表格判定场景，再走对应节。
- 明确点名（用户点名 `rbac-onboarding` 或指定第 N 节 / 切 enforce）：直接进入该节，不重走场景判断。

## 输入契约
- 参数缺省：未提供 `<service>` 时先跑 `node scripts/rbac-onboarding.mjs list` 推断候选；场景未点名时按第 1 步表格默认推断。
- 歧义 / 多个候选：列出候选并询问用户澄清，不猜服务、清单或切档目标。

**开工前必读**（不要凭记忆写字段）：
- `docs/rbac-service-onboarding.md`（规则 + 内外接入 + 切档 + 岗位分工）
- `docs/rbac-rule-layer.md`（五根条件、身份凭证、默认档、投影）
- `rbac/services/<service>.json`（目标服务当前清单）

## 第 1 步：判断场景
| 用户说 | 场景 | 走哪节 |
| --- | --- | --- |
| 新业务要接权限 / 按规则建 | 内部系统新接入 | 2 → 3 |
| 改了业务路由 / 加接口 | 维护存量清单 | 2 → 4 |
| ERP/投研/外部系统要切权限 | 外部系统接入 | 2 → 5 |
| 影子观察完了 / 要真正拦 | 切 enforce | 6 |

## 2. 先跑体检（只读）
```bash
node scripts/rbac-onboarding.mjs list
node scripts/rbac-onboarding.mjs check --service <service> --json --repos-root /Users/chengsishi/finddata
```

- `check` 非 0：先解决 `errors`（清单外的写路由必须先在清单声明，或按 `scan.exclude` / `scan.ignoreWrites` 显式豁免并说明理由）。
- 没有清单：`node scripts/rbac-onboarding.mjs scaffold --service <name> --domain <d> --kind internal|external --owner <o>`，再补全 actions / roles / scan / upstream。

## 3. 内部系统：清单 + 运行时闸
1. 清单 `actions` 覆盖每个真实路由；`kind` 按语义（`read/create/update/delete/call`，POST 读动作仍写 `kind: "read"`）；`guard.unmatched: "deny"`。
2. 挂 `createManifestBusinessGate({ manifest, authorize })`（Express，见 `lib/rbac-business-api.js`）或等价跨进程 `createFacetAuthzClient`；权限判断不写在业务 handler 里。
3. 角色模板落策略：`node scripts/rbac-onboarding.mjs plan --service <name> --json`，由管理员确认后写 `/api/rbac/policies`（CLI 不自动落库）。
4. 重跑 `check` + 对应单测；把命令与真实输出带回。

## 4. 维护存量
- 新写路由 → 先改清单 → 再改代码；不允许「先上线后补权限」。
- 读路由未声明只警告，写路由未声明是错误。
- 清单声明了源码里不存在的路由（stale）要清理，防止策略写在没有的路由上。

## 5. 外部系统：清单 + 接入代理（不改上游）
```bash
RBAC_IDENTITY_SECRET=… ERP_VERTICAL_API_URL=http://127.0.0.1:8090 \
  node scripts/rbac-proxy.mjs --manifest rbac/services/erp.json \
    --facet http://127.0.0.1:3155 --port 3190
```

- 清单 `kind: "external"`，`upstream.baseUrlEnv` 指向上游地址；代理把身份凭证原样送 Facet 验签、放行才转发、拒绝不碰上游、裁决点挂了返回 503。
- 上游无需信任 `x-facet-*`（代理转发时已剥离入口凭证）；若要二次校验可读 `x-rbac-verdict`。
- 允许轻改造的外部系统也可直接调 `POST /api/rbac/authorize`（`createFacetAuthzClient`），语义与代理一致。

## 6. shadow → enforce 切档（steward 门）
1. 默认起 `mode: "shadow"`：裁决照常落 `rbac_decisions`（`channel=business-api:<service>`）但不拦。
2. 观察 deny/allow：误拒先改策略/角色模板，不改裁决内核。
3. 切 `mode: "enforce"`（同步 `rollout.stage`，写日期）并重启服务/代理。
4. 实证三条：授权读 200；未授权写 403 且业务数据/上游未被触碰；撤销策略下一请求即拒。回滚 = 改回 `shadow`（或代理 `--mode shadow`）。

## 岗位分工（复用 Tide 七岗，不新设岗位）
- **planner**：拆卡（清单 / 策略 / 入口 / 验证 / 切档），每卡带清单路径和验收命令。
- **implementer**：维护清单、挂闸/代理、补角色模板；产出 `check` 绿。
- **reviewer**：查资源命名、写路由覆盖、无自造鉴权、条件进统一策略、fail-closed 分支；不接受先上线后补权限。
- **verifier**：跑 `check` + RBAC 单测 + 代理/闸实证，留命令、真实输出与决策日志。
- **steward**：唯一允许把 shadow 改 enforce 的门，核对 verifier 证据后落 `rollout.stage`。
- **proposer**：领域蓝图补接入 story；**dispatcher**：未过 `check` 的卡不派发。

## 状态分支
- **If `check` 退出非 0：** 先修 `errors`（补清单声明或显式豁免并写明理由），再重跑 `node scripts/rbac-onboarding.mjs check --service <service> --json`。
- **If `mode: "shadow"`：** 只观察 `rbac_decisions` 的 deny/allow，误拒改策略或角色模板，不改裁决内核。
- **If `mode: "enforce"`：** 核对授权读 200 / 未授权写 403 / 撤销即时拒三条实证，缺一则回退 `mode: "shadow"`。

## 输出契约（完成后报告）
- 报告：`check` 复跑命令与真实输出、当前 `mode` / `rollout.stage`、实测裁决记录与剩余风险。
- 收尾：重跑 `node scripts/rbac-onboarding.mjs check --service <service> --json` 并确认状态变化（errors 归零 / shadow→enforce）。

## Guardrails
- 不猜清单字段：先 Read 文档与现有清单；不把 `service` 写成与 `api:<service>/*` 资源不同的名字。
- 不把权限写在业务代码里（`if (role === ...)`）；不跳过统一裁决点。
- 不在默认档 / 身份边界上做静默降级：非法凭证 401、裁决点异常 503、未映射写 403。
- 不自动把清单切 enforce、不自动写策略库；这两步由 steward/管理员确认。
- 交付必须给 `path:line`、复跑命令与真实输出；未验证写清缺什么，不假勾。
