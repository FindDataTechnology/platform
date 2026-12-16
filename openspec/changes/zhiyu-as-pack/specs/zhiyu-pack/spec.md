# zhiyu-pack Specification

## ADDED Requirements

### Requirement: 智语以完整 pack 形态声明其能力面

`packs/zhiyu` SHALL 是一个完整 pack：声明接待角色（persona）、技能集、MCP 引用与
`facade` 块；MUST NOT 只是导航入口的显示态壳。

#### Scenario: 三类引用齐备
- **WHEN** 读取 packs/zhiyu/manifest.json
- **THEN** agents/skills/mcpServers 三类引用均非空且指向本包或已注册条目

#### Scenario: facade 块自洽
- **WHEN** facade.reception 与 facade.corpus 被校验
- **THEN** 引用的角色与技能都存在于本包内，缺失即拒

### Requirement: 显示态契约在升格后仍然成立

升格为真 pack 后，卸载 SHALL 仍只移除导航入口与主路由；访客车道
（/zhiyu/embed/*、/zhiyu/join/*）MUST 始终可用。

#### Scenario: 卸载不动访客车道
- **WHEN** 卸载 zhiyu pack
- **THEN** nav 与 /zhiyu 消失，embed/join 车道仍可达
