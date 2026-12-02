# Spec Delta

## MODIFIED Requirements

### Requirement: 写入 harness 的 LLM 配置使 agent 真能跑

`facet key --provision` 成功后 SHALL 把键与网关基址写进所选 harness 的 LLM 配置（如 `ANTHROPIC_BASE_URL`/
`OPENAI_BASE_URL` + key，或对应编辑器的原生位置），使已安装的 agent 能真发起一个模型回合。
可写 LLM 配置的 harness 集合 SHALL 由 harness catalog 中该 id 的 `install` facet 声明
（openspec: harness-catalog），MUST NOT 在 CLI 内再维护一份支持列表。完成判据 MUST 是
「agent 真回了一个回合」，MUST NOT 以「配置文件写对了」为成立。

#### Scenario: 配置后真跑通一个回合

- **WHEN** 铸键并写入后，客户触发一次 agent 回合
- **THEN** 模型返回内容（回合成立），证明键与基址真实可用

#### Scenario: 键有效但写错位置即判未完成

- **WHEN** 键有效，但被写进了 harness 不读的位置
- **THEN** 该步 MUST 判未完成并报「写入位置不被该 harness 读取」，而不是绿灯

#### Scenario: 无 LLM 写入路径的 harness 如实相告

- **WHEN** 所选 harness 的 catalog `install` facet 声明没有 LLM-config 写入路径
- **THEN** `provision` 拒绝并说明该 harness 无写入路径，MUST NOT 假装写入成功
