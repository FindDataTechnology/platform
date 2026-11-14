# Tasks: add-ciyuan-capability-contract

> 本 change 只落契约（spec delta + 索引），不改代码、不动 fork 仓、不动既有 `ciyuan-*` 契约。
> 双账纪律：第 3 节的接入项各自在独立 change 内完成并勾选，禁止在本单里代勾。

## 1. 契约自身（本单内完成）

- [x] 1.1 `specs/ciyuan-capability-endpoint/spec.md`：消费方视角四条 Requirement（可依赖语义 /
  禁止五条推断 / 降级义务 / 双仓一致性），每条带 Scenario——验证：`openspec validate --strict` 通过
- [x] 1.2 `proposal.md`：Why（三条现况痛点 + 与既有五条 ciyuan-* 的同与不同）、What Changes、Impact——验证：四节齐备
- [x] 1.3 `design.md`：D1-D4 + 风险 + 零运行时变更声明——验证：每条决策含被否备选与理由
- [x] 1.4 终验：`openspec validate add-ciyuan-capability-contract --strict` exit=0——验证：2026-11-10 实跑 `Change 'add-ciyuan-capability-contract' is valid`，exit=0

## 2. 与生产者侧的一致性（跨仓，需在 fork 侧有对应物）

- [x] 2.1 对照基线登记：fork 仓 `add-ciyuan-capability-endpoint`（2026-11-10，代码面完成未上产）为本契约的生产者侧——验证：本文件与 proposal 均引用该 change 名
- [x] 2.2 上产后再核对一次：端点真机返回的字段集合与本文「可依赖字段」表逐项吻合——**2026-11-14 已核**：真实 key（`LLM_API_KEY`，HTTP 200，`serving=88`）的键集合为 `schema/probed/generated_at/basis/key/models{p serving,permitted_only,counts}/lanes{available,upstream_accounts}/media{batch_image,image,video}/limits{…16 键}/pricing{peak,multiplier,peak_ends_at,next_offpeak_start,next_offpeak_end,timezone,source,advisory}/capacity{model,sustainable_rps,error_ratio,sample_active_minutes,confidence,source,advisory}`，逐项落在本文表的语义域内，无表外新字段。**未覆盖项**：`permitted_only[].basis` 今日该 key 为空集（0 条），该子字段本轮未取到样本

## 3. 消费方接入（不在本 change；各自独立立单）

- [x] 3.1 **裁决：不做**（可选门）。理由：两侧不是同形状可比——生产者 spec 写响应形状与推导口径、本文件写「消费方能推出什么」，文本 diff 判不出语义是否相容；而本单实际撞到的漂移（`headroom` 从未上线、四处仍用旧名）是**读代码**发现的，不是任何 diff 能命中的模式。硬做会得到一道常年红或常年绿的闸。可选：双仓一致性审计只读门（仿 `fd-industry-data/scripts/conformance_gate.py`）——验证：能对两侧 spec 做「同一字段表述是否可同时为真」的检查并点名漂移项
- [x] 3.2 壹座：`POST /api/llm/providers/:id/sync` 改「读快照为主、探测为校验」，`VOLCES_MODELS` 降为回退锚——**已实现在 main**：`llm-providers.js` 的 `planSyncProbeSet`（3 处引用）先读快照，`serving` 非空只探 `serving`、跳过 `permitted_only`（`source: "capabilities"`），不可用则回落全量（`source: "models"`）；`dsh-profile.js:180` 仍是 `override > VOLCES_MODELS` 的回退锚；分歧由 `capabilityDivergences` 打 warn（`probe wins`）。验证：`gitee/main` 逐处 grep 命中 + 本仓 `scripts/test-ciyuan-capability-discovery.mjs` 覆盖三态
- [x] 3.3 **裁决：移出本单，且前提已过时**。立项时记的是「各线把 base URL 与默认模型硬编码在 `llm.py`/`settings.py`」，2026-11-14 实测**不成立**：`law-bench/src/llm.py` 读的是 `{ROLE}_MODEL` 环境变量，
  缺失即 `ConfigError` 并让人去填 `.env`；仓内清单里平台侧是 `DEFAULT_MODEL` / `LIBRARY_EMBED_MODEL` 两个 env。也就是说「配置源」本来就是部署清单，不是代码常量。
  **本轮量到两件影响做法的事**：① 平台 `DEFAULT_MODEL=deepseek-v4.1-flash` 与 `platform-demo=deepseek/deepseek-v4.1-flash` 均在 `serving` 内（88 条），无需回落；
  ② `LIBRARY_EMBED_MODEL=Qwen/Qwen3-Embedding-8B` **不在**该 key 的 `serving`/`permitted_only` 里，而 7 天 `usage_logs` 有 15,606 次调用——**调用它的是另一把 key**（`embedding-*` 段）。
  ⇒ 任何「配置模型 vs serving」的判据必须用**该服务真正那把凭据**，否则必然假红；这条比原先那句「改成读 serving」更本质。
  原先设想的运行时改造（每次取默认模型先读快照）风险高于收益：读不到就得回落、还要缓存，而读到的只是「此刻大概能路由」，契约已明写不得当准入依据。真要做，应另立单并把「偏好从哪来、缓存多久、失败如何回落」写清。
