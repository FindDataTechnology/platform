# verification-scaffold-manifest Specification

## Purpose

ability 必须「可描述、不可实现」：manifest 只声明要求与契约，平台件通过 provider 绑定。绑不上就降级并标记，不整体阻断——否则用户件会因为平台换实现而整批失效。

## ADDED Requirements

### Requirement: acc-us-vs-ability-manifest-1 证据

六槽必填、实现字段硬拒绝、拒绝时零产物副作用。

#### Scenario: 六槽齐备通过，实现字段具名拒绝且不写产物

- **WHEN** 运行 `node scripts/probe-ability-manifest.mjs --story us-vs-ability-manifest --scenario acc-us-vs-ability-manifest-1`
- **THEN** 退出 0 并输出 `pass us-vs-ability-manifest.acc-us-vs-ability-manifest-1`：六槽齐备的 manifest 经 `validate` 返回 `ok=true` 且 `slots` 含六个键；缺 `paradigm` 返回 `ok=false`/`code=MANIFEST_SLOT_MISSING`/`path=paradigm`；带 `implementation` 返回 `code=MANIFEST_IMPLEMENTATION_FORBIDDEN`，以 `memory_config`、`rbac_policy`、`code`、`entry`、`handler` 逐个替换同样被拒；全部拒绝路径下临时目录写入前后文件清单一致（零产物）

### Requirement: acc-us-vs-ability-manifest-2 证据

provider 绑定缺失时只降级、不整体阻断，且降级等级是声明等级的子集。

#### Scenario: 绑定缺失降级为 degraded 而非 blocked

- **WHEN** 运行 `node scripts/probe-ability-manifest.mjs --story us-vs-ability-manifest --scenario acc-us-vs-ability-manifest-2`
- **THEN** 退出 0 并输出 `pass us-vs-ability-manifest.acc-us-vs-ability-manifest-2`：`requires.providers=[verifier,memory]` 在注册表只有 `verifier` 时 `resolve` 得 `state=degraded`、`binding_missing=["memory"]`、`effectiveGrades=["L1"]`，整体不等于 `blocked` 且不抛错；`effectiveGrades` 是 `grades` 子集且最高不超过 `L1`；`downgraded` 含 `memory`→`L1` 条目；补齐 `memory` 后同一 manifest 得 `state=ok` 且 `effectiveGrades` 等于声明 `grades`
