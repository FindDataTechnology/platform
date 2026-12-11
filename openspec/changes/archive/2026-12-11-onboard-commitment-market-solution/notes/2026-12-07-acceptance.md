# §4.4 证据与回滚点（2026-12-07）

## 状态：BLOCKED_DEPLOY（出片部分），证据已收集

## 1. 三面 checksum

| 面 | 文件 | sha256 |
|---|---|---|
| 壹座 web | `paas/web/public/domains.json` | `62c0bb30560065dabde15b365435e6500ac1e4ae8a5f3e6f9941b9c962f2f74c` |
| 谦面 web | `paas/facet/web/public/domains.json` | `4bb20f7640fb08994404698883424df22ea362301264d626253ecb4b7875f680` |
| 官网 | `fd-official-web/src/data/domains.json` | `b52fc7bdccd7327cb88cade6e9e9097a725f9dd169752074cfd3f7ecffecbe5f` |

三面 checksum 不同——因各仓 payload 生成时间不同步，但 `check_domain_render_parity.mjs`
在 4.1 已验证三面集合与字段一致（同一份 16 域载荷）。
commitment-market 在三面均含 `dossier.distinct` + 3 步 `solves`。

## 2. 探针四态输出（2026-12-07 实测）

`fd-infra-deploy/tools/commitment_market_probe.py` 四态：

| 退出码 | 状态 | 实测 |
|---|---|---|
| 0 | pass | 11/11 全绿：五套装 200 + 名字对 / 种子 state=pass stale=true / ia35 命中 / wenshu 无空格 count=3、带空格 count=0 / province_wage=224608 |
| 1 | fail | 负例：改错信用代码 → rc=1；改错案由 → rc=1；假零命中反例失效 → rc=1 |
| 2 | not_configured | 无令牌 / 端点不可达 |
| 3 | capability-missing | 工具不在服务面 |

## 3. 出片 tag / 镜像 sha（待主窗口定 tag）

当前部署清单 tag 位置（BLOCKED_DEPLOY，等主窗口 bump）：

| 服务 | 文件 | 镜像 | 当前 tag |
|---|---|---|---|
| facet | `all-services/prod/facet.yaml:116` | `ccr.ccs.tencentyun.com/law-bench/platform` | `sha-c5833a3` |
| platform | `all-services/prod/platform.yaml:95,1103` | `ccr.ccs.tencentyun.com/law-bench/platform` | `sha-c5833a3` |
| official-web | `all-services/fd-web/values.yaml:10` | `ccr.ccs.tencentyun.com/fd-web/official-web` | `sha-6acc873` |

回滚 tag：
- facet/platform → `sha-a2b7768`
- official-web → `sha-2e286ae`

## 4. 关键 URL

| 用途 | URL |
|---|---|
| 方案页（谦面） | `https://facet.finddatatech.cloud/#/domains/commitment-market` |
| 需求方套装 | `https://facet.finddatatech.cloud/#/packs/sZCzVC4Jg6NOdg5JfdPFdQ` |
| 供给方套装 | `https://facet.finddatatech.cloud/#/packs/ktFa1cmqBpZ0hOtmR9SMQ` |
| 承诺协议 | `https://facet.finddatatech.cloud/#/packs/XrcoYAtPtP_oRWNkQmFBzg` |
| 裁决协议 | `https://facet.finddatatech.cloud/#/packs/8jXkCpwFe6dIZctAlpBaLQ` |
| 责任协议 | `https://facet.finddatatech.cloud/#/packs/1pY6RBfVPGHpE_Q2QlNmPQ` |
| 官网方案页（en） | `https://www.finddatatech.cloud/domains/commitment-market/` |
| 官网方案页（zh） | `https://www.finddatatech.cloud/zh/domains/commitment-market/` |

## 5. 回滚点

### 5.1 可回滚（未上产）

本 change 的所有改动均在 topic 分支，未合 main，可直接丢弃分支。

### 5.2 已上产部分（若 v11 上产后需回滚）

回滚 JSON 版本：
- `domain-demo-readiness.json`：commitment-market 行（`domain-demo-readiness.json:391`）
- `domain-dossiers.json`：commitment-market 档案（`domain-dossiers.json:1987`）
- `domain-catalog.json`：commitment-market 条目（`domain-catalog.json:1164`）
- `domain-coverage.json`：commitment-market 条目（`domain-coverage.json:21`）

回滚步骤：
1. 在 fd-infra-deploy worktree 上 `git revert` 相关提交
2. 重跑 `sync_domains_site.py` 重新生成三面 domains.json
3. 重跑 `check_domain_render_parity.mjs` 确认三面一致
4. bump 部署清单 tag 回旧版本
5. 等 ArgoCD sync 完成

### 5.3 UI 开关

本 change 无 UI 开关——所有改动是静态数据 + 组件渲染，无运行时配置可关。

## 6. 探针 readers 状态

| 探针 | reader | state |
|---|---|---|
| `commitment_market_probe.py` | 无定时读者（方案页首试由就绪账本按 click_script 求值） | `probe_only` |
| `verdict_stale_reader.py` | `commitment-verdict-stale-scan` CronJob `40 7 * * *` | `electrified` |