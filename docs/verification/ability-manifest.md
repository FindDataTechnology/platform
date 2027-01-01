# ability manifest（六槽）

ability = **manifest + content**。manifest 只描述「这个能力要求什么、承诺什么」，不含实现；实现由 provider 在运行时绑定。这样平台可以持续换实现，用户件不用跟着改。

实现：`lib/ability-manifest.js` · schema：`schemas/ability-manifest.schema.json` · 契约：`docs/verification/contracts.md` D2

## 六个必填槽

| 槽 | 含义 | 缺失时 |
|---|---|---|
| `requires` | 需要哪些 provider 与等级 | `MANIFEST_SLOT_MISSING` |
| `grades` | 本件声明能达到的最高校验等级 | 同上 |
| `contract` | metric / unit / tolerance / owner（判据签字人） | 同上 |
| `ontology_ext` | 需要扩展的行业本体锚点 | 同上 |
| `paradigm` | 采用的范式执行器 id | 同上 |
| `provider_prefs` | 槽位到具体实现的偏好 | 同上 |

## 六个禁止字段

`implementation` `memory_config` `rbac_policy` `code` `entry` `handler`

出现任一即 `MANIFEST_IMPLEMENTATION_FORBIDDEN`，**硬拒绝且不写任何解析产物**。理由很直接：一旦 manifest 能携带实现，「接口固定、实现可换」立刻失效，用户件就被焊死在我们某一版实现上。

## 绑定缺失 = 降级，不是阻断

`resolve(manifest, registry)`：

- provider 全命中 → `state=ok`，`effectiveGrades = grades`；
- 有缺失 → `state=degraded`，`binding_missing` 列出缺口，`downgraded` 记 `{provider, to:"L1"}`，`effectiveGrades` 取不高于 `L1` 的最高声明等级。

不抛错、不返回 `blocked`。用户装上一个新件，不该因为平台少了某个 provider 就整件不可用——但必须知道自己现在只到 L1。

## 验收

```bash
node scripts/probe-ability-manifest.mjs
```

反例覆盖：缺槽、六个禁止字段逐个、缺 provider 绑定。
