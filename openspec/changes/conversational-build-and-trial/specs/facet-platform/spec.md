# Spec Delta

## ADDED Requirements

### Requirement: 谦面提供试用对话面

谦面 SHALL 提供试用对话面（整页或面内副驾壳），用于把市场/领域入口的试用落到真实回合；匿名或无运行条件时 SHALL 如实降级并给出下一步。MUST NOT 以 `onOpenChat={null}` 静默关闭装包后的下一步。

#### Scenario: 匿名访客可得到诚实结果
- **WHEN** 匿名访客在谦面点击某个试用入口
- **THEN** 要么进入受限的真实试用，要么看到明确的登录/去运行域说明，MUST NOT 无反应

#### Scenario: 与壹座同形
- **WHEN** 同一 agent 的试用回合在谦面与壹座显示
- **THEN** 气泡、活动组与问询卡同形，仅宿主栏与强调色不同
