## Why

2026-11-15 审计：仓里有 **4 处**单元测试目录，而车道只跑其中一处。

| 目录 | 文件 | 断言 | 在车道里？ |
|---|---|---|---|
| `scripts/test-*.mjs` | 673 | — | ✅ 8 分片 |
| `lib/*.test.js` | 8 | **129**（全绿） | ❌ 无任何脚本/工作流引用 |
| `agent-runner/test/*.test.mjs` | 6 | **37**（全绿） | ❌ 同上 |
| `test/*.test.mjs` | 12 | **84** | ❌ 同上 |

这不是「少跑几条」，而是**两个已经坏掉的测试文件从来没被人发现**：

1. `test/memory-dashboard.test.mjs`：它用 `module.registerHooks` 现场转译 `web/src/pages/MemoryPage.tsx`，
   并用一个 data: URL 桩替换 `react` / `react-i18next` / `react-router-dom` / `@/api/memory`。
   页面后来新增了 `import { Tabs } from "@/components/ui/tabs"`（第 16 行），而桩里没有 `Tabs`
   ⇒ 模块装载即 `SyntaxError: The requested module '@/components/ui/tabs' does not provide an export named 'Tabs'`，
   **红 9/9**。补一行桩导出后 9/9 绿。
2. `test/supply-instance-report.test.mjs`：按 vitest 语法写的（`import { describe, expect, it, beforeEach } from "vitest"`），
   而**仓里没有任何 `package.json` 声明 vitest**（root / app / web / miniapp 全查过）⇒ 它从出生起
   一次都没执行过，跑起来直接炸在 `@vitest/runner`。改用 node:test + `assert/strict` 后 6/6 绿。

同一形态在 `miniapp/` 里还有一层：它的 `test:unit` **手写 7 个文件路径**，而实有 9 个测试文件
（`src/lib/recorder.test.mjs`、`src/lib/talk-gesture.test.mjs` 不在清单里）；`miniapp-ci.yml`
更只跑 `test:markdown`（1 个文件）。按目录拍平后实测 **107 条断言全绿**。

**为什么会这样**：套件的定义是「`scripts/` 里像 `test-*.mjs` 的东西」，于是写在别处的测试天生是孤儿，
而没有任何判据会红。更糟的是**规格与闸把这个窄口径钉成了契约**——`ci-pipeline` 的
"Unit tests are machine-independent" 正文写的就是 `scripts/test-*.mjs`，
`scripts/test-unit-shard-coverage.mjs` 还断言「unit 文件必须都在 `scripts/` 下」。
一个把缺陷写成契约的闸，比没有闸更坏：它会让下一份同样窄的实现看起来是「按规格来的」。

## What Changes

- **一处定义，四处枚举**：`scripts/unit-shard.mjs` 的 `unitFiles()` 从单 glob 改为目录并集
  （`scripts/test-*.mjs` + `lib/*.test.js` + `test/*.test.mjs` + `agent-runner/test/*.test.mjs`）。
  列出的目录里**新出现的测试文件自动进车道**——方向必须是这个，否则下次还要靠人事后发现。
- **不能在本车道跑的文件必须自己说**：新增 `// lane-skip: <理由>` 标记（头 4000 字符内），
  被跳过时逐个点名（沿用既有的 `// workspace-only:` 机制），不许静默少跑。
- **本地与 CI 同一份定义**：`package.json` 的 `test:unit` 改为
  `node scripts/unit-shard.mjs --run --shard 1/1`（不再自己写一份 glob）。
- **两个腐坏文件修好**：`test/memory-dashboard.test.mjs`（桩补 `Tabs` 导出）、
  `test/supply-instance-report.test.mjs`（vitest → node:test，语义逐条对应：
  `toBe`→`assert.equal`、`toEqual`→`assert.deepEqual`、`toContain`→`assert.match`）。
- **闸改成正向判据**：`scripts/test-unit-shard-coverage.mjs` 不再断言「都在 scripts/ 下」，改为
  ①文件列表 == 声明目录的并集；②每个 unit 文件都落在声明目录里；③**临时仓里新增一个测试文件必须被拾到**；
  ④**车道外的 `*.test.*` 文件是缺陷**（`app/test/` 与 `miniapp/` 带各自的车道归属写明）。
- **miniapp 同一形态一并修**：`test:unit` 由 7 个手写路径改为目录 glob（9 文件 / 107 条），
  `miniapp-ci.yml` 跑 `test:unit` 而不是只跑 `test:markdown`。

**不做**：不动 e2e / Playwright 车道；不给 `app/test/` 换跑道（它已有 app-build / app-e2e 两条）；
不引入任何运行期依赖；不重排既有 673 个文件的落片（round-robin 保持）。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `ci-pipeline`：改写 "Unit tests are machine-independent" 的正文（套件 SHALL 由目录并集枚举，
  车道外的测试文件是缺陷）；改写「非 web 客户端纳入 ubuntu 经济门」里 miniapp 那一半
  （门从 markdown 单文件扩到 `test:unit`）。

## Impact

- 代码：`scripts/unit-shard.mjs`、`package.json`、`scripts/test-unit-shard-coverage.mjs`、
  `test/memory-dashboard.test.mjs`、`test/supply-instance-report.test.mjs`、
  `miniapp/package.json`、`.github/workflows/miniapp-ci.yml`。
- 车道容量：可跑文件 **698**（原 667），8 片严格划分最大差仍为 1；新增 26 个文件，
  实测耗时（本地串行）：`lib/` 129 条、`agent-runner/test/` 37 条、`test/` 84 条，合计 < 60s。
- 已知边界：`lib/console-blocks-spec.js` 与 `lib/plugin-contribution-spec.js` 名字里有 `spec`
  但**是源模块**（console 块与插件贡献类的唯一定义），不按 `*.test.*` 收录——已在闸的注释里写明，
  免得下一轮审计把它们当漏网。
- 剩余风险：`test/memory-dashboard.test.mjs` 依赖 `web/node_modules` 里的 typescript
  （CI 的 unit job 本来就跑 `npm run web:install`）；若哪天 unit job 去掉那步，它会红而不是静默跳过。
