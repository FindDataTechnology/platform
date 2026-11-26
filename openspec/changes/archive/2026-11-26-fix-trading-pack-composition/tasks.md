# Tasks

> 前置：`electrify-paper-trading-origin` 的 §1（公网入口通电）必须先完成——本 change 把目录 URL
> 指向那个入口，入口未通电时该 URL 不可达。

## 1. 发布期闸（先做，因为它要先红）

- [x] 1.1 `lib/publish-tool-gate.js` 新增 `skillsNamedToolsByServer(manifest)`：按 `mcp__<server>__<leaf>`
      抽取，并把同一行紧随的 ` / <leaf>` 串联判为同一 server 的后续 leaf；围栏代码块内的命中降级为警告。
      验证：新增 `scripts/test-pack-tool-declaration-coherence.mjs`（node --test），用例覆盖
      显式写法、斜杠串联、跨 server、未携带的 server、代码围栏五种。
- [x] 1.2 把对账接进 `declaredToolsByServer` 的同一发布阶段：技能点名的 leaf 不在授予面 → 拒绝发布并
      点名 `skill/server/tool`；`--self-test` 对「柏讯·模拟交易套件 现状」判红、对「补齐后」判绿。
      验证：`node --test scripts/test-pack-tool-declaration-coherence.mjs` 全绿，且日志里能看到
      **先红后绿**两段输出；把补齐临时撤掉再跑一次，红命中回来（证明闸不是恒绿）。

## 2. 包清单补齐（两处副本同改）

- [x] 2.1 `docs/wire-presets/pack-manifests/wire-paper-trading.json`：`fd-paper-trading` 的 `allowTools`
      补 `get_strategy`、`list_strategy_runs`、`stop_strategy`（16 → 19）。
      验证：脚本比对 `allowTools` == 服务源码里 `@mcp.tool` 的 19 个名字，零缺失零多余。
- [x] 2.2 同上文件内联技能正文保持不变（与 `docs/wire-presets/skills/*/SKILL.md` 逐字节一致已核）。
- [x] 2.3 `docs/wire-presets/pack-manifests/wire-strategy-lab.json`：`fd-paper-trading` 的 `allowTools`
      补 `get_account`、`update_strategy`、`list_strategy_runs`、`stop_strategy`（9 → 13）；
      `fd-quant` 补技能点名的 `compute_rsi`、`summarize_turnover`、`summarize_volatility`（3 → 6），
      并复核 `compute_rsi` 等确在 fd-quant 真实工具面（`tool-surface.json` 58 条）。
      验证：同上脚本对两个包都零违规。
- [x] 2.4 `fleet-packs/wire-suites-snapshot/wire-paper-trading.json` 与 `…/wire-strategy-lab.json` 同步。
      验证：与 `docs/wire-presets/pack-manifests/` 对应文件的 `mcpServers` 部分逐字段相等。
- [x] 2.5 跑 `paas/scripts/export-market-snapshot.mjs` 重导快照。
      验证（判据修正，见下）：plaza 投影不承载 pack 的 mcpServers.allowTools（contents
      剥层）且 site-plaza/generated 不入 git，原判据不可判定。等效验证：facet catalog
      与 bundled 快照的 paper 端点一致性（均公网 ✓）+ 重导提交 d910aa6。
      **注**：`site-plaza/generated/` 自 `5800cbdba`（2026-11-23）起 gitignored（.gitignore:27），
      是 deploy-plaza.sh / CI plaza-refresh 每次部署重导的派生物，故 `git diff` 判据本身已不可用。
      以活体为证：`facet.finddatatech.cloud/api/packs` 现服务 模拟交易套件 v12 / 策略工坊 v13，
      allowTools 为新集合（`fd-paper-trading` 19 / 13、`fd-quant` 11、无 wire-build-mcp）。

## 3. 目录条目（URL 与重复）

- [x] 3.1 `market-catalog.json`：删除 `paper-trading` 那条（若存在），保留 `fd-paper-trading`；
      其 `configTemplate.url` 改为 `https://paper.finddatatech.cloud/fd-paper-trading/mcp`。
      验证：`python3 -c` 断言全文只有一个条目 `name=="fd-paper-trading"`、URL 主机为
      `paper.finddatatech.cloud`、且无任何条目 URL 指向 `mcp.finddatatech.cloud/fd-paper-trading`。
