# Tasks — fix-report-attribution-concurrency

> 依据：2026-11-12 生产读面（拍板队列 15 条里至少 2/3 岗的报数被判 UNRECOGNIZED，
> 回执岗位标题渲染成「书记」/「个人幕僚团」）。本 change 是**修规格违反**，不是新能力。
> 本 change 只改代码与测试，不出片；线上仍是错归属。

## 0. 生产复现（2026-11-12 12:05Z，双向互换，比原诊断更严重）

- [x] 0.1 **同一次交互里两个岗位的报数互换了归属**，两端都留了痕：
      · 幕僚长（`m_1794463395713_fnf3pb`，个人幕僚团）的 `latestReport` 变成
        巡检岗的内容（"窗口4 board staleness…"），`slots: []`、
        `undeclaredKeys: ["anomalies_found","signals_scanned"]`（那是巡检岗的声明槽位），
        `at 2026-11-12T12:05:14.909Z`，而 `sessionId` 是 `platform-9cd0784a-…`
        ——**正是我手跑晨报的那个交互会话**。
      · 反过来，幕僚长自己那一轮的 `report_status` 回执是
        「post『巡检岗』/fleet『工厂集群』」+ `slots accepted: (none)`（它在本轮回执里如实报出）。
      结论：这不是"并发 worker 才有的边角情况"——**全局 `ctx.currentPreset` 是谁，
      别人的报数就记到谁头上**；我手跑晨报那一轮恰好把 `currentPreset` 钉在 `user-preset-4`，
      于是巡检岗的报数落到幕僚长卡上，幕僚长的报数落到巡检岗。
      这也解释了为什么幕僚长的 KPI 卡一直看不到自己的 `brief_digest`。
- [x] 0.2 判据（下次一眼认出）：**报数正文的语义与它声明槽位不匹配**就是它——
      `undeclaredKeys` 里出现的是另一个岗位的槽位名，且 `slots` 为空。
- [x] 0.3 因此本 change 的两段**必须同版发布**（1 段止血 + 2 段自报身份），
      并且发布后要复验"两岗同时报数时各自落在自己卡上"。

## 1. 收紧第 3 级：不许用运行时全局 preset 兜底

- [x] 1.1 `server/fleet-reports.js resolveAttribution()`：两级单命中检查之后、preset 分支之前加并发门——
      并发（在飞回合 ≥2 或带 sourceTag 的运行中任务 ≥2）时返回 `ambiguous` 并列出候选，
      **不再用 `ctx.currentPreset` 兜底**。改动 38 行（含注释）。
- [x] 1.2 单回合 / 单任务 / 无并发的老用例全绿：`node --test scripts/test-fleet-report-lane.mjs` → **45/45**
- [x] 1.3 拒收原因列出候选岗位（`fleetId:memberId`），已用新用例断言到具体两个 id
- [x] 1.4 **证明能红**：把门改成 `if (false)`（备份 `/tmp/inj-attr-1794483570.bak`）→
      恰好两条并发用例失败（43 通过 / 2 失败）；还原后 `git diff --stat` 回到 38 行新增
- [x] 1.5 **既有用例的语义变更已记明**：`attribution: several turns in flight is not guessed`
      原先断言 `none`（全局 preset 恰好不匹配任何岗），现断言 `ambiguous`——
      两者都是拒收，"不许猜"不变，差别只在原因能否指名候选。**这一条是收紧，不是放宽。**
- [x] 1.6 **⚠ 本段不可单独发出**：并发 cell 里，worker 回合的报数会从"静默错记"变成"静默拒收"。
      第 2 段（自报身份）必须与第 1 段同版发布，否则是换一种坏法。（第 2 段已完成，见 §2。）

## 2. 让身份随调用方传下来（第二部分，与 1 同版发出）

- [x] 2.1 身份写进**成员私有 patch**（`dsh-profile.js applyMemberOverrides`）：
      新增 `fleetIdentity` 选项，只在 `serverName === "fleet"` 那一行注入
      `FLEET_MCP_FLEET_ID` / `FLEET_MCP_MEMBER_ID` / `FLEET_MCP_PERSONA`；
      `writeMemberMcpPatch` 透传并在缺 persona 时补 `personaPreset`；
      `server.js composeMemberMcpPatch` 传入已算好的 `identity`（`taskIdentity` 优先，
      即 sourceTag —— 服务端自己写的）。**没有身份时不写空值**：缺 env ⇒ bridge 不自报 ⇒
      服务端按并发规则诚实拒收；"带空坐标冒充"比拒收更坏。
- [x] 2.2 `server/fleet-mcp.js toolReport`：请求体带 `selfIdentity`，值来自上述 env
      （工具参数里没有这一项 ⇒ 模型改不了）。
- [x] 2.3 `resolveAttribution` 新增 `normalizeSelfIdentity()` 三关：
      ① pair 在 persona 岗位集合里存在 ② `member.fleetId === 自报 fleetId`
      ③ `rosterPresetId(member.targetId) === rosterPresetId(自报 persona)`（额外拒绝 `paused`）。
      任一不过 ⇒ 当作没自报、继续走其余优先级（不给"随便指个 memberId 就认"开后门）。
      `POST /api/fleets/report` 传 `req.body?.selfIdentity`。
- [x] 2.4 优先级注释与规格一致：自报 → 在飞回合 → 运行中任务 → 本回合 preset（并发时禁用）。

