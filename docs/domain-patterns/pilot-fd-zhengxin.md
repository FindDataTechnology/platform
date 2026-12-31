# 领域范式存量项目试点：fd-zhengxin（gov-politics / retrieval-catalog@0.4.0）

日期：2026-12-31（2026-12-31 晚升级到 0.4.0 并合入 main）

## 试点分支

- 仓库：`/Users/chengsishi/finddata/fd-zhengxin`
- 隔离 worktree：`/Users/chengsishi/finddata/fd-zhengxin-domain-pattern-wt`
- 分支：`feat/domain-pattern-adoption`
- 提交：`7008752`（`feat(domain-pattern): 接入 gov-politics retrieval-catalog 范式并登记四模块实现证据`）

## 落地内容

1. `domain-pattern.yaml` 固定 `gov-politics → retrieval-catalog@0.3.0`；
2. 构造器生成受管契约 `domains/gov-politics/pattern-modules/retrieval-catalog/contract.mjs`
   与四个模块骨架（`generated` 的 `manifest.mjs`、`scaffold` 的 `README.md`）；
3. 为四个模块补上**真实** `implementation.json`，证据指向 fd-zhengxin 仓内真实实现与测试：
   - `data-surfaces`：`reference_client.py`、`infostream_client.py`、`test_reference_contract.py`、`test_pulse.py`
   - `freshness-evidence`：`pulse.py`、`pulse_cli.py`、`test_pulse.py`
   - `search-ui`：`web/src/pages/Workbench.tsx`、`JudgmentCard.tsx`、`entries.test.tsx`、`client.ts`、`client.test.ts`
   - `write-entry`：`cards_api.py`、`decisions_api.py`、`Mine.tsx`、`test_cards_lifecycle.py`、`test_decisions.py`

## 验证结果（2026-12-31）

- `pytest -q server/tests/test_reference_contract.py`：11 passed
- `pytest -q server/tests/test_pulse.py`：20 passed
- `pytest -q server/tests/test_cards_lifecycle.py server/tests/test_decisions.py`：26 passed
- `npm --prefix web test -- --run src/pages/entries.test.tsx src/api/client.test.ts`：25 passed

`domain-pattern-rollout audit --repo <central> --domain gov-politics --project <worktree>` 结果：

- `adoption: adopted`，`contract: current`；
- 模块 4/4 文件齐备、4/4 `implemented`，`modulesMissing=0`、`modulesPending=0`；
- 剩余缺口（尚未宣称完成）：
  - 平台能力绑定缺失 8 项（connector-ability、credential-resolve、rbac-decision、ability-runtime、ability-contract、ability-manifest、artifact-ledger、ability-i18n）；
  - 4 个验证门待项目级验收证据（真实查询样例/来源许可/空结果与故障区分/数据新鲜度）。

## 下一步

- 将 4 个验证门的项目级验收命令/回执写入试点分支；
- 平台能力绑定需接入 FACET 公共能力（或在项目侧登记 `platform:*` 绑定契约）后再转绿；
- 其余 15 个项目按同一流程逐批接入。

## 0.4.0 升级（2026-12-31 晚）

- `domain-pattern.yaml`：`retrieval-catalog@0.3.0` → `@0.4.0`；构造器补齐编排 6 模块
  （`goal-contract` / `packet-partition` / `acp-parallel-dispatch` /
  `verification-bindings` / `narrative-memory` / `self-iteration`）。
- 六模块都写了真实 `implementation.json`：证据指向本项目仓内实现
  （`server/fd_zhengxin_api/mcp_server.py`、`pulse.py`、`llm_ledger.py` 及其 pytest）。
- 平台能力绑定按中央仓同一口径登记 8 项（connector-ability / credential-resolve /
  rbac-decision / ability-runtime / ability-contract / ability-manifest /
  artifact-ledger / ability-i18n），审计侧 `缺平台绑定 0`。
- 新增 `verification/bindings/gov-politics.yaml` 项目级场景证据分片。
- **实测**：本机临时 venv 跑 `test_reference_contract / test_pulse /
  test_cards_lifecycle / test_decisions / test_mcp_bearer` → **63 passed**。
- `audit`：`adopted`；模块 10/10；契约 `current`；缺平台绑定 0；待验证门 8
  ——这 8 条是项目级人工/Tide 证据（真实查询样例、来源许可、空结果与故障区分、
  数据新鲜度、编排快照、编排故事、场景绑定、solution 实例），**未宣称通过**。
- 已合入 `fd-zhengxin` `main` 并推送（`b4865e4`）。

## 下一步

- 其余 15 个项目按同一流程逐批接入（`script/domain-pattern-rollout.mjs rollout`，默认 dry-run，`--write` 才落盘）。
- 8 条 verification-pending 需要项目侧真跑证据（本机没有生产数据面时保持 pending）。
