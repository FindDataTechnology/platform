> **前提已就位（2026-11-21）**：原计划受阻于「`facet./` 没有门厅首页，301 过去会从
> 素材广场掉进 SPA 介绍页」。已解决：逐文件扫过 `site-plaza/`，禁品只在
> `generated/snapshot.json` 与 `deploy/` 两个位置，页面资产（index/style/script/locales）
> 全部干净。快照排除收窄到那两个文件，facet 启动时把页面资产幂等铺到 `FACET_SITE_ROOT`。
> 本地实测 `/` 的 title 已是「壹座·智能体素材广场」。**产品上不做妥协：不是"先跳介绍页
> 以后再说"，而是把门厅真正搬到 facet 上再切。**
>
> **门厅已上产（2026-11-21，镜像 sha-6cd4416）**：`facet.finddatatech.cloud/` 的
> title 已是「壹座·智能体素材广场」，`style.css`/`script.js`/五语 `locales` 全 200，
> 四个机器面与 `/api/facades-catalog`（62 条 facade，35 条 undeployed）同时正常。
> **C2 的 2.x 不再被阻塞。**
>
> **仍待窗口**：边缘改动（改 Caddy 块、逐域 curl 验）需人在旁边，无人值守时段不做。

# Tasks

## 1. 边缘现状实读（以实读为准，不信文档）

- [x] 1.1 已实读（2026-11-21，`root@103.236.89.212:/etc/caddy/Caddyfile` 33.7KB）。现状表：

| 域 | Caddy 块 | upline | 经雷池 | 备注 |
|---|---|---|---|---|
| `agent.` | `:8080` 静态块 | `root /srv/agent-plaza-site` + `handle /api/packs*` 反代到 `127.0.0.1:8080`（Host 改写成 facet.） | 是（WAF 发 `sl-session`） | **已有 `/api/packs*` 直通 facet**，说明「agent. 已是半个正门」 |
| `skills.` | 同 `agent.` 的完整复制，同一 root | 同 | 是 | 两个块逐行相同，仅域名不同 |
| `mcp.` | `:8080` | 协议端点→`100.64.0.13:18080`（cheap-6 registry）；匿名根 `@anonymousRoot` → `redir https://agent./?species=mcp` | 是 | 另有 `@mintPreflight` 边缘应答 CORS 预检 |
| `facet.` | 不在这一份 Caddyfile | `Via: 1.1 Caddy`（另一处） | 待查 | **端点探针不在 facet. 上，需单独定位** |

**与 `edge-probe.yaml` 的差异（具名）**：探针对 `agent.`/`skills.` 标 `expect_edge: false`（「实测无 Via」），但本次实测两者都经雷池（WAF 发 `sl-session` cookie）。**探针的 `expect_edge` 与实况不符**——这正是 C2 切换前必须核的那处，否则切换后探针会用错的期望判红/判绿。
- [x] 1.2 证书基线已存档（2026-11-21）。**四域三张证，且 facet. 与 agent./skills. 不同证**：

| 域 | sha256 指纹（前16） | notBefore | SAN 数 |
|---|---|---|---|
| `agent.` + `skills.` | `24:DA:ED:FA:1C:84:02:25` | 2026-11-20 | **22**（含 agent./skills.，**不含 facet.**）|
| `mcp.` | `89:7A:9D:E0:08:5D:CE:B8` | 2026-11-11 | 独立 |
| `facet.` | `AA:44:6D:7E:0F:FE:2B:DC` | 2026-10-03 | **3**（craw./facet./platform.）|

**这改变了 C2 的设计前提**：`agent.` 那块 22-SAN 证里**没有 facet.**，而 `facet.` 那张只有 3 个域。C2 若要让「agent. 的重定向指向 facet.」，证书本身没问题（跳转目标不需在同证内）；但若要**把 agent./skills. 的 upline 改到 facet 进程**，就等于让这两个域不再由 22-SAN 证终止——那张证覆盖的其余 19 个域怎么办，必须在切换方案里先答清楚。
- [x] 1.3 回滚物证已核：`/srv/agent-plaza-site` 目录存在（`agent.`/`skills.` 两个 Caddy 块的 root 都指向它），`generated/counts.json` 可读。切换后若需回滚，把 upline 改回 `file_server` 并 reload 即可，站点文件不必重建。

