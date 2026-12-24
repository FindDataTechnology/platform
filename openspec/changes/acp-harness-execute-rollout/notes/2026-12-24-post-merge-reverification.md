# Implementer round — post-merge re-verification（2026-12-24，本树 `64f98894c1`）

本轮不需要新代码：change 的代码任务（1.x–4.x）均已在前面轮次落盘并勾选（`tasks.md` 13 个 `[x]`）；上一轮在额度墙处中断，基线随后由 `460e27dc72` 合并 `origin/main` 到 `64f98894c1`（`git diff --name-status 460e27dc72..64f98894c1` 只带进 verify 原件与别 change 的文件，未触碰本 change 代码）。本轮在合并后的树上重跑受影响单文件判官确认零回归。

## 复跑（全部真跑，exit 0）

| 命令 | 真实输出 |
|---|---|
| `node --test lib/harness-catalog.test.js` | `tests 15 / pass 15 / fail 0` |
| `node --test scripts/test-harness-hosted-here.mjs` | `tests 19 / pass 19 / fail 0` |
| `node --test scripts/test-harness-materialize.mjs` | `tests 19 / pass 19 / fail 0` |
| `node --test scripts/test-deploy-harness-gate.mjs` | `tests 12 / pass 12 / fail 0` |
| `node --test scripts/test-harness-adapter.mjs` | `tests 33 / pass 33 / fail 0` |
| `node --test scripts/test-harness-verification-pin.mjs` | `tests 4 / pass 3 / skip 1`（skip=无真机 rig 报告，needs-environment） |
| `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |
| `node --test test/acp-usage-model.test.mjs` | `tests 6 / pass 6 / fail 0` |
| `openspec validate acp-harness-execute-rollout --strict` | `Change 'acp-harness-execute-rollout' is valid`，rc=0 |
| `./node_modules/.bin/biome check <8 个改动文件>` | `Checked 8 files in 42ms. No fixes applied.`，rc=0 |
| `node --check`（7 个改动源码文件） | 全部 ok，无输出 |

## 未动 / 仍阻塞（不代勾）

- `tasks.md` 勾选状态不变：13 `[x]` / 4 `[~]`（5.1、5.2、F3、F4）/ 4 `[ ]`（5.3、F1、F2、F5）。
- **5.3 BLOCKED(needs-environment)**：CI 绿需 GitHub CI 对交付 tip 真跑（本机 8GB 禁跑全量）；`openspec archive` 待主理人合并后执行。`notes/verify.md` 仍 `verdict: block`（ci no-run），本轮不动它。
- **5.1 / 5.2 / F1 / F2 / F3**：部署仓 env / 凭据 / provider 映射 / 最小 pack 真 turn——环境门，非本机可验。
- **数据欠账（白名单外）**：`lib/harness-catalog.json` 不在本簇白名单——6 家 `execute.acpArgs`、codex `verified.blocker`、kimi/doubao/cursor `install.instructionsFile` 仍留在 `notes/catalog-acp-args.patch`，报回调度岗。
- 未 commit（tide 代提交）；工作树唯一脏文件 `.facet-acp-sessions.json` 为运行期产物。