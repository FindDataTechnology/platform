# 承诺市场 · 线上验收（sha-a4a9f80 出片后，2026-12-08 04:52 CST）

## 出片身份
- platform / facet 镜像：`ccr.ccs.tencentyun.com/law-bench/platform:sha-a4a9f80`（`kubectl --context cheap -n fd-prod get deploy platform facet`）
- ArgoCD：`all-services-prod` revision `c55f6fee`，platform + facet rollout 成功
- 三面载荷（同一份）：`domains.json` **249005 B**，sha256 `122087464a17346e263b24f698ddc05ce56cc2faa5d27de5d5cd9c65c5497e97`
  - `https://facet.finddatatech.cloud/domains.json` 200 · 16 域 · 顶层 uses **14** · uses_reason 2
  - `https://platform.finddatatech.cloud/domains.json` 同上（逐字节）
  - 官网由 `gitee/main 9103063` 构建（`www.finddatatech.cloud`，Last-Modified 04:31:38）

## 探针四态（线上实跑，rc=0）
命令：`kubectl port-forward` 18330/18331 + `python3 tools/commitment_market_probe.py --json`
输出：`evidence/sh4/domains/g6-cm-probe-after-a4a9f80.json`（**13/13 passed, 0 fail**）
- A 市场：五个套装名全命中（需求方 / 供给方 / 承诺协议 / 裁决协议 / 责任协议）
- B 账本：`get_commitment` status=ok；`get_verdict` state=pass **stale=True** staleReasons=1（不假绿）
- C 雇主：ia35 hits=1；wenshu 无空格 count=3 / 带空格反例 0；北京 2024 urban_unit=224608.0
- D 招聘源：7 条来源，boss/manual_paste=available、linkedin/user_export=available，官方 API 均 unsupported/gated

## facet 页面（`#/domains/commitment-market`）
- URL 200；`[data-testid="employer-reading"]` 可见：`最近读数 · 2026-12-08 / 劳动争议 3 命中 · 0 零命中 / urban_unit 224608 / urban_on_post 未测`
- 种子三态块：`陈旧原因 · criterion_bumped(weekly-report-seed20261206:1->2)` + `复跑 python3 fleet-packs/commitment/tools/verdict_stale_reader.py`
- 五个套装卡片可见（承诺市场·需求方 / 供给方 / 承诺协议 / 裁决协议 / 责任协议）；链接指向 `#/packs` 目录，**不是** per-pack 深链（`/agents/<packId>` 只在 platform 侧）
- 截图：`evidence/sh4/domains/g6-cm-facet-after-a4a9f80.png`

## 回滚
- 镜像回 `sha-ece46c4`；载荷回 `cfcbfb54`（三面同一份，`git checkout 31797b5 -- src/data/domains.json`）
- UI 无开关；数据面 `domain-dossiers.json` 只增 `employer` 键，旧读者忽略未知键
