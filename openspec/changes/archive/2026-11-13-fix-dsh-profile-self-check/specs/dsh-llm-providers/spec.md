## ADDED Requirements

### Requirement: profile 生成器的自检必须可运行且可失败

`node dsh-profile.js` 这个自检 SHALL 能在真实入口位置跑完，并且任一被检查的不变量被违反时 MUST 以非零退出码结束。

- 模块图 SHALL NOT 形成「async 入口 + 静态回边」的环：入口模块（`dsh-profile.js`）带 top-level await，任何被它懒加载、又静态 import 它的模块 MUST 改为依赖叶子模块。
- 自检里的每条不变量 SHALL 以抛错方式表达（`check()`），MUST NOT 只用 `console.assert`（只打日志、退出码仍为 0 的断言不构成闸）。
- 自检 SHALL 在结束时清掉自己制造的产物（自检 agent 的 preset 定义与其 patch 行、pack 技能根、临时 DB），MUST NOT 在 `$DSH_HOME` 里留下指向不存在实体的行。

#### Scenario: 入口即 async 模块时不发生死锁

- **WHEN** 以 `node dsh-profile.js` 运行（`dsh-profile.js` 是入口，且它带 top-level await）
- **THEN** 进程 SHALL 跑完整段自检并以 `exit 0` 结束
- **AND** MUST NOT 出现 `Detected unsettled top-level await`

#### Scenario: 不变量被违反时自检变红

- **WHEN** 生成的 provider 块里重新出现路由级 `reasoning:`（或恢复那条静态回边）
- **THEN** 自检 MUST 以非零退出码结束，并打印被违反的不变量
- **AND** 验证脚本 `scripts/test-dsh-profile-self-check.mjs` MUST 报红

#### Scenario: 自检产物不残留

- **WHEN** 自检正常跑完一次
- **THEN** `$DSH_HOME` 里 MUST NOT 留下自检 agent 的 preset 定义或它的 patch 行
- **AND** 隔离运行时，所有写入 SHALL 落在传入的 `$DSH_HOME` 内
