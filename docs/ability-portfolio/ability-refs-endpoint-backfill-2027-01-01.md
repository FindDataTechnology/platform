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

## 三、deprecated 派生修复上生产（闭环，2027-01-01 17:12–17:25 CST）

- 分支 `feat/ability-layering-20270101` 合入 gitee/main（`c453ab0fc4`，其上再叠维护提交 `7dfee4002d`）。
- 快照：`FindDataTechnology/platform` main `b4e563b1d6`（`snapshot: paas gitee/main 7dfee4002d`）；
  途中公开快照门因 live-stage 证据/tailnet IP 与本文提及私有部署仓名被拒，同批提交 `7dfee4002d` 解阻断（2 个证据 JSON 进 EXCLUDE_PATHS、hall.mjs 与断言测试同步 scrub 回环地址、本文改为「部署仓」）。
- `facet-image` run `53115396484` success（5m24s）→ `已铸 facet-b4e563b`；cheap9 tcr-relay 回执
  `OK finddata/zhiyantai-facet:facet-b4e563b (249s)`；ccr skopeo 实测 digest
  `sha256:ccba0899d9eb967bf2440fead034068f6884a11115e7e42614e908c62967dddc`。
- 部署仓 gitee/main `fe10428a` 滚 `all-services/prod/facet.yaml` 到 `facet-b4e563b`
  （回滚 tag `facet-85c1734`）；ArgoCD `all-services-prod` sync 后 `deploy/facet` 1/1，`/api/health` 200。
  注意：facet 部署是 Recreate 策略，节点上拉新镜像用了 10m37s，期间公网 502（既有风险，非本次引入）。
- 云端实证：`GET /api/abilities/erp-ledger` → `deprecated: true`、`lifecycle: deprecated`、
  `replacedBy: erp-ledger-core`；`/api/abilities` 60 条，`legal-research` 1.2.1 的 2/2 mcp 行带 endpoint。
