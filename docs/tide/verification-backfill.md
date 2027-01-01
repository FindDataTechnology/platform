# Tide 验证补挂规范：历史测试挂账、视觉证据与审计闭环

> 状态：v1（2026-12-30）。对应蓝图故事 `us-tide-verification-historical-backfill`（`product-blueprints/tide-verification.yaml`）。本文规定既有测试如何补挂到蓝图故事/验收场景、视觉证据如何留存、以及如何用审计脚本持续追踪缺口。

## 1. 为什么需要补挂

仓内已有大量测试与蓝图，但不少测试写于验证绑定机制之前：测试代码存在、CI 也会跑，却无法回答“这条测试验收的是哪条蓝图故事的哪个场景”“本次迭代之后用户实际看到的界面是什么样”。补挂的目标不是把覆盖率刷成 100%，而是建立一份**可核对的账本**：

- 每条验证绑定必须有真实的 `product-blueprints/*.yaml` → `user_stories[].id` → `acceptance[].id`；
- 测试文件里的断言要能对应场景的 given/when/then；
- 用户可见的 UI 故事需要有真实页面的截图/录屏证据，而不是只有 API 或 DOM 断言；
- 历史缺口按蓝图分组公开列出，后续迭代可以逐项补齐，不再“做了大家都不知道”。

## 2. 补挂规则

### 2.1 绑定清单

唯一清单是 `verification/verification.yaml`（schema `tide-verification-manifest/1`）。每条 binding 至少包含：

- `id`：全局唯一；
- `blueprint` / `story` / `scenario`：真实存在且一一对应；
- `title`：人可读标题；
- `evidenceMode`：`real` | `mock` | `mixed`；
- `note`：`mock` / `mixed` 必须写清夹具、mock 了哪一层、没有证明什么；
- `tests[]`：`kind: node` 或 `kind: playwright`，文件必须存在；playwright 用 `titleIncludes`（或 `title`）精确匹配用例标题。

约束：

1. **新用户可见故事/验收场景**：开发时若新增或改动用户可见行为，必须同时登记绑定；一时无法补齐的，必须明确列入 `verification/backfill-report.md` 的待补账本（由审计脚本自动生成），不得默默跳过。
2. **历史测试补挂**：优先选择蓝图验收文本里已点名或与测试断言直接对应的文件；不允许为了凑数把不相关测试挂到场景上。
3. **`mock` / `mixed` 诚实标注**：单测夹具、route mock、临时数据库等必须写 `note`；`mixed` 表示真实页面/真实文件与 mock 数据混合，不能冒充线上实证。
4. **无重复 scenario**：同一 `blueprint + story + scenario` 只能出现一条 binding；`validate` 与审计都会检查。
5. **不依赖外网与真实服务**：新挂 node 测试应在本地可独立通过（进程内夹具 / 临时目录）；需要外部服务的测试不要挂入默认清单，或改为契约测试并注明。

### 2.2 视觉证据留存

对 `visual: true` 的用户可见故事：

- 必须绑定 `kind: playwright` 用例，且用例在真实本机 facet shell（`E2E_FACET_SHELL_PORT`，默认 `3209`）页面执行真实路由与交互断言；不允许只用 `page.setContent` 伪造页面（验证体系自身的演示用例除外）。
- 用例通过 `testInfo.attach(<name>.png, { path, contentType: "image/png" })` 显式附上关键页面 PNG 截图；只依赖 Playwright 自动截图不作为唯一关键截图。
- CI 以 `PW_VERIFY_EVIDENCE_DIR` 证据模式运行（`screenshot: "on"`、`video: "on"`），由 Playwright 自动录制视频；`sync` 检查 `visual: true` 绑定必须同时有截图与录屏，缺一即失败。
- 使用 route mock 提供确定性数据时，`evidenceMode` 写 `mixed` 并在 `note` 说明真实页面层与 mock 数据层各自是什么。

### 2.3 CI 固定环节

- `gates` job 的 `Verification manifest` 运行 `node scripts/tide-verification.mjs validate --manifest verification/verification.yaml`，是**硬门禁**：清单格式错误、悬空绑定、重复场景、mock/mixed 缺 note 都会失败。
- `verification-evidence` job 的 `Verification backfill audit (non-blocking ledger)` 运行 `scripts/tide-verification-audit.mjs`，把 Markdown 报告与 JSON 摘要写入 `verification-artifacts/verification-backfill/`，随 `tide-verification-evidence` artifact 上传。该步骤 `continue-on-error: true`，**不因历史未覆盖阻断 CI**；但清单缺失/不可解析/结构错误仍会在日志和退出码中显式报错。
- 绑定测试的通过/失败仍由既有 `gates`（node）与 `e2e` shard 1（playwright）执行并进入 `verification-evidence` 聚合；审计只负责缺口账本，不替代测试门禁。

## 3. 审计脚本与报告

运行：

```bash
node scripts/tide-verification-audit.mjs --out verification/backfill-report.md
node scripts/tide-verification-audit.mjs --json
node scripts/tide-verification-audit.mjs \
  --out verification-artifacts/verification-backfill/backfill-report.md \
  --json-out verification-artifacts/verification-backfill/backfill-summary.json
```

输出内容：

- 蓝图统计：含 `user_stories` 的蓝图文件数、故事总数、验收场景总数；
- 覆盖统计：已绑定故事/场景数、覆盖率、绑定总数（node / playwright / visual）；
- 未绑定故事缺口：按蓝图分组列出未绑定故事 ID/标题/状态；
- 被验证清单引用的测试文件：类型、绑定数、磁盘是否存在；
- 仓内候选测试文件统计：总数、扩展名分布、顶层目录分布、已引用/未引用数量；
- 结构错误：蓝图解析失败、悬空绑定、重复场景绑定（fail-closed）。

缺失 `verification/verification.yaml`、清单不可解析或蓝图目录缺失时，CLI 以非零退出并输出 `fail-closed` 信息；不允许把“没有账本”审计成“零缺口”。

## 4. 迭代机制

每轮迭代收尾固定执行一次：

1. 跑 `node scripts/tide-verification.mjs validate --manifest verification/verification.yaml`；
2. 跑 `node scripts/tide-verification-audit.mjs --out verification/backfill-report.md`，把报告与代码一起提交（或在 CI artifact 中查看）；
3. 从报告的“未绑定故事缺口”中选择下一批要补的故事：优先用户可见、已有测试、近期改动过的故事；
4. 补挂后同步更新 `verification/verification.yaml` 与测试用例（必要时新增视觉用例），再跑 `validate`、相关 node 测试与 Playwright 证据模式；
5. CI 集中跑完后由 `scripts/tide-verification.mjs ingest` 回写迭代记录与蓝图 sidecar，使看板 `/tide?view=evidence` 能看到本次迭代的证据。

## 5. 代码与产物位置

| 文件 | 作用 |
| --- | --- |
| `scripts/tide-verification-audit.mjs` | 补挂审计 CLI（`--out`、`--json`、`--json-out`） |
| `lib/tide-verification-audit.js` | 蓝图/清单扫描、统计、缺口与 Markdown/JSON 输出核心 |
| `lib/tide-verification-audit.test.mjs` | 临时夹具统计验证与缺失清单 fail-closed 单测 |
| `verification/verification.yaml` | 绑定清单（历史补挂 + 视觉绑定统一登记） |
| `e2e/tide-verification-historical-visual.spec.js` | 既有非验证体系故事的视觉验证用例（真实 facet shell + 截图/录屏） |
| `verification/backfill-report.md` | 本次审计生成的缺口账本 |
