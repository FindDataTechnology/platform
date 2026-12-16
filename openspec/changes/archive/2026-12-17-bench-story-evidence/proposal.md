---
stories: [us-bench-mcp-batch, us-bench-same-address]
---

# Proposal: bench-story-evidence — 评测域 2 条 ready 故事的首个证据闭环

## Why（同 data-ontology-story-evidence 的方法，第二个重点域）

bench 蓝图 10 条故事全部零挂接；2 条 ready（agent 批量读评测批次 / 评测结果与
应用入口同址）的验收对象都指向 domains.json 的 bench 条目与 law-bench MCP 的
pipeline 面，**验收对象已存在**（status=available、entry=web@lawbench、demo 出处
law-bench MCP · pipeline_list、evidence.public_ok=false 是「公开面不可取数」的
诚实记录——恰好是 acc-bench-addr-2 的证据）。

## What Changes

- links.changes: us-bench-mcp-batch / us-bench-same-address → 本 change；
- acceptance.yaml 4 场景（acc-bench-mcp-1/2、acc-bench-addr-1/2），判据对
  domains.json 条目与 market-catalog law-bench 在册做机器可读断言；
- 判据脚本 scripts/test-bench-stories.mjs（真实文件断言 + 负例自证）。

## 不做

- 其余 8 条 draft 需要各自评测能力展开后再挂。
