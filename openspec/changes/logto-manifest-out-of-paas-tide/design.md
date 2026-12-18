# Design — logto-manifest-out-of-paas-tide

## Context

`logto-to-cheap-migration` 的清单误落 paas-tide gitee/main；公开快照脚本扫描源仓时把
清单里的 tailnet IP/节点名判为禁品。真源侧 `logto-manifest-in-infra` 已承接同内容。

## Goals / Non-Goals

**Goals:**
- 删除源仓误落的两份部署清单，解阻公开快照。
- 用文件存在性与禁品扫描双重判据，避免只删一份或只改注释。

**Non-Goals:**
- 不改集群实时资源、ArgoCD Application 与 edge 上游。
- 不改 `logto-to-cheap-migration` 历史 change 产物。

## Decisions

1. 只删除 `all-services/prod/logto.yaml` 与 `logto-pg.yaml`，不触碰其他 `all-services/` 路径。
2. 验证同时查文件不存在与快照禁品扫描结果；后者在 gitee/main 合并后由机检读者跑。
3. 提交只 add 这两个删除路径，不夹带并行会话的脏文件。

## Risks / Trade-offs

- 若 infra 真源清单尚未落地就先删源仓，GitOps 会短暂缺清单；联动项由
  `logto-manifest-in-infra` 的实施岗保证顺序。
