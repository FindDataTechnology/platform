# 任务：ops-external-probe-operator-cards

- [ ] 1.1 纯判据 + 状态机 + 目标清单：`lib/ops-probe.js`、`lib/ops-probe-targets.json`、`scripts/test-tide-ops-probe.mjs`
  - `classifyProbeRound({nodes,endpoints,prev})` → `{incident,key,reasons,severity}`：节点连续 2 轮不可达，或 ≥3 端点连续 2 轮 5xx/000
  - `nextProbeState(prev, round)`：open / 持续 / recovered + 去重键
  - 测试含 12-19 事故 fixture（6443 超时 + 9 域 502 + 5 域 503 → incident=true，reasons 点名）
- [ ] 1.2 探针 CLI：`scripts/tide-ops-probe.mjs`
  - 每轮 TCP + HTTPS（4xx 不算故障）；incident 时落 `openspec/changes/ops-incident-<ts>-<slug>/` 骨架（proposal/tasks.yaml/tasks.md/notes/probe-<ts>.md）
  - tasks.yaml 内为 `kind: operate`、`role: tide-operator` 的卡；同 key 去重；恢复写 `notes/recovered-<ts>.md`
  - 支持 `--dry-run --fixture <json>`、`--state <path>`、`--changes-dir <dir>`；默认状态 `~/.facet/ops-probe-state.json`
- [x] 1.3 集群外调度：`scripts/install-tide-ops-probe-launchd.sh`（用户级 LaunchAgent，每 120s 一轮，日志 `~/.finddata/logs/tide-ops-probe.log`）+ 对应测试断言
  - 验证：`bash -c 'bash -n scripts/install-tide-ops-probe-launchd.sh && grep -q "tide-ops-probe" ... && grep -q "StartInterval" ... && node --test scripts/test-tide-ops-probe.mjs'` → 102 pass / 0 fail，rc=0
  - plist 落盘前过 `plutil -lint`：解析不了就 exit 3、不写 LaunchAgents（红对照：换成 pre-fix 脚本时 2 条新用例 fail）
- [ ] 2.1 验证：`openspec validate ops-external-probe-operator-cards --strict` + `node --test scripts/test-tide-ops-probe.mjs`；真机 `--dry-run` 一轮并把输出附 notes/