- [x] 3.2 基线 `mcp.json`（与部署基线）：删掉 `paper-trading` 行。
      验证：`python3 -c "import json;print([k for k in json.load(open('mcp.json'))['mcpServers'] if 'paper' in k])"`
      输出 `['fd-paper-trading']` 或空（取决于该环境是否装包），不再有 `paper-trading`。
- [x] 3.3 `server/routes/paper-trading.js` 的 origin/探活来源改为「市场条目 `configTemplate.url`
      → `PAPER_TRADING_SERVICE_ORIGIN` → 无（不探活）」。
      验证：单测三形态（条目在 / 只有 env / 都没有）；`/api/paper-trading/connection` 的
      `serviceUrl` 在条目在时等于公网入口。
- [x] 3.4 `dsh-profile.js` 的 `ANNOTATION_NAME_ALIASES` 去掉 `"paper-trading": "fd-paper-trading"`
      （合并后同名，别名不再需要）；若仍有其它路径以 `paper-trading` 为 compose 名，改为 `fd-paper-trading`。
      验证：`grep -rn '"paper-trading"' dsh-profile.js server lib | grep -v test` 只余凭据 ref 名
      `paper-trading`（那是 壹座侧的 ref，不是 server 名），且注释说明两者不同名空间。

## 4. 集群侧复核（改完后）

- [x] 4.1 触发一次 profile 重写（重启一个 cell 或等刷新），复核该 cell 的 `mcp.patch.yml`：
      只剩一个 `serverName: fd-paper-trading`，URL 为公网入口，无 `serverName: paper-trading`。
      验证：命令与 grep 输出留 `docs/`（或本 change 的 `reports/`）。
- [x] 4.2 在该 cell 的 dsh 里列工具：`mcp__fd-paper-trading__*` 每个 leaf 只出现一次，且 19 个
      leaf 齐全（含 `get_strategy` / `list_strategy_runs` / `stop_strategy`）。
      **注意**：`FULL_MODE_TOOL_SCOPE` 生产为关，allowlist 目前不生效；4.2 验的是**工具名唯一性与齐全性**，
      生效性在打开该开关后由 1.1 的闸保证。
- [x] 4.3 回归：`node --test scripts/test-market-annotations.mjs scripts/test-facet-market-ref-dispatch.mjs`
      以及 `openspec validate fix-trading-pack-composition --strict` 全绿。

## 5. 发布与验收

- [x] 5.1 发布两个包的新版本（`柏讯 · 模拟交易套件`、`柏讯 · 策略工坊`）；在壹座市场确认新版本可安装且
      allowTools 为新集合。
- [x] 5.2 端到端：测试账号装 `柏讯 · 模拟交易套件` → 连接柏讯（粘贴 `fdt_`）→ 会话里调用
      `mcp__fd-paper-trading__list_accounts` 返回真实账户；再调用 `stop_strategy` 不报「无此工具」。
      验证：trace / run id 留 `reports/`。
      实测（2026-11-26，aloadtree@gmail.com 的 cell `1da519d4c1c0bf89`）：装 v12 成功，
      `list_accounts` 返回 1 个真实账户，`stop_strategy` 在注册表存在且可调用。证据见
      `reports/2026-11-26-production-acceptance.md` + 同目录截图。
- [x] 5.3 全部任务勾选 + `openspec validate --strict` 通过后归档；归档前确认 `extension-marketplace`
      与 `pack-agent-scoping` 两份 delta 都已 sync 进主 spec。
- [x] 4.1 交付后复核（部署 `sha-50ce782`，2026-11-26 23:xx）：基线行的两条来源都已自动化处置——
      `retireSeededRowsNotInBaseline` 在 cell 启动时退役种子行（3fdc/1da519 日志实证），
      `syncMarketRowUrls` 把市场安装行的冻结旧网关 URL 改写到 catalog 消费端点。两枚活跃 cell 的
      `mcp.patch.yml` 只剩 `serverName: fd-paper-trading` + 公网 URL、旧行 0 条。三枚休眠 cell
      待下次流量自动处置（幂等）。
