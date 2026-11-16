## ADDED Requirements

### Requirement: 一级入口定名在显示层实际落地

供给域市场一级入口的标签 SHALL 在五种语言里分别为：zh-CN「智能体市场」、en「Agent Market」、ja「エージェントマーケット」、es「Mercado de Agentes」、fr「Marché d'Agents」。

本要求为既有定名的**落地修正**：定名先前已在能力文本中裁定，但显示层词条仍是旧的「素材市场 / Materials / マテリアル / Materiales / Matériels」一类。两者不一致 SHALL 视为缺陷，SHALL NOT 视为可接受的历史遗留。

标签更名 MUST NOT 改变入口的 slug、图标 testid、路由或布局解析身份。

#### Scenario: 五语言标签一致

- **WHEN** 依次把 locale 切到 zh-CN / en / ja / es / fr 并观察供给域市场入口
- **THEN** 标签依次为「智能体市场」「Agent Market」「エージェントマーケット」「Mercado de Agentes」「Marché d'Agents」，且入口 slug 与 testid 不随语言变化

### Requirement: 新建入口的文档类型跟随当前上下文

工作区的「新建」入口 SHALL 按当前所处上下文决定新建文档的类型，SHALL NOT 恒建某一类型。

在 team kind 文档内触发新建 SHALL 得到 team kind 文档；在 agent kind 文档内或无文档的空白态触发新建 SHALL 得到 agent kind 文档。需要显式指定类型时 SHALL 由文档库中并列的两个类型入口承担，且两个入口始终同时可达。

#### Scenario: 团队文档内新建得到团队文档

- **WHEN** 主人正在编辑一份 team kind 文档并点击头部的新建入口
- **THEN** 新文档的 `kind` 为 team，且画布呈现团队专属段

#### Scenario: 智能体文档内新建得到智能体文档

- **WHEN** 主人正在编辑一份 agent kind 文档并点击头部的新建入口
- **THEN** 新文档的 `kind` 为 agent，且不呈现团队 ribbon

#### Scenario: 文档库两类型入口恒可达

- **WHEN** 主人打开文档库
- **THEN** 「新建智能体」与「新建团队」两个入口同时可达，不因当前文档类型而隐藏其一
