# 领域范式跨项目推广（Domain Pattern Rollout）

> 解决的问题：设计好的领域范式不能只停留在 FACET 当前仓库的 `product-blueprints` 与 `domains/<domain>/pattern-modules` 里。相关存量项目（`fd-lex`、`fd-erp`、`fd-wanxing` 等）也需要能一键审计、引导接入、随范式升级批量跟进，而且不伪造实现证据、不覆盖手写代码。

## 1. 业务边界：两个构造器，一个范式标准

| 对象 | 构造器 | 管什么 |
| --- | --- | --- |
| 当前 FACET 仓库 | `lib/domain-pattern.js` + `scripts/domain-pattern.mjs` | 本仓 `product-blueprints/<domain>.yaml`、领域 pin、模块实现证据（67 个模块）与 `pattern-modules` 巡检 |
| 存量相关项目 | `lib/domain-pattern-rollout.js` + `scripts/domain-pattern-rollout.mjs` | 项目根 `domain-pattern.yaml` pin、受管 `contract.mjs`、模块骨架/接口说明、审计缺口与批量推广 |

范式文档 `docs/domain-patterns/patterns/<id>@<version>.yaml` 是唯一权威；两边的模块目录约定保持一致：`domains/<domain>/pattern-modules/<patternId>/<moduleId>/`。

## 2. 项目侧落盘约定

存量项目根目录新增可编辑的 `domain-pattern.yaml`：

```yaml
schema: domain-pattern-adoption/v1
domain: serious-text
pattern: retrieval-catalog@0.3.0
source: docs/domain-patterns
updated: '2026-12-31'
```

构造器会在项目内生成：

- `domains/<domain>/pattern-modules/<patternId>/contract.mjs`：受管生成契约，首行带 `@generated-by: domain-pattern/<id>@<version> module=_contract`；
- `generated` 模块：`manifest.mjs` 受管生成；
- `editable` / `scaffold` 模块：仅在缺失时创建 `README.md`，已有不覆盖，请自行补充实现说明与证据；
- `implementation.json` **不会自动生成**，必须由项目侧按真实实现提供 `evidence`/`platform_bindings`。

受管文件保护沿用 `checkManagedWrite`：

- 没有 `@generated-by` 标记的手写/外来文件 → 拒绝覆盖（`module-blocked` / `contract-blocked`）；
- 标记匹配但内容陈旧 → 生成 `module-stale` / `contract-stale`，`--write` 时重写；
- 已有 `README.md` → 保留不覆盖。

## 3. 审计语义（不编造通过）

`auditProjectPattern` 输出 `domain-pattern-project-audit/v1`，报告：

- `adoption`: `unadopted` / `outdated` / `adopted`；
- `pattern`: 当前 pin、最新版本与目标版本；
- `modules[]`: 每个模块文件状态（`present`/`missing`/`stale`/`blocked`）与 `implementation.state`（只看项目真写的 `implementation.json`）；
- `contract.status`: `missing`/`stale`/`blocked`/`current`；
- `platformBindings.missing`: 范式 `platform_bindings.required` 中没有已实现模块绑定证据的能力；
- `verification[]`: `platform-bindings` 类门可按模块证据判定 `pass/gap`；其余门因需要项目级验收证据，明确标 `pending`，不冒充通过；
- `gaps[]`: 全部缺口，`ok` 仅在零缺口时为 `true`。

`facts` 只做只读探测（README/package.json/pyproject/go.mod/Cargo.toml/Dockerfile/测试目录/CI workflow/openspec/Tide verification/蓝图目录），不猜技术栈能力。

## 4. CLI

```bash
# 单项目只读审计（不写任何文件）
node scripts/domain-pattern-rollout.mjs audit --domain serious-text --project ../fd-lex

# 单项目 dry-run（默认不写，展示将创建/重写/拒绝哪些文件）
node scripts/domain-pattern-rollout.mjs apply --domain serious-text --project ../fd-lex

# 单项目引导接入（写入受管文件与 manifest）
node scripts/domain-pattern-rollout.mjs apply --domain serious-text --project ../fd-lex --write

# 已有项目 pin 升级到对照表最新版本
node scripts/domain-pattern-rollout.mjs apply --domain serious-text --project ../fd-lex --write --upgrade

# 批量 dry-run，并产出缺口报告
node scripts/domain-pattern-rollout.mjs rollout --out docs/domain-patterns/rollout-report.md --json

# 批量写入引导接入（含报告）
node scripts/domain-pattern-rollout.mjs rollout --write --out docs/domain-patterns/rollout-report.md --json
```

