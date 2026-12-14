# Spec Delta

## ADDED Requirements

### Requirement: 铸造产出的团队编制可在本域落成舰队组织

谦面创作台铸造发布一份携带 `fleet` 段的 team pack 后，系统 SHALL 能把该已发布版本的编制（岗位、节奏、KPI 槽位、执行 harness 声明、编排边）落成本域的舰队组织行（`fleets` + `fleet_members` + `fleet_edges`），经一个本域接口完成，不依赖其他部署在线。

落地 SHALL 复用与壹座装台器同一份编制校验，产出形状跨宿主一致；岗位与编排边的引用 SHALL 解析为落库后的真实 id。

同一 owner 对同一 pack 重复落地 SHALL 幂等：存在源自同一 pack 且未删除的舰队时返回该舰队，MUST NOT 铸造孪生舰队。

携带不到 `fleet` 段（或编制非法）的 pack SHALL 被拒收，并 MUST NOT 留下任何舰队行、岗位行或编排边。

落成的舰队 SHALL `origin=facet`、出生状态为暂停，且不接入任何执行方。

#### Scenario: 铸造后编制落成可管理舰队

- **WHEN** 用户铸造一个含 3 岗位与 2 条编排边的 team pack，并经本域落地接口提交该 packId
- **THEN** 本域出现一个包含 3 个岗位、2 条编排边的舰队，状态为暂停，执行方显示为未接入

#### Scenario: 重复落地不铸孪生

- **WHEN** 同一 owner 对同一 pack 再次落地
- **THEN** 返回既有舰队，不新增第二个舰队

#### Scenario: 无编制不留残留

- **WHEN** 对一份不携带 fleet 段的 pack 调用落地接口
- **THEN** 请求被拒（客户端错误口径），且该 owner 名下不出现任何新舰队、岗位或编排边

### Requirement: 管理面覆盖组织动作且不落空壳

谦面的团队管理面 SHALL 让 owner 在本域完成：重命名舰队、行内编辑岗位的节奏 / KPI 槽位 / 执行 harness 声明、查看编排边、查看并答复决策项、归档舰队。从创作台铸造成功进入团队管理 SHALL 落到由该 pack 编制生成的真舰队，MUST NOT 落到岗位为空的空壳舰队。

源自平台导入（`origin=platform`）的舰队 SHALL 呈现为只读并显式说明原因，其任何写操作 SHALL 被拒。

舰队「未接入执行方」SHALL 作为一个显式状态常显，MUST NOT 显示为运行中；如提供跨域「在平台运行」出口，SHALL 仅在用户主动点击时触发。

#### Scenario: 铸造后进入真舰队

- **WHEN** 用户在创作台完成一次铸造并点击「进入团队管理」
- **THEN** 打开的舰队含该 pack 声明的全部岗位与编排边，而非空壳

#### Scenario: 岗位节奏可在本域改

- **WHEN** owner 在管理面修改某岗位的 cadence 后重新打开该舰队
- **THEN** 该岗位显示为修改后的 cadence，且其它岗位未受影响

#### Scenario: 导入舰队只读

- **WHEN** owner 打开一个源自平台导入的舰队
- **THEN** 管理动作不可用且说明只读原因；尝试写入被拒并给出原因

## MODIFIED Requirements

### Requirement: 造完之后在同一个域里管

谦面的创作面在完成「铸造发布」后 SHALL 提供在本域内继续管理该团队的路径，该路径 SHALL 通向由该编制落成的真舰队组织，MUST NOT 把用户强制弹出到另一个域名才能管理，也 MUST NOT 把用户引到一个岗位为空的空壳舰队。

跨域深链 MAY 保留为「在平台打开」的显式可选出口，但 MUST NOT 是唯一出口，且 MUST 在用户主动选择时触发（不得在铸造完成后自动打开新窗口）。

#### Scenario: 铸造后停在谦面

- **WHEN** 用户在谦面创作台完成一次铸造发布
- **THEN** 页面提供在本域进入该团队管理面的入口，且不自动打开其他域名的新窗口

#### Scenario: 铸造后落点非空壳

- **WHEN** 用户从铸造成功处进入团队管理
- **THEN** 打开的舰队带着该 pack 的编制（岗位与编排边），不是仅有名字的空壳

#### Scenario: 跨域出口仍在但需主动选择

- **WHEN** 用户希望改在平台上管理这个团队
- **THEN** 存在一个显式的「在平台打开」动作，点击后才发生跨域跳转
