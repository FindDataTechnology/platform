# Proposal

## Why

2026-11-28 生产 e2e 实测：用「柏讯 · 投研交易舱」模板点「一键装作成团队」，建出来的队有一条提示——

> 1 个岗位因目标缺位降生为空岗，可后补

那个岗是**风控官**，它的 target 是 `{"kind": "existing-persona", "id": "{{RISK_PERSONA}}"}`。这个占位符**从定义到消费都没有解析器**：

- `{{PACK_ID}}` / `{{PACK_ID:self}}` 在铸造期由 `buildCastManifest` 解析；
- `{{RISK_PERSONA}}` 没有任何对应实现，逐字节进了 manifest。

于是风控岗装出来是个空岗。两个官方模板（`invest-trading-fleet` / `invest-morning-fleet`）都有这个洞。

## 为什么校验器没拦住

`server/blueprint-validate.js` 的 `memberClosureFindings()` 会核对「成员指向的 preset 是否在本包 `agents[]` 里」，但它的入口条件写死了：

```js
if (target.kind !== "pack-preset") return;   // ← existing-persona 直接跳过
```

而这两个模板用的是 `kind: "existing-persona"`。**同一个洞，换了 target kind 就从闸门底下走过去了。**

## What Changes

- `memberClosureFindings()` 对 `existing-persona` 也做同一份指向核对：本包自引用（或无 packId）时，`id` 必须命中 `agents[].id`。
- 参数占位符的豁免保持**只认已实现的形态**（`${param}` 与 `{{PACK_ID:...}}`）；`{{RISK_PERSONA}}` 这种**没有任何解析器的双花括号**不再被豁免，而是报错点名。
- 修两个官方模板：把 `{{RISK_PERSONA}}` 换成真实声明的风控角色——**两个模板各补一个风控 agent**，而不是把岗位删掉（编制意图是五岗，删掉就是改产品）。
- 建队提示语改人话：「1 个岗位因目标缺位降生为空岗，可后补」→ 指出是哪个岗、缺什么。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities
- `fleet-blueprint-studio`：指向核对扩展到 `existing-persona`；未实现的占位符形态不再豁免。

## Impact

- `server/blueprint-validate.js`：扩 target kind 集合 + 收窄豁免。
- `docs/fleet-templates/invest-trading-fleet.seed.json`、`invest-morning-fleet.seed.json`：补风控 agent、改引用。
- `server/fleet-provisioner.js`：空岗提示语（若它才是提示的来源）。
