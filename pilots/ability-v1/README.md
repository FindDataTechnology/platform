# ability-v1 试点：能力优先表达 + 平台架构规格

> 本目录是用户 2026-12-28 同意的两项试点落地：
> 1. **商业分析**：把领域蓝图拆成 `ability manifest`（FACET capability 声明）+ `capability-profile/1`（岗位需求档案）+ 一个真实 `instance`（深圳南山早餐店），用 FACET CLI 真实装配验证；
> 2. **FACET 能力集装配**：把平台架构从 `product-blueprint/v1` 改写为 `architecture-spec/1`（不变量/契约/边界/ADR + 派生 LikeC4 图）。

## 为什么这样分层

| 层 | 文件 | 回答什么 | 真源 / 校验 |
|---|---|---|---|
| 产品意图（可选） | `product-blueprint/v1` | 为什么做、给谁、验收故事 | 保留但只做意图，不再承载能力与架构细节 |
| Ability Manifest | `packs/commercial-analysis/manifest.json` | 有哪些能力原子、输入输出、触发、依赖、权限、成本、验证器 | FACET `lib/pack-manifest.js` + `capability catalog` |
| Capability Profile | `capability-profiles/commercial-analysis.yaml` | 哪个岗位在什么目标下需要哪些必选/可选能力、预算、权限申请 | FACET `capability profile resolve` |
| Instance Bundle | `instances/nanshan-breakfast-store/` | 一个具体问题的目标、假设、能力集快照、产出、证据、缺口、裁决 | 本目录 `check-pilot.py` |
| Architecture Spec | `architecture-specs/facet-capability-assembly.architecture.yaml` | 平台机制的不变量、组件、契约、状态、归属边界、ADR | `check-pilot.py` + LikeC4 validate |

**核心原则**：给 Agent 看的真源是 YAML/JSON（机读、diff 友好、不依赖识图）；人看的图/报告是派生产物（LikeC4 图 + Markdown 说明），变更时改真源再重渲染。所有“已验证/未验证/缺口”都显式写清，不把演示当真实。

## 目录

```text
pilots/ability-v1/
├── README.md                                  ← 本文件
├── check-pilot.py                             ← 一键自检（56 项）
├── packs/commercial-analysis/
│   └── manifest.json                          ← 7 个 capability 原子 + 7 个试点适配 skill
├── capability-profiles/
│   └── commercial-analysis.yaml               ← 3 个岗位：store-advisor / equity-analyst / industry-macro-analyst
├── instances/nanshan-breakfast-store/
│   ├── instance.yaml                          ← instance-bundle/1
│   ├── assembly/                              ← FACET CLI 真实 resolve 输出（4 份）+ 纯快照
│   └── outputs/
│       ├── 00-capability-assembly.md          ← 真实装配结果与权限门
│       ├── 01-information-source.md           ← 信息源地图（未取数如实标缺口）
│       ├── 02-store-checkup.md                ← 演示演算（假设级，明确非真实）
│       ├── 03-business-plan-draft.md          ← 商业计划书草稿（模板待建）
│       └── 04-evidence-and-verdict.yaml       ← 已验证/未验证清单与决策门
└── architecture-specs/
    ├── facet-capability-assembly.architecture.yaml  ← architecture-spec/1
    └── architecture/
        ├── facet-capability-assembly.c4             ← 派生 LikeC4 图
        └── export/{system-context,containers-assembly,containers-runtime,resolve-flow}.png
```

## 一键校验

```bash
cd /Users/chengsishi/Doubao/chats/2026-12-27/new-chat-159/planning-packs
python3 pilots/ability-v1/check-pilot.py
# 预期：56 passed, 0 failed
```

脚本实际做的事：
- 校验 manifest/profile/instance/architecture spec 结构与禁止字段；
- 真实执行 FACET CLI：`capability catalog`、`profile resolve`（3 个岗位 + 权限有/无两种）；
- 用 FACET 内核 `verifyCapabilitySetSnapshot` 校验快照 digest；
- 比对 instance 中固化 digest 与实时解析结果；
- 校验 architecture spec 引用的 12 个源码路径存在，并运行 `likec4 validate`。

## 试点结论（先看这里）

**已验证（真实跑过）**
- 商业分析 7 个 ability 原子被 FACET 正确编目：1 pack / declared=7 / derived=0 / skipped=0。
- `store-advisor` 真实装配出 3 个能力：`info-source-dashboard` 800 + `store-business-checkup` 1200 + `business-plan-draft` 900 = 2900 tokens；digest `sha256:0a8684d9…` 已固化。
- 同一 profile 下 `equity-analyst` 未授权时 `company-valuation` 进 `excluded(permission, missing=[market.valuation.read])`；加 `--allow-permission` 后进 `selected(why=optional)`，digest 改变、`usedTokens=3900/8000`；RBAC 策略 allow/deny 均按预期裁决并留 `permissionDecisions`。
- 负例：必选能力超预算返回 `CAPABILITY_BUDGET_EXCEEDED`；profile 含静态 `skills` 字段返回 `INVALID_PROFILE`（含「静态隔离」）；篡改快照任意字段后 `verifyCapabilitySetSnapshot` 报 digest mismatch。
- `industry-macro-analyst` 3 个必选能力装配正确。
- architecture spec 结构完整，派生的 LikeC4 图通过 `likec4 validate`；L2 已拆为 `containers-assembly`（装配主链路）与 `containers-runtime`（执行与归因）两张图并导出 4 张 PNG。

**未验证 / 仍需补**
- 早餐店真实租金、客流、竞品、供应商 BOM、证照等：instance 的 A1–A9 全是演示假设（`unverified`）。
- 三计算器技能与餐饮信号包**没有实际安装运行**；02 的数字是按公开公式做的“演示演算”，不是计算器引擎产出。
- 商业计划书专用模板**待建**（03 已明确标注）。
- 本次未跑 FACET work store 的 `declare → settle → attribute → revisions` 真实闭环；architecture spec 中相关不变量标为 `source-reviewed`，不是 `pilot-reproduced`。
- RBAC 已跑 allow/deny 策略，但未跑完整“撤销 allow 策略后下一次立即失效”的时序用例（源码说明不缓存，标 source-reviewed）。

## 下一步（等用户检查后决定）

1. 如果这个表达满足要求：把 58 份 `paas-domain-ops-all-20261227/product-blueprints/` 按同一规则分拣：
   - 领域能力类 → `ability manifest` + `capability-profile/1`（先补核心领域的真实能力声明）；
   - 平台架构类（`facet-capability-assembly`、`tide` 等）→ `architecture-spec/1`；
   - 仍然只表达部门目标/验收的 → 保留 `product-blueprint/v1`，引用 ability。
2. 把 instance 迁入 FACET work store，真实跑 `work declare --profile ... --role store-advisor` → settle → attribute，验证快照入账与归因。
3. 补充商业计划书专用模板，并把三计算器/信号包真正挂进试点 pack 的 skill 目录（目前 manifest 中是指向真源技能的试点适配说明，未复制实现代码）。