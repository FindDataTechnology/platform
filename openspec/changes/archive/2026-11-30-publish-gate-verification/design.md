# Design

## Context

见 proposal。验证存储与读面已存在（`pack_verification_runs` + `deriveDeeds.benchRuns`）。

## Decisions

- **D1 在发布成功路径上记录**：发布闸（`collectPublishVerdict`）全过才走到 `registry.publish*`；在那之后记录，语义即「这次上传真实通过了校验」。
- **D2 fire-and-forget**：记录失败只 warn，不改变发布结果——记账不能把一个成功发布变成失败。
- **D3 幂等性靠版本不可变**：每次发布产生新版本；同版本不会重复发布，因此不会重复记同一版本的校验。

## Risks / Trade-offs

- 记录量随发布数增长 → 读面只取最近 5 条；后续可加保留裁剪。
- 「发布通过」是弱验证（结构合法），不是业务能力验证；`source` 明确写 `publish-gate`，读面按来源如实呈现。
