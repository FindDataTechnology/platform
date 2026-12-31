# 存量项目 Tide 化（Tide Adoption）：把传统项目改造成 Tide 项目

> 适用对象：已经能跑、但缺少「蓝图→故事验收→测试绑定→CI 证据→可验证门禁」闭环的存量仓库。
> 目标不是把旧项目重写一遍，而是给它装上 Tide 的运行骨架，让后续每一次改动都自动进入同一条证据链路。
> 入口：`tide-guide` 1.68.2 的 `tide-adopt` 技能（`packs/tide-guide/skills/tide-adopt/SKILL.md`）+ `scripts/tide-adopt.mjs`。

## 1. 什么叫“是一个 Tide 项目”

一个项目达到 Tide 模式，不看它有没有装 `tide` 命令，而看六个面是否同时成立：

| 面 | 判据 | 载体 |
| --- | --- | --- |
| 蓝图 | 有按领域拆分的用户故事与 Given/When/Then 验收场景 | `product-blueprints/*.yaml` |
| 测试绑定 | 每条关键验收场景至少有一个真实测试绑定；测试断言与场景对应 | `verification/verification.yaml` |
| CI 证据 | CI 固定运行 `validate` + `run-node` + Playwright 证据模式并产出截图/录屏 | `.github/workflows/ci.yml` 等 |
| 视觉证据 | 用户可见 UI 故事有 `visual: true` 的 Playwright 绑定，缺截图/录屏不通过 | `e2e/*.spec.*` + `verification/verification.yaml` |
| 可验证性门禁 | 新改动写测试即写证据；UI 改动需同批视觉绑定，源码改动需同批绑定测试，改动测试必须被 binding 引用 | `scripts/check-verifiability.mjs` + CI PR 门禁 |
| 交付节奏 | OpenSpec change / flow 模板 / 证据迭代可回写 Tide 看板 | `openspec/`、`verification/iterations/`、`#/tide?view=evidence` |

缺任何一面都不是失败，只是还停在某个接入等级；迁移是增量的、可反复执行的。

## 2. 接入等级（L0 → L4）

| 等级 | 定义 | 下一步 |
| --- | --- | --- |
| `L0-traditional` | 没有蓝图，也没有验证清单/绑定 | 建蓝图基线 + 验证清单骨架 + CI 接入 |
| `L1-blueprinted` | 有目标蓝图故事与验收场景，但还没有绑定测试 | 补挂存量测试、建 CI 证据环节 |
| `L2-bound` | 已有绑定测试，但 CI 还没有固定运行/产出证据 | 接 CI validate/run-node/视觉证据，并补可验证性门禁 |
| `L3-evidenced` | CI 证据链路成立，但视觉证据或实现时机检未补齐 | 补 UI visual Playwright 与 `check-verifiability` 门禁 |
| `L4-tide-native` | 六面齐全，后续改动被机检强制带绑定证据 | 保持迭代回补覆盖率；按领域继续补历史缺口 |

## 3. 六步迁移法（可重复执行）

### 第 0 步：只读审计

```bash
node scripts/tide-adopt.mjs audit --workspace . \
  --out docs/tide-adoption-report.md --json-out docs/tide-adoption-report.json
```

输出：`tide-adoption-audit/1` JSON 与 Markdown 账本——等级、每面 PASS/GAP/N/A、蓝图/测试/UI/CI/OpenSpec/迭代盘点、按优先级排序的缺口。对完全没有 Tide 痕迹的传统仓库也应正常输出，不崩溃、不伪造数据。

### 第 1 步：出迁移计划（按阶段排优先级）

```bash
node scripts/tide-adopt.mjs plan --workspace . --out docs/tide-adoption-plan.md
```

阶段固定为 `baseline`（蓝图/清单/CI 基础）→ `bind`（存量测试补挂）→ `evidence`（CI 证据/视觉证据/证据迭代）→ `governance`（可验证性门禁/OpenSpec/指南）。每条任务带原因、动作与可复跑命令，优先 P0。

### 第 2 步：安全 bootstrap（只补缺、不覆盖）

```bash
node scripts/tide-adopt.mjs bootstrap --workspace . [--dry-run]
```

- 只在缺失时创建 `verification/verification.yaml`（空 bindings 骨架）、`docs/tide-adoption-report.md`、`docs/tide-adoption-plan.md`；
- 已有文件一律 skip，不覆盖已有绑定或文档；
- 不自动生成假的蓝图/假测试/假证据——需要人或 Tide `tide-explore` 按领域共创。

