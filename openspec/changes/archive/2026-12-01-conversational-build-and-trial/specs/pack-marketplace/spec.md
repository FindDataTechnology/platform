# Spec Delta

## ADDED Requirements

### Requirement: 安装后的下一步统一为试用交接

市场详情页在安装成功后 SHALL 提供「进入试用对话」动作，并按目标带上 preset/context/firstPrompt；宿主没有运行面时 SHALL 如实说明去向。任何宿主 MUST NOT 静默隐藏该下一步。

#### Scenario: 有运行面时进入试用
- **WHEN** 用户在壹座安装一个可运行 pack
- **THEN** 出现进入试用对话的主动作，落到带该 pack 预设的对话

#### Scenario: 无运行面时说明去向
- **WHEN** 用户在无运行面的宿主安装 pack
- **THEN** 系统说明可在哪个运行域试用，MUST NOT 整块不渲染且不留解释
