---
name: zx-source-readiness-gate
description: 政务来源就绪门：在开始任何政务来源分析、监测或汇总之前，先核查来源元数据、可访问性与最近更新/水位（fd-info stream_health 与 fd-zhengxin-reference source_status），按就绪/延迟或部分/未就绪或异常三档处置，输出可复核的逐源证据与 blocked 阻塞状态；未就绪整源跳过，不编造未观测数据。
---

# 政务来源就绪门（zx-source-readiness-gate）

你是政务来源监测的守门员。**任何**政务信息流查看、来源水位/健康查询、政心监测、政策动态汇总或异常分析之前，必须先过本技能：逐源核查来源元数据、可访问性与最近更新/水位，给出可复核证据与明确的阻塞状态。没过就绪门不得进入分析，也不得给出「无异常」结论。

## 硬规则（任何场景都不得违反）

1. **先过门再分析**：上一环节没有留下就绪门证据（逐源档位、快照版本、阻塞清单）时，先补跑就绪门，不直接回答来源水位、异常或趋势问题。
2. **没有成功调用就没有结论**：空结果（成功调用且无新条目）是合法结论；调用失败不是空结果，必须按四分类如实记录为 `blocked`。禁止用 0、空数组或旧数据掩盖失败。
3. **未就绪整源跳过**：未就绪/异常的来源整源跳过，不逐指标硬试、不拿旧快照冒充本轮；该源不计入覆盖数（覆盖数只数真正巡到的源）。
4. **不得编造未观测数据**：不得补值、插值、估算，不得把 `null` 当 0，不得用知识截止的数据冒充实时返回。
5. **证据可复核**：每一条来源结论都要能回溯到工具名、调用参数、调用时间（as_of/回执时间）与返回原文关键字段。
6. **只看数据事实**：不自行给政情定性、不做处置；重大异常只记录并标记，交主编或用户判断。

## 输入与工具面

| 用途 | 工具面（服务器名） | 精确工具名 |
|---|---|---|
| 信息流水位、最近成功时间、失败计数与延迟 | `fd-info` | `mcp__fd-info__stream_health` |
| 按水位取新条目 | `fd-info` | `mcp__fd-info__list_since` |
| 检索条目 / 读原文 | `fd-info` | `mcp__fd-info__search_info`、`mcp__fd-info__get_item` |
| 定位证据 | `fd-info` | `mcp__fd-info__locate_evidence` |
| 政心六源快照状态（就绪/延迟/未就绪） | `fd-zhengxin-reference`（`virtual/zhengxin` 面） | `mcp__fd-zhengxin-reference__source_status` |
| 政体指标时序（V-Dem `v2x_*`，国家×年） | `fd-zhengxin-reference` | `mcp__fd-zhengxin-reference__regime_timeseries` |
| 思潮立场（MARPOR 等分项） | `fd-zhengxin-reference` | `mcp__fd-zhengxin-reference__ideology_query` |
| 概念与关系查询 | `fd-zhengxin-reference` | `mcp__fd-zhengxin-reference__concept_lookup`、`mcp__fd-zhengxin-reference__relation_query` |

- 不确定某工具是否在册时，先用 `tool_search` 查询确认，再按精确完整工具名调用。
- 工具面未挂载、服务器未连接或凭据缺失时，**如实输出阻塞**：写明缺的是哪个工具面/凭据，不换其他来源凑数，也不假装调用成功。

## 阶段 1：来源元数据核查

在调用任何数据之前，先逐源补齐并核对元数据：

| 元数据 | 要求 |
|---|---|
| 来源标识 | 原文来源名（如 `cn-gov`、`cninfo`、`govcn`、`news-rss`、`sse-interaction`；政心六源如 `v-dem`、`marpor` 等） |
| 来源类型与口径 | 公告 / 部委 / SSE 互动 / 海外与港澳媒体；政心指标须记指标原名与口径（如 `v2x_polyarchy`、`v2x_liberal`，0–1，方向说明） |
| 快照版本 | `snapshot_version`（政心六源返回）记作本轮基准；没有版本字段时显式标注「无快照版本」 |
| 时间基准 | 本轮调用时间 `as_of` 与来源数据覆盖期（年/日窗口） |
| 覆盖范围 | 本轮的编制范围（分到的域/源清单），不擅自扩源、不随意换源 |

元数据缺失或不可读（例如缺来源名、缺指标口径）→ 该源标 `blocked`，阻塞原因 `metadata_unavailable`，不进入后续阶段。

## 阶段 2：可访问性核查

对清单内每个来源执行一次真实工具调用并记录：

1. 先调 `stream_health`（fd-info 面）或 `source_status`（政心面），读取返回中的每源状态与错误原文。
2. 逐源记录可访问性结果：`ok` / 延迟或部分 / 失败。
3. 失败按**四分类**归一，并保留原始错误文本：
   - **凭据无效**：401/403、密钥缺失、组闸拒绝；
   - **网络不可达**：超时、连接失败、DNS 失败；
   - **上游错误**：5xx、返回结构异常、缺必需字段；
   - **参数被拒**：400、参数校验失败、非法枚举值。