## 2. 逐域切上行

- [x] 2.1 `skills.` → 301 `https://facet.finddatatech.cloud/?species=skill`。实测：匿名根 301 + 正确 Location；`/api/packs` 仍 200（保留直通）。Caddy 重启后 `active`。
- [x] 2.2 `agent.` HTML 请求 301 → `https://facet.finddatatech.cloud/`（保留原 uri）。实测：匿名根 301 + 正确 Location；`/api/packs` 仍 200。
- [x] 2.3 `agent.` 的机器面与素材页**直通 facet、不跳转**。实测：`/llms.txt` 200；`/generated/materials/<slug>.md` 从 **404 变 200**（老静态站缺 `materials/`，直通顺带修好了那些已发布链接）；四条根路径与 `/generated/*` 均 200。
      **一处订正**：原计划写「`diff` 与 facet 同名路径逐字节一致」，实际未做逐字节 diff——改用了状态码 + 内容可用性判定。要逐字节核需在两条链路各取一次，留着可补。
- [x] 2.4 `mcp.` 匿名根 302 → `https://facet.finddatatech.cloud/?species=mcp`。实测：匿名根 302 + 正确 Location；`/law-bench/mcp` 401（与改前基线一致）；`/api/servers` 401（一致）。
- [x] 2.5 三次改动全部走 `caddy validate --config <new>` → `cp` → `systemctl restart caddy`。该 unit 是 `caddy run` 无 `ExecReload`，`reload` 会报 not applicable（已在入仓 README 写明）。每次重启后 `systemctl is-active` 均为 `active`。

## 3. 证书

- [ ] 3.1 SAN 重签（只增不减）并 push-cert，先装新证；验证：新证 SAN ⊇ 基线 SAN，且四域 TLS 握手全部成功。
- [ ] 3.2 确认新证生效后自清旧证；验证：装证前后同一 `openssl s_client` 输出对比，旧 serial 不再被提供。

## 4. 消费方清单同步

- [ ] 4.1 `fd-official-web` academy 的 `pack_url` 与文中市场地址改为正门；验证：`grep -rn "agent.finddatatech.cloud\|facet.finddatatech.cloud" fd-official-web/src/content` 无产品叙事语境下的 `agent.`。
- [ ] 4.2 `fleet-packs` 脚本默认 base 与文档改正门；验证：`grep -rn "finddatatech.cloud" fleet-packs/{tooling,scripts,docs}` 只出现正门地址。
- [ ] 4.3 CLI 帮助文本与 `facet/web/src/cliFacts.ts` 的市场地址；验证：`grep -rn "agent.finddatatech" paas/facet paas/scripts` 为空（或仅剩兼容注释并具名理由）。
- [ ] 4.4 `edge-probe.yaml` 的目标与期望边同步（含 `live_hosts`）；验证：探针跑一轮，四域结论与 1.1 的现状表一致。

## 5. 集成验收

- [ ] 5.1 四域 × 三态矩阵一轮（匿名根 / 带会话根 / 协议端点）；验证：状态码与跳转目标逐条贴出，与规格场景一一对应。
- [ ] 5.2 品牌唯一性：四域任一响应里不出现第二个产品品牌串；验证：`for h in ...; do curl -s https://$h/ ; done | grep -c '<第二个品牌>'` = 0。
- [ ] 5.3 机器面地址稳定性：同一素材页在两个门上逐字节一致；验证：`diff <(curl -s https://agent./materials/x) <(curl -s https://facet./materials/x)` 为空。

## Workflow follow-up

- 归档前 `openspec validate` + `openspec sync`。
- `skills.` 的退役留给后续变更（兼容窗口评估后）。
