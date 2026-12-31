# 领域范式存量项目试点：fd-zhengxin（gov-politics / retrieval-catalog@0.3.0）

日期：2026-12-31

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
