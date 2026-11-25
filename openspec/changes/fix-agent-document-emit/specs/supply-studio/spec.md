# Spec Delta — supply-studio

## MODIFIED Requirements

### Requirement: 生命周期 ribbon 如实镜像服务端状态机

生命周期 ribbon SHALL 为服务端真状态机的纯投影（draft/approved/cast 态、试跑仅铸后、
批准人闸、编辑回 draft 带重封注记）。两类文档 SHALL 各自投影自己的真链，MUST NOT
共用一条链：

- **team 文档**：draft → approve → cast → trial → sign → reseal（既有）；
- **agent 文档**：draft → approve → cast，铸后呈现产物版本与「装进工作台试用」入口，
  SHALL NOT 渲染 trial / sign / reseal 阶段。

服务端对不适用阶段的显式拒绝（agent 文档的 trial / trial-signoff 409）SHALL 如实
呈现为「此文档类型无此阶段」，而非藏起整条 ribbon；approve / cast 在 agent 文档上
SHALL 可用。

#### Scenario: 铸后编辑回草稿

- **WHEN** 已铸团队文档被编辑保存
- **THEN** 状态自动回落 draft 并升版本，ribbon 呈现重封注记

#### Scenario: agent 文档走到铸造并呈现产物

- **WHEN** 一份 agent 文档校验全绿并被批准
- **THEN** ribbon 呈现「铸造」为下一步动作；铸造成功后呈现产物版本（vN）与试用入口，且不出现试跑/签字阶段

#### Scenario: agent 文档的试跑被如实拒绝

- **WHEN** 对一份 agent 文档触发试跑或试跑签字
- **THEN** 服务端以 409 拒绝并点名文档类型，界面不得把它渲染成「运行成功」或任何质量结论

### Requirement: 一试在工作域完成，供给域不伪造执行

供给域 SHALL 提供「装进工作台试用」动作：把当前草稿或已发布版本带到运行域（壹座）
完成安装并开启一次对话。该动作 SHALL 对**铸造产出的 agent 包与团队包同样适用**——
铸造后即可试用，不要求先经过团队链的试跑。供给域 MUST NOT 自行执行包内技能或工具，
MUST NOT 把试用渲染成「运行成功」「已验证」或任何质量结论。试用发生与否 SHALL 以
「已试用 vN」的形式呈现，且该状态 MUST NOT 影响发布闸的任何判据。

#### Scenario: 带包进入运行域

- **WHEN** 创作者在 Studio 对一份草稿点「装进工作台试用」
- **THEN** 打开运行域并携带该包引用，运行域按既有安装与对话路径承接

#### Scenario: agent 铸出物可直接试用

- **WHEN** 一份 agent 文档铸造成功
- **THEN** Studio 呈现「装进工作台试用」，携带该铸造产物的包引用进入运行域，无需先跑团队试跑

#### Scenario: 没有运行域会话时诚实降级

- **WHEN** 当前部署没有可用的运行域会话（例如自部署谦面）
- **THEN** 动作降级为说明「去哪里可以试」，不打开空会话、不伪造运行结果

#### Scenario: 试用状态不是质量结论

- **WHEN** 某包已被试用
- **THEN** 界面只显示「已试用 vN」，不出现「已验证」「已通过」等质量表述，发布闸判据不变

#### Scenario: 未试用也可发布

- **WHEN** 创作者从未试用却满足全部发布判据
- **THEN** 发布成功
