# Design

## Summary

Narrow the `harness-library-modules` spec wording from "落到订阅者 cell 的对应模块集合" to "落到声明了该 kinds 落点的宿主；未声明落点时如实标 unsupported 并给原因".

## Rationale

The `dsh` harness (default subscriber cell) declares no module landing points for any of the four kinds (instructions, commands, rules, subagents). The catalog marks all as `unsupported` with reason referencing the persona equivalent. The spec previously claimed modules land on "subscriber cell", which is inconsistent with the catalog data.

This change aligns the spec with reality: modules only land on hosts that explicitly declare a landing point for that kind; unsupported hosts are honestly reported.

## Approach

Delta-only spec change in `openspec/changes/narrow-module-landing-to-declared-host/specs/harness-library-modules/spec.md`. No code changes.

## Verification

- `scripts/test-harness-module-spec-consistency.mjs` passes (2/2) on gitee/main base
- After archive: main spec no longer contains "订阅者 cell"