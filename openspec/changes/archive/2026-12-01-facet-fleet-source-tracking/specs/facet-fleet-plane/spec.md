# Spec Delta

## ADDED Requirements

### Requirement: 舰队记录并检测其源 pack 版本

谦面从某个 pack 落成舰队时，SHALL 记录该 pack 的铸造版本（与源 pack id 并列）。当同一 owner 对同一 pack 再次落地、且 pack 已发布更新的版本时，系统 SHALL 检测到「源有新版本未应用」，MUST NOT 静默返回既有舰队并假装已应用。

检测到陈旧时，落地响应 SHALL 明示 `{ staleSource: { fleetPackVersion, latestPackVersion } }`，既有舰队 SHALL 保持其当前结构不变（除非主人显式要求重建）。

源版本未知（旧行无版本记录）时，系统 SHALL 按「未知」处理：MUST NOT 假定其等于最新版本，也 MUST NOT 假定其陈旧。

#### Scenario: 重铸后检测到陈旧，不静默覆盖

- **WHEN** owner 的舰队来自某 pack 的 v1，随后该 pack 重铸为 v2，owner 再次请求落地同一 pack
- **THEN** 响应携带 `staleSource`（fleetPackVersion=1，latestPackVersion=2），且舰队结构仍是 v1，未被静默改动

#### Scenario: 源版本未知不误判

- **WHEN** 一个无 `source_pack_version` 记录的旧舰队再次被请求落地
- **THEN** 系统不把它判为陈旧、也不判为最新，不触发静默重建

### Requirement: 重建结构是主人显式的破坏性选择

当检测到陈旧时，把舰队的成员与编排边替换为新版 pack 的编制 SHALL 是一次主人显式、了解后果的选择，MUST NOT 默认发生。

显式重建时，系统 SHALL 保留舰队的身份（id）、启停状态与已发布分享 slug，仅替换成员与编排边；MUST NOT 在未获显式选择时替换结构。

#### Scenario: 保留我的修改是默认

- **WHEN** 检测到陈旧，owner 不作重建选择
- **THEN** 舰队结构保持不变，owner 在谦面所做的编辑不被覆盖

#### Scenario: 显式重建替换结构但保留身份

- **WHEN** owner 对陈旧舰队显式选择「按新版重建」
- **THEN** 成员与编排边变为新版 pack 的编制，舰队 id、状态、分享 slug 保持不变

## MODIFIED Requirements

### Requirement: 造完之后在同一个域里管

谦面的创作面在完成「铸造发布」后 SHALL 提供在本域内继续管理该团队的路径，该路径 SHALL 通向由该编制落成的真舰队组织，MUST NOT 把用户强制弹出到另一个域名才能管理，也 MUST NOT 把用户引到一个岗位为空的空壳舰队。

团队管理面 SHALL 呈现该舰队的来源 pack 与来源版本，并提供回到源头文档继续编辑的路径（回链），使「造 → 管 → 改 → 再落地」在本域内可走通。

跨域深链 MAY 保留为「在平台打开」的显式可选出口，但 MUST NOT 是唯一出口，且 MUST 在用户主动选择时触发（不得在铸造完成后自动打开新窗口）。

#### Scenario: 铸造后停在谦面

- **WHEN** 用户在谦面创作台完成一次铸造发布
- **THEN** 页面提供在本域进入该团队管理面的入口，且不自动打开其他域名的新窗口

#### Scenario: 铸造后落点非空壳

- **WHEN** 用户从铸造成功处进入团队管理
- **THEN** 打开的舰队带着该 pack 的编制（岗位与编排边），不是仅有名字的空壳

#### Scenario: 来源可回源

- **WHEN** 用户在团队管理面查看一个由 pack 落成的舰队
- **THEN** 面呈现来源 pack id 与版本，并提供「在创作台打开」的回到源头文档的路径

#### Scenario: 跨域出口仍在但需主动选择

- **WHEN** 用户希望改在平台上管理这个团队
- **THEN** 存在一个显式的「在平台打开」动作，点击后才发生跨域跳转
