# 真台账岗位质量读数（b7，2026-12-15 04:55，24h 窗口）

> 给实施岗的基线数据。你的 roleQualityOf 实现跑出来的数应当与下表量级一致
> （计算口径：task.claimed 的 role × task.settled 的 reason × evidenceRef.rounds[-1].reason）。

| role | rounds | ok | incomplete | turn_timeout | opening_only |
|---|---|---|---|---|---|
| tide-implementer | 83 | 54% | 42% | 27% | 17% |
| tide-reviewer | 66 | 91% | 6% | 6% | 0% |
| tide-verifier | 53 | 100% | 0% | 0% | 0% |
| tide-steward | 48 | 100% | 0% | 0% | 0% |
| tide-proposer | 5 | 40% | 60% | 0% | 60% |
| worker (legacy) | 14 | 79% | 7% | 7% | 0% |

## 建议阈值（告警示例）

- implementer：incomplete > 30% 或 turn_timeout > 20%
- proposer：opening_only > 40%（样本 <10 时标 insufficient）
- 其余岗位：无默认阈值（100% 基线，跌破 95% 反而值得查）

## 已知背景（别误判为岗位缺陷）

- implementer 的超时主因是 doubao 20min 死线与中等体量卡（escalation 换人机制已上线）；
- opening_only 17% 同样集中在 doubao（escalation 的 ESCALATABLE_REASONS 已含两族）；
- 因此本读数应在 escalation 生效一段时间后复测，预期 incomplete 显著下降。
