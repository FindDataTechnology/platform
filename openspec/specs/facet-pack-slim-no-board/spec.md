# facet-pack-slim-no-board Specification

## Purpose
用户 12-20 05:4x： > 「facet 的包为什么会那么大，facet 的插件应该是和用户绑定的啊，他只要有核心的组件就行啊，不可能那么大的体积。 > 在我的设想里面这个智能体和 facet 还有 platform 他们本质上不是一个东西啊，而且他们各有保障的东西都不一样。」

## Requirements

### Requirement: facet npm 包默认只含核心组件，不内嵌平台 board 与 SPA

`node scripts/build-facet-cli.mjs` 在未设置 `FACET_BUILD_BOARD=1` 时 MUST NOT 生成
`facet/cli/dist/board/` 下任何文件（board bundle、web SPA、board 侧 json、dsh-profile-template、
tool-discovery）。`facet/cli/dist` 解包体积 MUST ≤ 4 MiB。

#### Scenario: 默认构建无 board

- **WHEN** `node scripts/build-facet-cli.mjs`
- **THEN** `facet/cli/dist/board` 不存在；`du -sk facet/cli/dist` ≤ 4096

#### Scenario: 显式开关仍可本地打 board

- **WHEN** `FACET_BUILD_BOARD=1 node scripts/build-facet-cli.mjs`
- **THEN** `facet/cli/dist/board/index.js` 与 `facet/cli/dist/board/web/index.html` 存在

### Requirement: 打包测试钉住无 board 的 tarball

`scripts/test-facet-cli-packaging.mjs` MUST 断言 npm tarball 中无 `dist/board/`、解包体积 < 4 MiB，
并验证 `facet board` 缺少 board 资源时给出诚实前置提示（不假装可用）；board host 启动 smoke
MUST 仅在 `FACET_BUILD_BOARD=1` 时运行。

#### Scenario: 无 board tarball 打包测试全绿

- **WHEN** `node --test scripts/test-facet-cli-packaging.mjs`
- **THEN** 全绿且 tarball listing 无 `package/dist/board/`
