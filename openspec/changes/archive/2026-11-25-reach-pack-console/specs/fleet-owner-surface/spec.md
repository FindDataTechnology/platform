## ADDED Requirements

### Requirement: 装作完成后直达控制台

集群从市场模板装作完成（向导 `onDone(fleetId)`）后，发起装作的那个表面 SHALL 让用户能直达该集群的控制台（`/fleets/:id/console`），而不是静默关闭向导、把用户留在原地。入口 SHALL 携带该集群的 `fleetId`，SHALL NOT 要求用户自己去总览坞里再找一次。

入口呈现 SHALL 只在装作实际产出一个集群时出现；向导被取消或装作失败（参数缺失、权限/配额过闸、市场重复名等）时 SHALL NOT 呈现一个指向不存在集群的控制台入口——失败按既有四闸模型如实提示。

#### Scenario: 建队后出现控制台入口
- **WHEN** 用户从一份带 fleet 模板的 pack 经过向导完成装作，得到 `fleetId`
- **THEN** 发起装作的表面对该集群呈现「控制台」入口，点击进入 `/fleets/:id/console`
- **AND THEN** 无需用户先跳去总览坞再手动打开

#### Scenario: 失败或取消不出现死链
- **WHEN** 向导被取消，或装作因参数/权限/配额/重名失败
- **THEN** 不呈现任何指向控制台的入口
- **AND THEN** 失败原因按既有四闸模型如实呈现
