---
stories: [us-cp-manifest-goes-live, us-cp-streams-not-buffers]
---

# Proposal: crawl-platform-story-evidence — 抓取平台 2 条 ready 故事证据闭环

## Why

crawl-platform 蓝图 2 条 ready 故事零挂接。验收对象**完整可用**（跨仓 fd-industry-data）：
- us-cp-manifest-goes-live A1/A2：`scripts/reconcile_render.py`（ArgoCD 渲染器）与
  `scripts/validate_manifests.py` 的拒绝类测试（tests/test_validate_manifests.py
  16 例绿，含 enabled=false+schedule 拒绝、非法 data_period 拒绝等**负例**——正是
  「渲染被拒绝并指出非法字段」的机器证据）。
- us-cp-streams-not-buffers A1/A2：抓取流式落库与上限封顶——manifest 的
  limit_kind/limit 字段与 validate 的类型拒绝（string/zero limit rejected）。

## What Changes

- links.changes: 两条故事 → 本 change；
- acceptance.yaml 4 场景：判据对**跨仓** fd-industry-data 的真实文件与测试断言
  （manifest schema 校验器的拒绝面、render 脚本存在性与 --json 契约）；
  跨仓路径不可达时诚实 unknown（退出 2）。
- 脚本 scripts/test-crawl-platform-stories.mjs。

## 不做

- 不跑真集群渲染（判据锚校验器与渲染器的契约面，集群面由 fd-infra-deploy 的
  chain-probes 管）。