## 3. 验证

- [x] 3.1 单测：并发两条在飞回合 + 无自报 ⇒ `ambiguous` 拒收
      （`attribution: 并发且全局 preset 恰好命中某岗时仍须拒收`）
- [x] 3.2 单测：并发 + 自报正确 pair ⇒ 采纳该岗并赢过全局 preset
      （`attribution: 自报身份在并发下仍能精确归属（2.3）`）
- [x] 3.3 单测：persona 不匹配 / pair 不存在 ⇒ 忽略自报、回落到既有优先级
      （`attribution: 自报坐标与岗位不符时不被采纳`）
- [x] 3.4 老用例全绿：`test-fleet-report-lane` + `test-member-mcp-patch` → **55/55**；
      `node --check` 过 `server.js` / `server/routes/fleets.js` / `dsh-profile.js` / 两个测试文件
- [x] 3.5 **证明能红（两条门各一次）**：
      · 去掉并发门（`if (false)`，备份 `/tmp/inj-attr-1794483570.bak`）→ 恰好两条并发用例红（43 过 / 2 败）
      · 去掉自报采纳（`const self = null`，备份 `/tmp/inj-selfid-1794484024.bak`）→
        恰好 `自报身份在并发下仍能精确归属` 红（46 过 / 1 败）
      · 去掉 fleet 行 env 注入（备份 `/tmp/inj-env-1794484040.bak`）→
        恰好 `fleet row gains the member identity env` 红（7 过 / 1 败）
      三次都用唯一备份名 + `cp` 还原，未用 `git checkout --`。

## 4. 上产与实测（2026-11-12/13）

- [x] 4.1 出片窗口（与 `fix-delegated-round-admission` 同一版，避免"静默错记"变"静默拒收"）
      —— **已上产两次**：`sha-7fc9ef0`（两段同片）→ `sha-6cef9fc`（身份通道修正，见 §5）。
- [x] 4.2 **首片实测把 2.1 的通道判错了，已修**（这一条是本次最有价值的发现）：
      `sha-7fc9ef0` 上线后，滚版后三轮报数的 `attribution.source` 全是 `turn`
      （唯一在飞回合），不是 `self-report` ⇒ 自报从未发出。根因是结构性的：
      `fleet` 在 `SHARED_SATELLITE_SERVERS` 里，一个 cell 只由 `mcp-satellite-host`
      起**一份** stdio 子进程、被所有 runtime 共用；写进成员私有 patch 的 `env`
      没有任何进程会继承（实测三个 `fleet-mcp.js` 子进程的 `FLEET_MCP_*` 全为 0）。
      streamable-http 行上的 `env` 只作用于客户端配置。
- [x] 4.3 通道改为 headers：patch 写 `X-Fleet-{Fleet-Id,Member-Id,Persona}`，
      `mcp-satellite-host` 逐请求读出并作为保留键 `__fleetIdentity` 塞进 `tools/call`
      （调用方自带的同名键先剥掉——模型改不了归属坐标），`fleet-mcp` 侧取它，
      `env` 留作逐 runtime stdio 形态的兜底。
- [x] 4.4 **上产实测通过**（`sha-6cef9fc`，2026-11-12T16:07:06Z 那轮）：
      `attribution = {"source":"self-report","fleetId":"…","memberId":"m_1793411839219_dntvw6"}`
      —— 与它同舰队的历史轮次对比：`7fc9ef0` 时期是 `turn` / `job-sourceTag` / `null`。
- [x] 4.5 判据已写进运行手册（`docs/personal-staff-runbook.md` §滚动后复验 第④条）：
      **滚版后必须是 `self-report`；仍旧 `turn` 就是通道没通**——单回合下 `turn` 也会给出
      正确答案，它会把失效伪装成正常。
- [x] 4.6 历史错记的报数**不迁移**（本 change 只保证不再新增）；幕僚长卡上 11-12 之前的
      错记条目仍在，作为事故证据保留，需要清时单独做。
- [x] 4.7 **代码落到哪了（下次出片别再从旧基座取）**：线上镜像 `sha-6cef9fc` 是从
      `platform-image-verify`（镜像仓）的一条**临时分支**构建的，那条分支的基座是
      `fadc1934a`，但它不是源码仓的主线。真源码仓（gitee `fd-craw-private`）现在有两份
      同源备份，都**包含 `fadc1934a` 与 `94c898b01`**、相对各自发布线只多本 change 的三笔：
      · `fix/fleet-attribution-admission` —— 基于 `release/cell-session-persona`（`70f7a9896`）；
      · `fix/fleet-attribution-admission-wecom` —— 基于 `feat/wecom-archive-ingest`（`e7c05f0fd`）。
      两条发布线在 `fadc1934a` 之后各走各的（互不包含），所以各备一条。**`gitee/main` 不在此列**：
      实测它既不包含 `fadc1934a`（wecom 两条通道也就不在 main 上），也没有本修——下次若有人
      从 main 出片，会同时丢掉企微与本修，**先核对 `git merge-base --is-ancestor <源 sha> <分支>`**。
      另外那两条发布线在 11-13 01:1x 又各自前进了一笔（归档 `fix-archive-consent-callback-ingress`），
      所以线上 `sha-6cef9fc` 现在**落后于两条发布线 tip**；下次出片应基于新 tip 重挑本 change
      的三笔（零重叠，已验证无冲突），而不是复用旧分支。
