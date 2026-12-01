# Spec Delta — agent-service-config

## ADDED Requirements

### Requirement: 暂停/恢复写耐受 registry PUT 的形状拒收

暂停或恢复一个已部署 agent 的写 SHALL 在 registry 的 PUT 因载荷形状被拒（4xx 中的形状类，如 422：GET 展开入口带 PUT 不收的字段）时仍能成功完成——经 registry 的 create-side 孪生（register）回退落地，与既有服务配置写入路径使用同一条恢复阶梯。系统 MUST NOT 因「GET 返回的形状比 PUT 接受更宽」而让暂停/恢复失败。

鉴权类失败（401/403）MUST NOT 被当作形状问题回退，SHALL 原样透传。若回退也失败，系统 SHALL 如实报错并携带 registry 的原始状态，MUST NOT 静默声称成功。

#### Scenario: 形状拒收时暂停仍成功

- **WHEN** 部署者暂停一个已部署 agent，registry 对整份 PUT 返回形状类 4xx（如 422）
- **THEN** 暂停经 register 回退成功，读面显示该 agent 为暂停，不出现 `registry write failed`

#### Scenario: 恢复清除暂停

- **WHEN** 部署者恢复该 agent
- **THEN** 写成功且读面不再显示暂停

#### Scenario: 鉴权失败不回退

- **WHEN** 暂停请求因凭据失效被拒（401/403）
- **THEN** 错误原样透传，不被当作形状问题回退，且不谎报成功