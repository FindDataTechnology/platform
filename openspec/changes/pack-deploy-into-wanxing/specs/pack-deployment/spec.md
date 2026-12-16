# pack-deployment Specification

## ADDED Requirements

### Requirement: 每个 pack 声明其可部署宿主

pack manifest SHALL 能声明可部署的宿主集合（`wanxing` / `yizuo-cell` / `local`）；
未声明的 pack MUST 被部署契约校验器以具名理由拒绝，MUST NOT 静默当作可部署。

#### Scenario: 声明的宿主可查
- **WHEN** 校验器读取一个 pack manifest
- **THEN** 返回其可部署宿主清单（空清单 + 具名理由也算合规回答）

#### Scenario: 缺必填参数即拒
- **WHEN** 某 pack 声明部署到 wanxing 但未声明 harness 或 model
- **THEN** 校验器拒绝并点名缺失字段

### Requirement: 部署通用能力归 facet，售卖与宿主管理归萬星

部署前置校验与部署记录 SHALL 归 facet（pack 声明与部署记录是 pack 面的事实）；
驻留集群管理与计量计费 SHALL 留在萬星（宿主与售卖是萬星面的事实）。划分 MUST 可机检。

#### Scenario: 划分有对应模块
- **WHEN** 检查迁移清单中的「迁入 facet」项
- **THEN** facet 侧存在对应目标模块或 spec 条目；缺失即判红
