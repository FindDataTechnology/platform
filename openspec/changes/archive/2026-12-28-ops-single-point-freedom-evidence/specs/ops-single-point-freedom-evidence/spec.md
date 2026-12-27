# ops-single-point-freedom-evidence Specification

## Purpose

锁定 ops 蓝图 `us-single-point-freedom`（关键服务无单点）的故事证据口径：platform 部署清单以标签选择器 `fd-role: platform-host` 选节点而非 `kubernetes.io/hostname` 单值钉死；A1 组合清单判据、夹具测试与只读活体探针（selector 匹配可调度 Ready 节点 ≥2、platform pod 在匹配节点 Running、原节点出局后仍有接管节点、公网 `/api/config` 200），A2 读取部署仓 `all-services/prod/platform.yaml` 判红 hostname 单值钉死与空 selector；部署仓缺失或 kubectl 不可读时判不出报红，不得放绿。

## ADDED Requirements

### Requirement: platform 清单不得以 hostname nodeSelector 单值钉死
`us-single-point-freedom.A2` 的判据 SHALL 读取部署仓 `all-services/prod/platform.yaml`，解析未注释的 `nodeSelector`；出现 `kubernetes.io/hostname` 即判红并点名该值，空 `nodeSelector` 亦判红；部署仓或清单缺失时 MUST 报红（`部署仓文件不在`），MUST NOT 因文件集合为空而放绿。

#### Scenario: 部署仓 platform 清单为标签选择器
- **WHEN** 运行 `node scripts/test-ops-stories.mjs --story us-single-point-freedom --scenario A2`
- **THEN** 输出 `pass us-single-point-freedom.A2` 且点名 `nodeSelector={"fd-role":"platform-host"}`；若清单仍钉 `kubernetes.io/hostname` 或部署仓不在则非零退出并输出具名 `fail`

### Requirement: 标签选择器下节点出局仍可在另一 Ready 节点运行且公网 200
`us-single-point-freedom.A1` 的判据 SHALL 组合三层证据：清单标签选择器；夹具测试覆盖 cordon / disk-pressure taint 后 pod 在另一 Ready 节点 Running 与单节点红；只读活体探针验证 platform deploy selector 匹配的可调度 Ready 节点 ≥2、platform pod 在匹配节点 Running、原节点出局后仍有可接管节点、`https://platform.finddatatech.cloud/api/config` 返回 200。活体探针 MUST NOT 修改集群状态；kubectl 不可读时判不出（非零退出），不得放绿。

#### Scenario: 双打标签节点 + pod Running + 公网 200
- **WHEN** 运行 `node scripts/test-ops-stories.mjs --story us-single-point-freedom --scenario A1`
- **THEN** 夹具测试全绿且活体探针输出 `pass us-single-point-freedom.A1`；任一条件不成立（单节点、pod Pending、无接管节点、HTTP ≠ 200、kubectl 不可读）时非零退出并输出具名 `fail`

### Requirement: 真跑证据可复跑
`scripts/check-platform-unpin.mjs --live` SHALL 以只读 kubectl（deploy platform / nodes / pods）与 curl 实测复跑同一判据；`scripts/test-platform-unpin.mjs` SHALL 以纯夹具覆盖钉死红、标签绿、cordon/taint 迁移绿、单节点红、Pending 红、非 200 红。

#### Scenario: 离线夹具与活体检查一致
- **WHEN** 运行 `node --test scripts/test-platform-unpin.mjs` 与 `node scripts/check-platform-unpin.mjs --live --deploy-dir <部署仓>`
- **THEN** 两者均退出 0；manifest 钉死或 selector 与 live 不一致时退出 1