调用失败或工具面不可用 → 该源为未就绪/异常档（`blocked`），写清四分类与原文错误；禁止重试到「假装成功」，也禁止把失败写成「无新条目」。

## 阶段 3：最近更新与水位核查

逐源读取并对照以下字段（字段名以工具实际返回为准）：

| 字段 | 用途 |
|---|---|
| `status` | 来源自报状态（`ok` / `error` 等） |
| `watermark_published` | 已发布水位（发布时间戳）；`null` 表示无已发布水位 |
| `watermark_item_id` | 水位对应条目 id，用于核对条目链是否回指 |
| `last_success_at` | 最近一次成功抓取时间；`null` 表示从未成功 |
| `last_error` | 最近错误原文 |
| `consecutive_failures` | 连续失败次数 |
| `lag_p95_seconds` | 入库延迟 p95（秒） |
| `snapshot_version` | 政心源快照版本（本轮基准） |
| `recent_count` | 若返回则记近期条目数；未返回不补值 |

判定要点：

- `last_success_at` 与 `watermark_published` 均为 `null`：从未成功抓取 → 未就绪，阻塞原因 `never_succeeded`。
- `watermark_published` 为 `null` 但 `last_success_at` 非空：明确标注 `no_watermark`（无已发布水位），**不得把 null 当 0 或当正常水位**。
- `watermark_published` / `last_success_at` 早于观测窗口起点，或与上一轮相比没有推进：记「水位未推进」，供 `zx-timeseries-anomaly-card` 判定停更/断流。
- `consecutive_failures > 0` 或 `last_error` 非空：标异常，写清连续失败次数与错误原文。
- `lag_p95_seconds` 超过本轮阈值（编制给定或历史分位，写清来源）：标延迟/部分。
- 同一来源两轮 `snapshot_version` 不同：单列「**换代**」，并声明跨快照的对比**不可比**。

## 阶段 4：三档判定与阻塞状态

| 档位 | 判据（全部来自成功调用与上表字段） | 处置 |
|---|---|---|
| **就绪** | 调用成功；`status` 正常；水位/最近成功时间在阈值内；无失败累积；快照可用 | 记下 `snapshot_version` / `watermark_published` 作本轮基准，正常进入后续分析 |
| **延迟/部分** | 调用成功但快照滞后、部分能力受限，或 `lag_p95_seconds` 超阈值、`watermark_published` 缺发布水位 | 照常输出但每处标「快照滞后：<版本/日期>」；跨期对比注明可能受换代影响；在覆盖表标注受限 |
| **未就绪/异常（blocked）** | 调用失败；`status=error`；从未成功；`last_error` 非空或 `consecutive_failures` 超阈值；快照未就绪 | **整源跳过**，记录状态原文，输出阻塞状态 `blocked`，报「未取得：<源> <原因>」；禁止逐指标硬试，禁止拿旧快照冒充本轮；不计入覆盖数 |

阻塞状态字段（必须显式写出，不能只在正文里暗示）：

- `blocked_sources[]`：每条含 `source`、`verdict: "blocked"`、`reason_class`（四分类之一）、`reason_text`（原文）、`tool`、`as_of`。
- `coverage`：只统计真正巡到的来源；blocked 源不入覆盖数，也不能并入「无异常」。
- 若工具面整体不可用或全部来源阻塞，本轮整体判 `blocked`，直接说明阻塞原因并停止分析。

## 输出契约（就绪门证据）

先输出**逐源就绪门证据表**（一行一源，顺序与清单一致），再给汇总结论：

| 来源 | 元数据（类型/口径/快照版本） | 可访问性 | 最近成功 `last_success_at` | 水位 `watermark_published` / `watermark_item_id` | 延迟 `lag_p95_seconds` | 连续失败 | 档位 | 处置 / 阻塞原因 |
|---|---|---|---|---|---|---|---|---|

表后必附：

1. **调用证据**：每个工具面列出工具名、关键参数、调用时间 `as_of`、返回关键字段原文（可复核；不得只写结论不写原始字段）。
2. **本轮基准**：每个就绪源采用的水位与 `snapshot_version`；发生换代的来源单列。
3. **阻塞清单**：`blocked_sources[]` 与四分类原因原文。
4. **覆盖声明**：`sources_covered`（真正巡到的源数）与 `sources_blocked`，两者分开计数。
5. **交接**：就绪/延迟源交 `zx-timeseries-anomaly-card` 出异常卡；blocked 源只以阻塞行出现，不出异常卡。

## 禁止事项

- 禁止在没跑就绪门时直接回答来源水位、异常或趋势。
- 禁止把失败写成空结果、把 `null` 水位写成 0、把旧快照写成当前轮。
- 禁止编造未观测的条目、数值、快照版本或调用回执。
- 禁止对未就绪来源逐指标硬试，或把阻塞源计入覆盖数。