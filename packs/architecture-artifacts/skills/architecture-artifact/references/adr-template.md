# ADR 模板（Architecture Decision Record）

> 一条 ADR 只记录一个影响长期演进的决策；已实行的写 accepted，被替代的标 superseded 并链接新 ADR，不删除历史。

```markdown
# ADR-0001：<决策标题>

- 状态：proposed | accepted | superseded（被 ADR-XXXX 替代）
- 日期：YYYY-MM-DD
- 决策者：<owner / 评审人>
- 相关 Artifact：<architecture artifact id / change id>

## 背景 Context
今天遇到什么问题？有哪些约束（权限、部署、成本、兼容）？不决策的代价是什么？

## 决策 Decision
我们决定做什么？边界到哪里？（用主动语态：“我们将……”）

## 备选与取舍 Alternatives
考虑过哪些方案？为什么没选？（每条一两句）

## 后果 Consequences
- 正面：获得什么能力/简化。
- 代价：新增什么运维/迁移/学习成本。
- 后续：需要补的验证、迁移或废弃计划。

## 证据 Evidence
链接到测试、基准、证据包或评审记录；没有证据就说明当前依据与验证计划。
```

## 什么时候必须写 ADR

- 选型：数据库/协议/框架/模型接入方式等难以回退的选择。
- 边界：模块拆分、数据所有权、权限模型、同步/异步边界。
- 流程：发布门禁、审批绑定版本、证据格式等协作规则。

## 状态纪律

- 不直接改写已接受的决策结论；要改变就写新 ADR 并把旧 ADR 标为 superseded。
- `proposed` 的 ADR 不驱动实现；`accepted` 才能作为验收依据。
- ADR 作为 `kind: document` 或 `spec` 的 Artifact 登记，`tags` 加 `adr`，便于检索与评审。