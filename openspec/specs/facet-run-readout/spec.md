# facet-run-readout Specification

## Purpose
FACET（供给域，只管不跑）按 `(owner, 源 pack)` 关联运行域（壹座）的同一支舰队，**只读地**把对方的运行事实（待拍板、回合、汇报、执行状态）回映进 FACET 自己的 ConsoleViewModel——接通「外部执行方回报」这半条，且不派发、不写回、不共享库。

## Requirements

### Requirement: 按 (owner, 源 pack) 关联运行域舰队

FACET 的一个舰队 SHALL 通过与运行域共同携带的来源标识，找到运行域里**同一支队**：以 `(owner 身份, 源 pack id)` 为关联键——FACET 的 `source_pack_id` 对运行域的 `source_template.packId`，owner 对 owner。

没有来源 pack 的舰队（纯手工在 FACET 新建、未从任何 pack 落地）SHALL 被判定为「未接入运行域」，运行块如实缺席并说明原因；MUST NOT 猜测关联到别的舰队。

#### Scenario: 同 pack 落地可关联

- **WHEN** FACET 某舰队由 pack P 落地，且运行域存在同一 owner 由同一 pack P 落地的舰队
- **THEN** 二者被关联为同一支队，FACET 可据运行域该舰队读运行态

#### Scenario: 无 pack 的手动队不误连

- **WHEN** FACET 某舰队没有来源 pack
- **THEN** 其运行块显示「未接入运行域」，不关联任何运行域舰队

### Requirement: 只读回映运行块，形状不变

FACET 的舰队视图 SHALL 经跨域只读拉取运行域对应舰队的 console 视图，并把其中的**运行块**（至少 `decisions` 待拍板、`kpi`、`spend`，若运行域提供 `stream` 则一并）并入 FACET 自己的 `ConsoleViewModel`，保持与运行域**同一视图模型形状**（同一共享渲染器可渲染）。

FACET 的**组织块**（`team` / `orchestration`）SHALL 仍由 FACET 自身组织数据呈现，MUST NOT 被运行域数据替换。

回映 SHALL 带短存活缓存与超时；MUST NOT 每次请求都阻塞在跨域拉取上。

#### Scenario: 运行块取自运行域

- **WHEN** FACET 展示一个已关联运行域且有运行数据的舰队
- **THEN** 待拍板数、最近汇报等运行块来自运行域同一舰队，数值与其 console 一致

#### Scenario: 组织块仍为 FACET 本地

- **WHEN** 同一舰队在 FACET 展示
- **THEN** 岗位与编排结构仍是 FACET 本域数据，不受运行域影响

### Requirement: 诚实降级：读不到不等于空，绝不伪造运行中

当运行域不可达（跨域地址未配置 / 连接失败 / 超时 / 5xx）或关联不到对应舰队时，FACET 的运行块 SHALL 呈现为**显式缺席并带可辨原因**（如「运行域不可达」「未接入运行域」「调度通道未配置」），MUST NOT 呈现为 0、空而无说明、或「正在运行」。

运行域可达但确实没有某类运行事实（如暂无待拍板）时，SHALL 区分于「读不到」——真实空态可与「读取失败」不同措辞呈现。

#### Scenario: 运行域不可达

- **WHEN** 运行域跨域地址未配置或请求失败
- **THEN** FACET 运行块显示「运行态暂不可得 / 运行域不可达」，不是 0、不是「运行中」

#### Scenario: 真空态与读不到可分辨

- **WHEN** 运行域可达且该队暂无开着的待拍板事项
- **THEN** 显示「暂无待拍板」，措辞区别于「读取失败」

### Requirement: 只读边界

回映的动作 MUST NOT 写运行域、MUST NOT 派发任何回合、MUST NOT 在 FACET 答复/修改运行域的决策项。FACET 对运行域的一切交互 SHALL 是只读 GET。

#### Scenario: 不产生任何写或派发

- **WHEN** FACET 渲染某队的运行态
- **THEN** 不对运行域发出任何非只读请求、不触发回合、不改变任何决策状态
