---
story: none
story_exempt_reason: "fd-recruitment-mcp 的 load_sources PyYAML 缺失时 fail-open（b7 白名单外发现）——数据正确性"
---
# Proposal: recruitment-fail-closed

## Why

`fd_recruitment_mcp/sources.py::load_sources` 在 PyYAML 缺失时静默回退 DEFAULT_SOURCES，
legal_basis 的 fail-closed 语义变成 fail-open——该用例绿不绿取决于环境有没有 PyYAML（假绿形态）。

## What Changes

PyYAML 缺失时显式失败（raise 带清晰信息）或把 PyYAML 加入硬依赖；补环境无关的单测（monkeypatch 模拟缺失）。

## 判据

- 无 PyYAML 环境下 load_sources 明确报错，不再静默回退；单测覆盖两态。
