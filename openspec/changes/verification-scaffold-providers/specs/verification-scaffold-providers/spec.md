# verification-scaffold-providers Specification

## Purpose

记忆、权限、校验、本体、范式执行全部按 provider 插件化：接口固定、实现可换。未实现的等级必须显式 undetermined，绝不 fail-open——这是「AI 是概率引擎」时唯一能守住的底线。

## ADDED Requirements

### Requirement: acc-us-vs-provider-contract-1 证据

同类 provider 两份实现可互换、返回结构一致，注册表可枚举实现 id，重复注册需显式 replace。

#### Scenario: 同接口两份实现互换后结构一致

- **WHEN** 运行 `node scripts/probe-verification-providers.mjs --story us-vs-provider-contract --scenario acc-us-vs-provider-contract-1`
- **THEN** 退出 0 并输出 `pass us-vs-provider-contract.acc-us-vs-provider-contract-1`：`memory` 类注册 `local-json` 与探针自带 `in-memory` 后 `list("memory")` 同时枚举两个 id；同一组 `read/write` 参数下两次返回对象键集合相同；`verifier` 两份实现对同一 claim 返回 `schema=verification-verdict/1` 且字段集相同；重复注册同 id 无 `replace:true` 返回 `PROVIDER_DUPLICATE`，带 `replace:true` 覆盖成功

### Requirement: acc-us-vs-provider-contract-2 证据

未实现的校验等级显式返回 `undetermined`/`not_implemented`，既不抛错也不 fail-open 成 `pass`。

#### Scenario: 只有 L0 时 L2 claim 得 not_implemented

- **WHEN** 运行 `node scripts/probe-verification-providers.mjs --story us-vs-provider-contract --scenario acc-us-vs-provider-contract-2`
- **THEN** 退出 0 并输出 `pass us-vs-provider-contract.acc-us-vs-provider-contract-2`：`l0-numeric` 的 `maxLevel()` 为 `L0`；`level=L2` 的 claim 经 `check` 得 `state=undetermined`/`reason=not_implemented`，不抛异常且不等于 `pass`；`level=L0` 的 claim 拿到证据后得 `pass`（证明拒绝来自等级而非恒 undetermined）；未知 provider 类或 id 查询返回 `PROVIDER_NOT_FOUND` 而不是静默空实现