参数：`--repo <dir>` 指定范式标准所在仓库（默认当前目录）；`--portfolio <file>` 指定项目组合清单（默认 `docs/domain-patterns/project-portfolio.yaml`）；`--projects-root <dir>` 指定 `repo:` 相对路径的根（默认标准仓库父目录）；`--pattern <id@version>` 覆盖对照表中的目标 pin。

退出码：`0` 干净；`1` 有缺口/不可达项目/被拒文件；`2` 用法或输入错误。

## 5. 批量推广清单（Portfolio）

`docs/domain-patterns/project-portfolio.yaml`（schema `domain-pattern-project-portfolio/v1`）登记了一期 15 个领域对应的 16 个既有项目仓库（`fd-erp` 与 `fd-erp-vertical-api` 同属 `erp`，因此共 16 条）。`paas-invest-consolidation-20261229` 等未落盘仓库在 rollout 中会明确标为 `PROJECT_UNREACHABLE`，不会静默跳过。

推广节奏：

1. **先 dry-run** 得到全量缺口报告（`rollout --out ...`）；
2. 选择确定性好的代表项目 `apply --write` 生成 manifest/契约/骨架，补齐其真实 `implementation.json` 与验证门；
3. 再批量 `rollout --write` 引导其余项目接入，各自按蓝图/故事/测试补实现证据；
4. 同仓迭代范式版本（0.3.0 → 0.4.0）时，升级 `patterns/*.yaml` 与 `domain-pattern-map.yaml` 后，先用 `rollout --upgrade`（dry-run 看影响面），确认后再 `--write --upgrade` 批量升级项目 pin 与受管文件。

## 6. 测试

```bash
node --test lib/domain-pattern-rollout.test.mjs
```

覆盖：未接入项目审计、dry-run 不落盘、`--write` 幂等、拒绝覆盖手写/外来文件、`--upgrade` 才升级既有 pin、批量 rollout/不可达项目/报告渲染。

## 7. 用 Tide 的 pattern-shaping 模式驱动塑形与并行回补

范例/范式不只是文档：仓库内置了 Tide 开发模式 **`pattern-shaping`（范例塑形模式）**，继承 `fast-sprint` 的 18 槽并行、批次 CI 与显式发布治理，但把四个阶段改写为「塑形规划 → 按范例塑形 → 塑形验收 → 批次集成与发布」，并把关键约束固定进 mode 提示词与手册（`modes/pattern-shaping/mode.json`、`modes/pattern-shaping/materials/pattern-shaping-playbook.md`）：

- 规划和实现只读 `domain-pattern.yaml`、范式 `patterns/<id>@<version>.yaml`、项目内 `contract.mjs` 与 audit 缺口；
- 工作包只拥有自己的模块与验证分片 `verification/bindings/<blueprint>-<packet>.yaml`，不修改共享的 `verification/verification.yaml`；
- 实现必须来自项目真实代码与真实测试，生成器只负责 bootstrap，`implementation.json` 不能伪造；
- 验收必须同时跑项目测试、验证清单校验与 `domain-pattern-rollout audit`，剩余缺口如实记录。

查看与选用：

```bash
facet mode list --verbose
facet mode validate --id pattern-shaping
facet mode use pattern-shaping   # 或派发时显式 --mode pattern-shaping
```

### 并行验证清单分片

`lib/tide-verification-manifest.js` 让 root manifest 自动合并同级 `verification/bindings/*.yaml`（按文件名排序，schema `tide-verification-bindings/1`）。`validateManifest` 与 `tide-verification-audit` 都读取合并后的清单，重复 binding id / 重复 story+scenario 仍会被拒绝；根清单和分片一起参与 provenance 哈希。这样 18 个并行工作包各写各的分片文件，不会在同一个 YAML 上互相冲突。

### 生成可派发的补挂工作包

```bash
# 只读查看将要生成的包
node scripts/tide-backfill-packets.mjs --limit 5 --target-new 3

# 落盘为 openspec/changes/verify-backfill-*（已存在不覆盖；--force 才重写）
node scripts/tide-backfill-packets.mjs --limit 5 --target-new 3 --write
```

每个生成包包含 `proposal.md`、`tasks.md`、`acceptance.yaml` 与确定性验收脚本：验收脚本检查根清单哈希未变、owned 分片存在、审计 ok、该蓝图已绑定场景数达到 `基线 + target-new`。这些 change 可直接被 Tide 以 `pattern-shaping` / `fast-sprint` 模式按 18 槽并行派发。
