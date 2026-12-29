# 政务领域 · source-readiness-monitoring 来源就绪门与异常卡技能证据

- 蓝图故事：`us-ability-gov-source-readiness`（`product-blueprints/ability-layer.yaml`）
- 领域 / ability：`gov-politics` / `source-readiness-monitoring`（「政务源水位与异常监测」，pack `识律政心监测团队`，`packId=1HbpcL4LaB-csKpUQgN2Ew`）
- 执行工作包：`pkt-002`（Tide Fast Sprint · `ability-layer` 分组）

## 新增技能路径

| 技能 | 路径 | front matter |
|---|---|---|
| `zx-source-readiness-gate` | `docs/vertical-packs/skills/zx-source-readiness-gate/SKILL.md` | `name: zx-source-readiness-gate`，description 非空，无占位符 |
| `zx-timeseries-anomaly-card` | `docs/vertical-packs/skills/zx-timeseries-anomaly-card/SKILL.md` | `name: zx-timeseries-anomaly-card`，description 非空，无占位符 |

两个技能正文与 `web/public/domains.json` 中 `gov-politics.abilities[source-readiness-monitoring].skills` 的声明一一对应：

- `zx-source-readiness-gate`：分析前先核查来源元数据、可访问性与最近更新/水位（`fd-info/stream_health`、`fd-zhengxin-reference/source_status`），按就绪 / 延迟或部分 / 未就绪或异常三档处置，输出逐源可复核证据与 `blocked` 阻塞状态；未就绪整源跳过，不编造未观测数据。
- `zx-timeseries-anomaly-card`：先定时间窗与基线、阈值来源，再按停更 / 断流 / 异常放大判定逐条出卡；样本不足如实标注 `insufficient_sample`，输出可复核来源证据，不编造未观测数据。

## 导入器 dry-run（实际执行）

命令（在工作包 worktree 根目录执行）：

```bash
node scripts/ability-domain-import.mjs --skills-dir docs/vertical-packs/skills --report /tmp/ability-gov-politics-import-report.json
```

实际输出（退出码 0）：

```json
{
  "schema": "ability-import-summary/1",
  "mode": "dry-run",
  "totals": {
    "declared": 33,
    "ready": 1,
    "blocked": 32,
    "missingSkills": 135
  },
  "report": "/tmp/ability-gov-politics-import-report.json"
}
```

报告 `/tmp/ability-gov-politics-import-report.json` 中目标项（原样摘录关键字段）：

```json
{
  "id": "source-readiness-monitoring",
  "domain": "gov-politics",
  "packId": "1HbpcL4LaB-csKpUQgN2Ew",
  "version": "1.0.0",
  "status": "ready",
  "missingSkills": [],
  "skills": ["zx-source-readiness-gate", "zx-timeseries-anomaly-card"],
  "mcpServers": [],
  "digest": "60d9390416bc11b78760f759516a9f0974903bbb1fd81f44640acef960c42007"
}
```

同领域另一项 `policy-transmission-analysis` 保持 `blocked`（缺 `policy-detection`、`policy-mapping`、`policy-transmission`、`policy-watch`，不在本包范围）；其余领域的 blocked 项保持原样如实报告。

### manifest 校验

用同一命令加 `--out /tmp/ability-gov-politics-manifests.json` 导出 ready manifest，再以 `packages/facet-kernel/src/ability.js` 的 `validateAbilityManifest` 校验：

```text
source-readiness-monitoring@1.0.0 validateAbilityManifest => { ok: true, errors: [] }
skills 内容与两个 SKILL.md 文件逐字节一致（content matches file: true x2）
```

### 技能 front matter 检查

`name` 与目录名一致（`zx-source-readiness-gate` / `zx-timeseries-anomaly-card`），`description` 非空（分别 174 / 117 字符），正文不含占位符标记。

## 导入器回归单测

命令：

```bash
node --test scripts/test-ability-domain-import.mjs
```

实际结果：`tests 8 / pass 8 / fail 0`（退出码 0，约 2.1s）。

## 线上 apply 留待集成后执行

本包只做 dry-run 与仓内验证，**未执行** `--apply`、未发布任何 ability 版本、未改动 `web/public/domains.json` / `objects/skills-catalog.json` / 历史台账。集成落地后按 `docs/ability-layer.md` §6 与 `docs/tide/sprints/fast-sprint-ability-layer/README.md`「集成后流程」统一执行：

```bash
node scripts/ability-domain-import.mjs --skills-dir docs/vertical-packs/skills \
  --base-url <facet-url> --token "$TOKEN" --user <email> --groups creators --apply
```

并对 `gov-politics/source-readiness-monitoring` 抽验 `POST /api/abilities/resolve`。

## 改动范围

仅新增/修改：两个技能目录（各 `SKILL.md`）、本证据文档、Tide 必选 `docs/tide/sprints/run-ability-layer-rollout-20261230-015425-1/pkt-002-change-summary/instance.json`。