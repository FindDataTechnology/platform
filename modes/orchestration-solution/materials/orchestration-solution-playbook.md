# 领域编排解决模式手册（Orchestration Solution Playbook）

## 这个模式解决什么问题

把长程目标、领域蓝图、编排模块与场景级验证绑定收敛成一个可复用的 18 槽执行面：
`orchestration-solution@1.0.0` 定义六个模块（goal-contract / packet-partition /
acp-parallel-dispatch / verification-bindings / narrative-memory / self-iteration），
各 0.4.0 领域范式通过 `orchestration_bindings` 挂接它，平台侧由
`platform-capabilities.yaml@1.1.0` 的 7 项编排能力提供真实实现。

## plan（编排规划）

1. 跑确定性巡检拿到真实缺口与 18 槽工作包计划：
   `node scripts/domain-orchestration.mjs verify --all --strict`
   `node scripts/domain-orchestration.mjs plan --domain <domain> --max-slots 18`
2. 工作包按 story id 与 `verification/bindings/<domain>-<packet>.yaml` 分片隔离；
   不改共享根清单 `verification/verification.yaml`。
3. 每个包写清可观察验收判据与确定性验收命令，禁止把 scaffold 生成当 implemented。

## 存量项目仓（domain-pattern rollout）

已接入领域范式的存量项目仓（根有 `domain-pattern.yaml`，模块骨架在
`domains/<domain>/pattern-modules/<patternId>/<moduleId>/`）用同一个模式跑：

1. 缺口来源不是 openspec/blueprint，而是 `scripts/domain-pattern-rollout.mjs audit`
   的审计缺口：`module-pending`（模块未登记实现证据）、`platform-binding-missing`
   （平台能力没有已实现模块的绑定证据）、`verification-pending`（需项目级验收）。
   sprint 规划会把 `module-pending` 的每个模块切成一个独立工作包（候选 id
   `domain-pattern:<domain>:<moduleId>`），模块全部实现后若仍有缺绑定再切一个
   `domain-pattern:<domain>:bindings` 包。
2. 每个模块包只改自己的模块目录：写 `implementation.json`
   （`schema: domain-pattern-module-implementation/v1`，`status: implemented`，
   `evidence` 指向本项目真实存在的代码/测试路径，`platform_bindings` 按模块
   声明的平台能力逐项给出 evidence），并跑本包相关的项目测试。
3. 验收：`node scripts/domain-pattern-rollout.mjs audit --domain <domain> --project . --repo <FACET 仓> --json`
   中本模块 `implementation.state=implemented`、对应缺口消失；无法真实实现时如实
   `BLOCKED`，不要写空 implementation.json 或把 scaffold 当实现。

## implement（ACP 并行实现）

- 每包独立 worktree + 租约，全局 18 槽，经 ACP 并行派发；
- 只改本包拥有的故事实现、模块证据与绑定分片；
- 平台能力必须引用 `platform-capabilities.yaml` 权威实现路径，缺失如实标 gap/BLOCKED。

## verify（场景级验证与自迭代）

- `node scripts/domain-orchestration.mjs verify --all --strict`
- `node scripts/tide-verification.mjs validate`
- `node --test lib/domain-orchestration.test.mjs`
- 叙事摘要与 Goal Loop 缺口回流下一轮工作包，不靠模型自报 DONE。

## land（批次 CI 与显式发布）

批次统一 `facet sprint integrate` → `facet sprint ci`（精确集成 SHA）→
`facet sprint release --approve --by <name> [--land]`；保留未闭合缺口清单。
