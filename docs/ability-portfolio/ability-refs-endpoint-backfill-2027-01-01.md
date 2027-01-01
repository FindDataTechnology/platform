# 能力引用写回 + ability 端点回填（2027-01-01）

对应故事：`us-ability-host-mount`（`product-blueprints/ability-layer.yaml` v13，新增 `acc-ability-host-mount-4/5`）
承接：`docs/ability-portfolio/ability-host-mount-2027-01-01.md`（三件能力已发布到云端注册表，但方案包还没引用它们；
旧 ability 的 mcpServers 声明了工具面却没写 `endpoint`，宿主代挂只能走市场目录兜底）。

## 一、方案包写回 abilityRefs（fleet-packs）

### 工具改动

`scripts/derive-ability-refs.py`：

| 新增 | 语义 |
|---|---|
| `--coverage server` | 按 MCP server 逐个匹配能力：能力 `allowTools` 覆盖该 server 在方案包内声明的全部工具（超集）即计为全覆；同一 server 命中多个能力时只在唯一命中时计入 |
| `--only-abilities a,b` | 只扫指定能力 id（默认全扫） |
| `iter_packs` | 支持 `*/*/manifest.json` 二级目录布局 |
| 默认 `--coverage pack` | 行为不变，输出向后兼容（ERP fixture 仍是「可挂 14｜缺口 4」） |

`--coverage server` 的输出行：`pack N｜全覆 X｜部分 Y｜缺口 Z｜写回 W`。

### 实跑结果（fleet-packs main = `7842b67` 起算）

```
python3 scripts/derive-ability-refs.py --coverage server \
  --only-abilities quant-compute-core,paper-trading-core,artifact-building --apply
→ pack 73｜全覆 9｜部分 19｜缺口 45｜写回 21
```

- 写回 21 个包：19 个 `artifact-building: ^1`（wire-build-mcp 消费包）+ 2 个 `quant-compute-core: ^1`
  （`invest-team-grader`、`invest-team-grader-roles`）。fleet-packs 里没有 `fd-paper-trading` 的消费包。
- 只写「全覆」的包；部分/缺口不写引用（缺口不得用引用掩盖）。
- 21 份 manifest 跑 `validatePackManifest` → errors=0（仅既有 portability 告警）。
- 已推 fleet-packs main：`d2ce203696f5a745531e40b3b7471e2a13e352a9`（21 个文件，其中 20 个工作树 +3 行；
  `blueprints/meta-optimizer/manifest.json` 为保持原 1 空格缩进改为单行文本插入，不整文件重排）。

## 二、旧 ability 端点回填

### 问题

云端 60 个 ability 里，19 个 active ability 的 `mcpServers` 声明了 `allowTools` 却无 `endpoint`
（10 个 server：edu-catalog / edu-classroom / edu-learning / fd-cn-report / fd-daas-mcp /
fd-find-data-business-mcp / fd-legal-search-mcp / fd-open-data-mcp / fd-zhengxin / zhiyantai），
宿主代挂只能落到市场目录兜底分支。

### 做法

- 端点两源取数后逐一比对一致：
  - `GET /api/packs/<id>` 里各 `mcpServers[]` 行的 `resolvedEndpoint`；
  - `market-catalog.json` 的 `configTemplate.url`。
  - 两源完全一致，均为 `https://mcp.finddatatech.cloud/<server>/mcp`。
- 每个 ability 出 patch 新版：只改 `version` + 在缺 `endpoint` 的行补 `endpoint`。
  18 个 `1.0.0 → 1.0.1`，`legal-research` `1.2.0 → 1.2.1`。
- 19 份 `facet ability validate --file` → 全部 `valid: true`；
  19 次 `facet ability publish --channel stable --published-by doubao` → 全部 `ok: true`（同版本不同内容被拒写，所以必须升版）。
- 新版 manifest 入库 `docs/ability-portfolio/ability-manifests/<id>.ability.json`（共 19 份）。

### 云端复核

`GET https://facet.finddatatech.cloud/api/abilities?pageSize=200` 逐条核对：60 个 ability 无缺 `endpoint`，
版本号与发布台账一致。

## 三、仍未收口（如实记录）

云端 facet 的 `/api/abilities/erp-ledger` 仍返回 `deprecated: false` + `lifecycle: deprecated` +
`replacedBy: erp-ledger-core`——`lib/ability-store.js` 的 deprecated 派生修复只在分支
`feat/ability-layering-20270101`（commit `94b72db156`），不在 `origin/main`；上生产需要
main 合并 + 快照出片 `facet-<sha>` + `fd-infra-deploy` 滚 `all-services/prod/facet.yaml` + ArgoCD 同步 + in-pod 实证。
