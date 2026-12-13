# web-shell-kit Specification

## Purpose
TBD - created by archiving change facet-components. Update Purpose after archive.

## Requirements

### Requirement: 壳以源码随宿主出货

共享壳 SHALL 以源码形式纳入各宿主的构建产物，MUST NOT 依赖构建期外部拉取或运行时外链；任一宿主在断网、无私有包仓库的环境中 SHALL 可独立构建与运行。**facet-components 采用 npm 公共包分发模式（经 `fd-coding-upload-npm` 发布），此为壳层之上的「范式层」分发，不属于壳本身；壳层继续以源码同步，范式层走 npm 版本锁定。**

#### Scenario: facet-components 版本由 package-lock.json 锁定

- **WHEN** 宿主 `npm install` 安装 `@finddatatechnology/facet-components@1.2.0`
- **THEN** 版本写入 lockfile；升级需显式 `npm update`，不随壳源码同步漂移

### Requirement: 同步漂移可判

共享壳 SHALL 只有一个源，各宿主内的副本 SHALL 由同步机制产生；副本与源不一致时 SHALL 被门判为漂移并指名差异文件，MUST NOT 允许宿主就地修改副本后继续发布。**facet-components 以 npm 版本为唯一真源，漂移判定改为：各宿主 lockfile 中的版本必须与 `fd-build-channel` 发布基线一致；私自修改 node_modules 內文件视为违例。**

#### Scenario: 宿主私改 node_modules 被发现

- **WHEN** 宿主直接修改 `node_modules/@finddatatechnology/facet-components` 内文件
- **THEN** `fd-build-channel` 对比 lockfile 与发布基线，报违例并指名包

### Requirement: 每宿主须有哨兵

每个接入共享壳的宿主 SHALL 具备渲染哨兵：对壳所承载的入口逐一断言可见。共享壳升级 SHALL 以全部宿主哨兵皆绿为放行条件。**接入 facet-components 的宿主 SHALL 额外具备「范式零件哨兵」：在真实页面中渲染至少一个 DataTable、一个 MasterDetail、一个 FormDialog、一个 DashboardGrid，断言渲染无错、交互可用、主题变量生效。**

#### Scenario: 范式哨兵捕获破坏性变更

- **WHEN** facet-components 发布 2.0.0 移除 DataTable `columns` 必填
- **THEN** 宿主范式哨兵因缺少 columns 报错；发布被阻断直到宿主适配
