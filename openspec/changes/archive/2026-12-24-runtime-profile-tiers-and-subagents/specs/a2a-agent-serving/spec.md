# Spec Delta

## ADDED Requirements

### Requirement: 服务契约可声明运行时配置档

服务契约 SHALL 支持可选键 `serving.runtimeProfile`，取值为已注册的档位名。该键 SHALL 随部署描述符进入宿主，并由宿主按档位的解析顺序落实（agent 级覆盖 pack 级、部署覆盖在服务配置面）。未声明该键的部署 SHALL 与现状逐字节一致。发布门 SHALL 校验档位名存在且其旋钮在执行该角色的 harness 上可用；未知档位或该 harness 无此旋钮 SHALL 以结构化错误拒绝。

#### Scenario: 声明档位即按档物化

- **WHEN** 一个服务角色声明 `serving.runtimeProfile: service-minimal` 并部署
- **THEN** 其运行时按该档的组合、MCP 启动集、工具面与子代理槽位物化

#### Scenario: 未声明零变化

- **WHEN** 一个服务契约不携带 `runtimeProfile`
- **THEN** 物化产物与该键引入前逐字节一致

#### Scenario: 无法执行的档位被发布门拒

- **WHEN** 契约对一个缺少该档所依赖旋钮的 harness 声明该档
- **THEN** 发布门以结构化错误拒绝并指明缺失旋钮，不上架

## MODIFIED Requirements

### Requirement: 服务契约可声明会话工具面

服务契约 SHALL 支持可选键 `serving.toolFace`，v1 取值仅 `"chat"`：物化该部署时
SHALL 结构性裁掉内建工具面中的文件系统、命令执行、网络访问与子代理行，同时 SHALL
保留技能调用、访客问询与平台桥注入的工具（通知/问询/事项）。未声明该键的部署
SHALL 与现状逐字节一致。发布门 SHALL 校验取值枚举；未知档位以结构化错误拒绝。

`chat` 面所裁掉的子代理行 SHALL 与运行时配置档的 `subagents` 旋位保持**单一真源**：当角色同时声明了运行时档位时，子代理工具行的可见性 SHALL 由「工具面是否裁掉子代理」与「档位槽位是否为 0」的**与**决定，MUST NOT 由两处各自硬编码同一批行名。两处声明冲突（工具面保留子代理而档位槽位为 0，或反之）SHALL 不产生矛盾产物：槽位为 0 一律不出现子代理工具，并留下一条可观测的声明不一致记录。

#### Scenario: chat 面裁剪生效

- **WHEN** 一个角色以 `serving.toolFace: "chat"` 部署并物化
- **THEN** 其工具面不包含 bash/文件/网络/子代理工具，且包含技能调用、问询与桥注入工具

#### Scenario: 未声明零变化

- **WHEN** 一个服务契约不携带 `toolFace`
- **THEN** 物化产物与该键引入前逐字节一致

#### Scenario: 未知档位被拒

- **WHEN** 发布清单声明 `serving.toolFace: "yolo"`
- **THEN** 发布门以结构化错误拒绝，不上架

#### Scenario: 工具面与槽位不打架

- **WHEN** 一个角色的工具面保留子代理行、但其运行时档位声明 `subagents: 0`
- **THEN** 物化产物不含子代理工具，且记录一条"工具面与档位声明不一致"的可观测条目