### 第 3 步：蓝图与存量测试回补

1. 蓝图基线：按领域在 `product-blueprints/<domain>.yaml` 写用户故事 + 至少一条可触发 Given/When/Then 验收（`tide-explore`）。
2. 存量测试回补：
   ```bash
   node scripts/tide-verification-audit.mjs --out verification/backfill-report.md
   ```
   从报告的未绑定故事缺口里，优先选**用户可见、已有测试、近期改过**的故事；只挂断言与场景真正对应的测试；mock/mixed 必须写 `note`；每批补完跑：
   ```bash
   node scripts/tide-verification.mjs validate --manifest verification/verification.yaml
   ```
3. 历史缺口允许逐步补，不要求一次性刷满覆盖率；但不允许为了凑数乱挂。

### 第 4 步：CI 证据与视觉证据

- 新增/修改测试同时登记 `verification/verification.yaml` binding（`blueprint` / `story` / `scenario` / `tests`）。
- UI 改动必须有 `visual: true` 的 Playwright 绑定：真实页面执行交互断言，`testInfo.attach` 显式附关键截图，证据模式（`PW_VERIFY_EVIDENCE_DIR`）自动截图 + 录屏。
- 跨进程/服务/存储/协议边界的改动至少一条真实链路测试；mock 单测只作补充，`evidenceMode: mock|mixed` 必须写清 note。
- CI 固定运行 `tide-verification.mjs validate`、`run-node`、Playwright 证据任务，并由 `sync`/`ingest` 写入 `verification/iterations/<id>/`。

### 第 5 步：可验证性门禁

```bash
node scripts/check-verifiability.mjs --base origin/main --head HEAD
```

- UI 改动：同批必须有 `visual: true` Playwright binding 及改动测试，否则失败；
- 非 UI 源码改动：同批必须有被 binding 引用的改动测试，否则失败；
- 任何改动测试未被 binding 引用：失败；
- 临时豁免只能进 `verification/verifiability-waivers.json`（`files` / `reason` / `owner` / 未来 `expires`），过期或缺字段失败。

### 第 6 步：进入 Tide 交付节奏

- 需求走 `tide-flow` / `tide-sprint`：先 `tide-goal` 分道，deep 走目标契约→蓝图→change→派发→验收合并；fix 车道也必须带绑定测试与视觉证据。
- 每轮迭代收尾跑 `tide-verification-audit` 更新缺口账本，CI 证据经 `tide-verification.mjs ingest` 回写蓝图 sidecar 与看板。
- 每完成一批回补，重跑 `tide-adopt.mjs audit` 看等级与非覆盖率变化；Tide 化是持续状态，不是一次性脚本。

## 4. 第一案例：本仓库（2026-12-31）

- 现状：65 个蓝图 / 739 条故事 / 1669 个验收场景；`verification/verification.yaml` 41 条绑定（38 node / 3 playwright，3 条 visual），已绑定 29 故事 / 41 场景；CI 已接 validate/run-node/证据任务；可验证性门禁已接入 PR；`tide-adopt audit` 输出 `L4-tide-native`（100% 门禁通过），迁移计划保留 1 条 P2 `coverage-backfill` 回补任务。
- 覆盖缺口仍在（故事覆盖约 3.9%、场景覆盖约 2.5%），且 Base `/dashboards` 等近期界面工作还需要补同批 `visual: true` 绑定——所以 L4 代表“机制已成立”，不代表“历史测试全部补挂完”。
- 下一轮回补顺序：先补近期改动过的用户可见故事（Base Pack Workbench / Tide 控制台），再按蓝图分领域补已有测试。

## 5. 验收口径（Definition of Done）

- `node scripts/tide-adopt.mjs audit --workspace . --json` 输出合法 `tide-adoption-audit/1`；
- 等级从当前值提升到下一等级时，对应门禁从 `gap` 变 `pass`，且不是靠改审计代码或伪造文件；
- `node scripts/tide-verification.mjs validate --manifest verification/verification.yaml` 通过；
- 新补绑定中的 node 测试本地可独立跑绿，visual 绑定在证据模式能产出截图与录屏；
- `check-verifiability` 对本次迁移提交通过；
- 迁移报告/计划/审计账本可作为下一次迭代输入，不需要重新人工盘点。
