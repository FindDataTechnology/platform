# tide-collector-delivery — spec delta

## ADDED Requirements

### Requirement: collector 提交前显式过仓库门

collector 的交付提交（`scripts/tide-run-backlog.mjs` 的 `commitDelivery`）在 `git add` 之前
SHALL 对白名单内的改动文件执行仓库门：凡命中代码口径（与 `scripts/lint-changed.mjs` 的
`CODE_PATH`/`CODE_EXT` 及 `scripts|test|e2e/` 前缀一致）的文件，SHALL 以
`node scripts/lint-changed.mjs --files <这些文件>` 判定；改动触及 locale 树
（`web/src/locales/` 或 `app/src/i18n/`）时，SHALL 额外执行 `node scripts/check-locales.js`。
任一命令非零退出 SHALL 使本次提交不发生（不 `git add`、不 `git commit`），返回
`reason: "repo_gate_failed"` 并在日志点名失败命令与其输出尾部。

#### Scenario: lint 违规的交付不产生提交
- **WHEN** 白名单内代码文件存在 lint 违规（`lint-changed.mjs --files` 非零退出）
- **THEN** `commitDelivery` SHALL 返回 `committed:false` 且 `reason:"repo_gate_failed"`，worktree 不被暂存，无新 commit

#### Scenario: 干净交付照常提交
- **WHEN** 白名单内代码文件全部通过仓库门
- **THEN** `commitDelivery` 按原顺序 `git add` + `git commit`，返回 `committed:true` 与 sha

#### Scenario: 纯文档提交不跑代码门（负向对照）
- **WHEN** 白名单内文件全部为非代码文件（如 `openspec/**/*.md`）
- **THEN** 不执行 `lint-changed.mjs`，不执行 `check-locales.js`，提交行为与变更前逐字节一致

#### Scenario: locale 树改动追加 locales 门
- **WHEN** 白名单内包含 `web/src/locales/<locale>/common.json` 或 `app/src/i18n/*.json`
- **THEN** collector 在提交前额外执行 `check-locales.js`，其非零退出同样阻止提交

### Requirement: 仓库门决策为无副作用的可测试纯函数

门决策 SHALL 以独立模块（`scripts/lib/collector-gates.mjs`）的纯函数
`collectorGatePlan({ files, hasBiome })` 实现，返回 `{ biomeFiles, locales }`：`biomeFiles`
为按代码口径过滤后的文件列表，`locales` 为布尔（是否触及 locale 树）。该函数 MUST NOT
执行 git、子进程或文件 IO，可被 `node --test` 零副作用覆盖；代码口径正则 MUST 与
`scripts/lint-changed.mjs:31-32,137-142` 同步并在模块内注释出处。

#### Scenario: 代码文件进入 biome 名单
- **WHEN** files 含 `server/tide-gate.js` 与 `openspec/changes/x/tasks.md`
- **THEN** 返回 `biomeFiles: ["server/tide-gate.js"]` 且 `locales:false`

#### Scenario: locale 改动置 locales 真
- **WHEN** files 含 `web/src/locales/ja/common.json`
- **THEN** 返回 `locales:true`

#### Scenario: 空名单零开销
- **WHEN** files 为空或全为非代码文件
- **THEN** 返回 `biomeFiles: []` 且 `locales:false`
