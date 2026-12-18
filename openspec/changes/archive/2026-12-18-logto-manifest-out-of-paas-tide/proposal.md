---
story: none
story_exempt_reason: "基础设施落点纠正：部署清单误入源仓，公开快照禁品闸拦下；非能力行为变更"
---

# Proposal: logto-manifest-out-of-paas-tide

## Why（2026-12-18 实锤）

`logto-to-cheap-migration` 1.1 把 `all-services/prod/logto.yaml` 与 `logto-pg.yaml`
误交付进 paas-tide；工作区规则明确部署清单真源是 `fd-infra-deploy`。两份文件含
tailnet IP/节点名，导致 `make-public-snapshot` 的禁品闸点名它们，当前 gitee/main 出不了
公开快照。真源侧已立 `logto-manifest-in-infra` 承接同样内容。

## What Changes

1. 从 paas-tide 删除 `all-services/prod/logto.yaml` 与 `logto-pg.yaml`。
2. 判据：两文件在 paas-tide gitee/main 不存在；`make-public-snapshot` 不再被这两份清单
   的禁品模式拦下。
3. 不改 `openspec/changes/logto-to-cheap-migration/` 的历史产物；只清落点。

## Capabilities

无能力语义变更；仅基础设施落点纠正。

## Impact

- `paas-tide/all-services/prod/logto.yaml`（删除）
- `paas-tide/all-services/prod/logto-pg.yaml`（删除）
- 公开快照闸（间接解阻）

## 判据

- `test ! -e all-services/prod/logto.yaml && test ! -e all-services/prod/logto-pg.yaml`
- 快照脚本禁品扫描不再出现这两条路径。
