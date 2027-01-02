# 01 · 项目一页纸

> 槽位：① 项目一页纸 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 领域 `wanxing`（万星（Wanxing · AI 原生云端基础设施） · 万星 Constellation）｜ 项目 `wanxing-cloud-runtime` ｜ canonical domain `wanxing`
> 产品蓝图 `sources/product-blueprints/wanxing.yaml`（v27, 2026-12-27）｜ 目录快照 `sources/domains.json#wanxing`（2026-12-26T21:35:20+00:00）

## 一句话定位
**万星 · AI 原生云端基础设施**：AI 原生的云端基础设施：负责 AI 的线上运行，并把其他 AI 原生基础设施的线上运行 纳管到同一个平面。

- 目录定位：AI 原生云端基础设施：负责 AI 的线上运行
- 差异化：唯一把 AI 的线上运行做成一个平面：任何 AI 能力一次声明即上线，租约、配额、计量与观测统一口径，并纳管其他 AI 原生基础设施（契约接入、不夺产权）。

## 为什么做（Problem）
AI 上线运行要自己处理驻留、门面、鉴权、调度、配额、预算、计费与可观测；跑起来之后， 没有一个平面能看清哪些 AI 能力在线、谁在调、花了多少、坏没坏，更管不住承载它们的 多套 AI 原生基础设施（runner 机群、模型网关、registry、记忆、共享工作区、沙箱）。

- 目录口径：AI 上线运行要自己处理部署、驻留、门面、鉴权、调度、配额与计费；没有一个平面能看清哪些 AI 能力在线、谁在调、花了多少、坏没坏，更管不住承载它们的多套 AI 原生基础设施。

## 给谁做（Roles）
| 角色 | 想要什么 |
|---|---|
| 服务提供者 / 部署者 | 把自己的 AI 能力（agent、模型端点、工具服务、沙箱或作业）上线运行，驻留、门面、配额与计费不用自己搭 |
| 调用方（人 / agent） | 在目录里查到服务、看清定价与调用方式，直接调 |
| 平台运营 / 运维 | 所有线上运行的状态、用量、成本、SLA 在一个平面可观察、可管 |
| 被管基础设施的主人 | 把自有的 AI 原生基础设施（runner 机群、模型网关、记忆、共享工作区、沙箱）接入万星平面，被统一观测、计量与调度，但产权与实现不变 |

- 适合：把 AI 能力上线运行的团队；需要该领域结果而非通用聊天的人
- 不适合：只需要通用聊天的人；要求平台替代专业判断的人

## 做成什么样（Outcomes）

### 产品蓝图判据

- **O1** 上线即运行：任何 AI 能力（agent 服务与集群、模型与推理端点、MCP/工具服务、沙箱、 数据与抓取作业）一次声明即上线——驻留、可达、健康自愈、一个稳定入口。
- **O2** 一个平面管所有线上运行：租约、配额与并发、预算、凭据与权限、准入、计量计费、审计、 可观测与 SLA 用一套口径；「谁能被调、谁在调、收了多少、坏没坏」对每种 workload 是同一份答案。
- **O3** 纳管其他 AI 原生基础设施：runner 机群、词元/模型网关、registry、记忆、共享工作区、 沙箱等成为被管对象——清单、健康、容量、成本、SLA、生命周期，契约接入、可重指向。
- **O4** 可交付：公有云、私有化、多机同形；外部团队把 AI 服务放进万星就能上线。

### 目录口径

- 上线即运行：任何 AI 能力一次声明即上线——驻留、可达、健康自愈、一个稳定入口
- 一个平面管所有线上运行：租约、配额、预算、凭据、准入、计量计费与可观测统一口径
- 纳管其他 AI 原生基础设施：清单、健康、容量、成本、SLA、生命周期，契约接入
- 可交付：公有云、私有化、多机同形

## 边界（Out of scope）

- 控制台需登录；可用性取决于上游账号与配额
- 能力边界以实际返回与凭据为准
- 不保证所有服务常开：可用性取决于上游账号与配额
- 不做通用 IaaS：只做 AI 原生工作负载；虚拟机、对象存储、K8s 发行版不在内
- 不做模型训练、微调与权重托管：模型能力来自上游 provider
- 不做建管、编排与组队（归壹座 base 线）

## 关键假设与数字

| 项 | 值 |
|---|---|
| canonical 领域 / 条线 | `wanxing` · 万星 Constellation（`constellation`） |
| 可见性 / 状态 / 访问 | public / surface-only / login |
| 入口 | 万星（web · https://wanxing.finddatatech.cloud/） |
| 蓝图版本 / 更新 | v27 / 2026-12-27（product-blueprint/v1） |
| 蓝图 outcomes / roles / 用户故事 | 4 / 4 / 62 |
| 目录能力面 / included | faces 2（gateway_mcp、web） · packs 1 / MCP 1 |
| 目录 solves 证据 | 3 条（stale 0 条） |
| status.last_verified | 2026-12-26 |
| demo 输入 | 有 prompt |

**关键假设**：本素材包冻结 `sources/domains.json`（快照）与产品蓝图快照，用于人机同读的规划与验收依据；线上实时状态、凭据与入口可用性以源服务实测为准，不把本包当作线上回执。

## 人机同读约定

- **Agent 读**：`index.yaml` → 01/02/03/04/05/06/07/08 的 canonical 文本；路由只看 `index.yaml` 的 `summary/readIf`。
- **人读**：`00-pack-review.html`（单页评审页，含可缩放交付图/能力图）；图/HTML 均由源重建，不可当唯一真源。
- **变更**：改源 → 槽位 rev+1 并登记 `revHistory` → `render-views.mjs` → `check-pack.mjs` → `build-review.mjs`。

## 真源与复跑

```bash
python3 tools/extract_domain_sources.py --check
python3 packs/wanxing-cloud-runtime/06-golden-samples/verify-golden.py
node render-views.mjs packs/wanxing-cloud-runtime
node build-review.mjs packs/wanxing-cloud-runtime
node check-pack.mjs packs/wanxing-cloud-runtime
```

来源：`sources/domains.json#wanxing` · `sources/product-blueprints/wanxing.yaml`（v27）· sha256 见 `06-golden-samples/source-index.json`。
