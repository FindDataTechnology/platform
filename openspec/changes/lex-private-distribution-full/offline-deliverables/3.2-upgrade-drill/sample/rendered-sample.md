# 重装式升级演练报告（N → N+1）

- 演练目录: `sample/drill-report`
- 状态: 已实演

## 1. 升级后对账（N+1 版）
| 类别 | N 基线 | N+1 | 判定 |
|---|---|---|---|
| 语料 | 13215 | 13215 | PASS |
| 生成物(合同) | 47 | 47 | PASS |
| 配置 | 29 | 29 | PASS |

## 2. 回退验证（N+1 → N）
| 类别 | N 基线 | 回退后 | 判定 |
|---|---|---|---|
| 语料 | 13215 | 13215 | PASS |
| 生成物(合同) | 47 | 47 | PASS |
| 配置 | 29 | 29 | PASS |

## 3. 结论
- 升级数据完整性: PASS
- 回退可用性: PASS

<!-- gate-verdict: {"audit": "3.2-upgrade-drill", "missing": [], "rollback_viability": "pass", "upgrade_integrity": "pass"} -->
