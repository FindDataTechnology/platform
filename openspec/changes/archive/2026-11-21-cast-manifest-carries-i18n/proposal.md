## Why

2026-11-21 ego-browser 真机走查 `facet-owns-its-fleets` 5.3 时撞到：`aloadtree@gmail.com`
（`OFFICIAL_AUTHOR_EMAILS` 成员，生产 `PACK_OFFICIAL_EN_GATE=1` 已开）在创作台把一份团队蓝图
走到「铸造上架」，恒得 `422 official_en_coverage_incomplete (0/3 covered)`，提示缺
`name` / `description` / `agents['brief-agent'].name` 的英文覆盖。

根因在 `server/blueprint-validate.js` 的 `assembleManifest(content)`：它把蓝图 `content`
映射成 pack manifest 时只取 `name/description/category/tags/agents/mcpServers/skills/fleet`，
**不读 `content.i18n`**。于是蓝图铸造产物永远带不了 i18n 块，而官方作者发版门
（`lib/pack-locale-coverage.js` 的 `officialEnGateBody`）要求 manifest 的 `i18n.en` 覆盖组织面。

后果分两半：
- **非官方作者**不受影响（门只对 `OFFICIAL_AUTHOR_EMAILS` 生效），所以这个断链长期没被日常路径暴露。
- **官方作者**从创作台 IDE 铸造团队模板**恒定失败**——哪怕作者已在蓝图里填了英文，`assembleManifest`
  也会把 `i18n` 丢掉。当前唯一出路是绕开创作台、手工发 pack，违背「铸造走既有发行通道」。

这不是 `facet-owns-its-fleets` 引入的，是 blueprint→pack 的既有断链，独立立项修复。

## What Changes

- `assembleManifest(content)` 增加一条：`content.i18n`（对象，非数组）存在时原样并入 manifest。
  与既有 `tags/agents/mcpServers/skills/fleet` 的「声明即透传」一致，无声明不加键（旧产物零变化）。
- 蓝图校验链**不新增校验段**：`shapeFindings` 只查凭据/数据源，`v1FormatFindings` 只认
  `vertical/sources/boards` 方言，`i18n` 键两处都不触发——它原样进入 `manifestPreview`，供铸造使用。
- 创作台**不新增 i18n 编辑 UI**：本轮只修「已填的 i18n 被丢弃」这条断链；作者可经**JSON 轨**
  直接写 `content.i18n`（两轨同源的既有纪律）。可视化翻译编辑器不在本 change 范围。
- 不触碰发布门本身（`officialEnGateBody` 的判据、门槛开关都不动）：门是对的，被喂了缺 i18n 的 manifest 才失败。

## Capabilities

### Modified Capabilities

- `fleet-blueprint-studio`: 「铸造与上架走既有发行通道，产物带追溯」扩写——铸造产物 SHALL 保留蓝图
  声明的 i18n 块，使官方作者经创作台铸造时也能满足官方发版门的英文覆盖要求。

## Impact

- 代码：`server/blueprint-validate.js`（`assembleManifest` 一处 + 注释）。
- 测试：`scripts/test-cast-manifest-i18n.mjs`（新）——验证 i18n 透传、无 i18n 时不加键、
  透传后 `officialEnGateBody` 放行（覆盖前拒绝）。
- 不改：发布门、创作台 UI、animation/DB schema、`buildCastManifest`（它调 `assembleManifest`，
  自动受益）。风险：`i18n` 若在 content 里是非法类型（数组/字符串）应被忽略而非塞进 manifest——
  按「对象且非数组」守卫。
