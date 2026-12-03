# Design

## Context

实例化响应 `ProvisionResult`（`web/src/lib/fleet-owner-api.ts:145`）已定义 `missing?: {ref,title,kind}[]` 与 `conflicts?: {ref,title,kind}[]`。服务端 `server/fleet-provisioner.js:158/163` 填充它们。向导 `FleetTemplateWizard.tsx:111-112` 只用 `.length`。

## Decisions

### D1 只改读面，不动协议

`missing`/`conflicts` 字段已经够用（`kind` 区分成因，`title` 是岗位名）。本变更不新增服务端字段，避免两处真源。

### D2 成因→动作的映射放在前端，按 kind 分支

动作是文案与跳转，不是契约；放前端 locale 资源里，按 `kind` 取。映射表与 D1 的 kind 枚举一一对应；未知 kind 回退到通用「待你处理」文案（不隐去条目）。

### D3 保留计数，但只作汇总，不作唯一呈现

`packs.wizard.missingTargets {n}` 仍可作为标题行「N 个空岗」，下面必须逐项展开。冲突用另一组标题，带占用方（`conflict` 展开字段在服务端已有，读面按 `conflicts` 项展示）。

### D4 ADDED 而非 MODIFIED 既有 requirement

既有 requirement「实例化器编排建队且依赖缺位逐项降级」段落长、含 7 个 scenario；MODIFIED 整块替换易吞 scenario（历史教训）。本变更新增一条独立的读面要求，不重写既有段落。

## Risks / Trade-offs

- **文案膨胀**：5 语 × 6 kind = 30 条键。可接受；若嫌多，可按「对象缺位 / 工具未解析 / 外部不可达 / 唯一岗冲突」四类合并，但必须能定位到岗位标题。
- **动作不可点**：本期只做「说明 + 可选跳转」，不保证每个 kind 都能一键修复；文案不得暗示「点一下就好」除非真接了动作。

## Test Plan

- 组件测：响应含 `missing:[{title:"行情岗",kind:"tool"},{title:"策略岗",kind:"pack-preset"}]` → 两条标题与各自 kind 动作文案出现；含 `conflicts` 时单独成组并显示占用方。
- 负例：`missing`/`conflicts` 为空 → 不渲染空块。
- 五语键齐全（locale parity 闸）。
