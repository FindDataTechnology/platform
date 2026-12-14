## 0. 现状核对

- [x] 0.1 模板解析/导出已支持成员 harness（`server/fleet-template.js` MEMBER_RUNTIME_FIELDS + `exportFleetToTemplate`）。
- [x] 0.2 岗位行 `harness TEXT` 列与读写面齐备（`server/routes/fleets-db.js`）。

## 1. 解析与导出

- [x] 1.1 `MEMBER_RUNTIME_FIELDS` 含 `harness`；形状校验（非空字符串 ≤64）。

## 2. 导出

- [x] 2.1 `exportFleetToTemplate` 成员对象条件导出 harness。

## 3. 实例化期校验

- [x] 3.1 平台 `provisionFleetFromTemplate` / `upgradeFleetFromTemplate`：`deps.getHarness`
  查执行面，无则置空并记 `degraded[]`（新增单测覆盖）。— `server/fleet-provisioner.js:187-196`
  `landHarness`、`:226-228` 收集、`:350`/`:512` 输出 degraded；测试 `scripts/test-fleet-member-runtime-fields.mjs:106,131`。
- [x] 3.2 谦面 `buildStructure` 经 `parseFleetTemplate` 保留 harness（既有行为，未改校验）。
  — `facet/fleets-routes.js:651`（newMembers 带 harness）、`:671`（buildStructure 回读 `harness ?? null`）、
  `:875-876`/`:936`（声明写入）；免改（facet 已接受）。

## 4. 作者侧镜像

- [x] 4.1 `fleet-packs/tooling`：成员结构校验在平台侧（`parseFleetTemplate` 经 cast 链
  调用），Python 侧仅管 i18n 叠层，无成员字段白名单可改 —— 与平台同形，无需白名单。

## 5. 验收

- [x] 5.1 单测：`scripts/test-fleet-member-runtime-fields.mjs` 加宿主可执行/不可执行/未声明三例。
- [ ] 5.2 上线 ego（BLOCKED_ENV）：现役某岗设 ACP → 迭代铸版 → 新版本模板含 harness；在只有 dsh 的宿主安装 → 降级点名。
      验证时间：2026-12-07
      解除条件：需 live 双宿主（ACP + dsh）环境
      持有人：UNASSIGNED / 价值：still_needed（harness 继承语义需真机确认）