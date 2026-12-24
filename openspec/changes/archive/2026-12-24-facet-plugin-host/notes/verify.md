# Verifier evidence — facet-plugin-host

- verdict: **block**
- byRole: verifier（真跑：公开仓 CI 查询 + 快照 CI 日志/manifest + 真进程/真 HTTP/真 CLI + ego-browser + 缺陷复现）
- 树：`drive/facet-plugin-h` @ `506e06a7fb3f3fc993295d5c6a817c02e553c4ed`
- at: 2026-12-12T19:47+08:00
- 完整逐 Scenario 证据：`notes/verify-20261212-194744.md`

## checks

- **ci: FAIL(no-run for this commit)** — 卡片命令 `gh run list --repo FindDataTechnology/platform --commit 506e06a7... --limit 5 --json headSha,conclusion,status,databaseId` → `[]`。基线是 gitee 私有仓 SHA，公开仓无此 commit（422）；快照提交消息里无一命名 506e06a7f。快照 main `99fd66df5` 与本 change 全部实现文件 **blob 逐字节相同**，其 CI run `48964263189` 绿，shard 7 日志有 `▶ test/facet-plugin-host.test.mjs / tests 30 / fail 0`——但工作树还有 81 行未提交判据（31 条版本，hash `1ffcc482…`），**不在任何 CI**。
- **openspec: PASS** — `openspec validate facet-plugin-host --strict` → `Change 'facet-plugin-host' is valid`，rc=0。
- **acceptance: FAIL** — 9 条 Scenario：R1×3、R2×3、R3×2、R5（正常路径）PASS；**R4-1 FAIL**（`POST /api/session {"harness":"local"}` → 400 `UNSUPPORTED_HARNESS`，`facet/session-routes.js:234` 仍硬编码只认 dsh，`pluginHarness` 无消费者）；**R6-1 FAIL/BLOCKED**（`grep -c facetPlugin ../fleet-packs/tide/tide-coding-fleet/manifest.json` → 0，`packs/` 无 tide-dashboard，tasks 5.1 未勾）；R5 要求级被 M2 打穿。
- **must-fix（本轮复现，未修）**：
  - M1 激活挂起卡死启动：`node /tmp/facet-verify/probe-m1-hang.mjs` → `open(): STILL HANGING after 1502 ms`。
  - M2 审计写失败留下已装零事件：`node /tmp/facet-verify/probe-m2-audit-failure.mjs` → `install THREW: EISDIR`；`list: [[audit,enabled]]`；`events: 0`。
- **核心流程（ego-browser 真浏览器）：PASS（本地）** — 真进程 `node facet/index.js`（PORT=8413，临时根）+ 真 CLI 整圈 add→disable：装前 `{"plugins":[]}`；装后 `/api/plugins` 含 audit、`/audit/ping` 200 `{"ok":true,"plugin":"audit-ledger"}`；disable → fetch **404** `plugin 'audit' is disabled`；`/api/plugins/events` add+disable 两条字段齐。截图 `/tmp/facet-verify/ego-r5-01..04-*.png`。**部署实例三通道 BLOCKED(needs-environment)**：需已装载本 change 的部署实例 + 登录态。

## per-task

| Task | 判 |
|---|---|
| 1.1 校验骨架 | PASS |
| 1.2 manifest 接入 | PASS |
| 2.1 宿主装载/启停 | FAIL（M1、M2） |
| 2.2 路由边界 | PASS |
| 2.3 审计事件 | FAIL（要求级：M2 零事件装载路径；正常路径字段齐） |
| 3.1 启动序列/卸载后核心健康 | PASS（本机真跑）；无本版本 CI |
| 3.2 CLI | PASS |
| 3.3 宿主分支禁令 | PASS |
| 4.1 exec-local | FAIL（会话车道 400） |
| 4.2 exec-k8s | PASS（契约 16/16）/ 集群轮 BLOCKED |
| 5.1 tide-dashboard | FAIL（未落地） |
| 5.2 蓝图对齐 | PASS（ac-oct-1 仅文件级） |
| 5.3 strict/归档 | PASS（validate rc=0）/ 归档属合并波次 |

## reproduce

```bash
cd /Users/chengsishi/finddata/paas-tide-drive-facet-plugin-h-wt
gh run list --repo FindDataTechnology/platform --commit 506e06a7fb3f3fc993295d5c6a817c02e553c4ed --limit 5 --json headSha,conclusion,status,databaseId
openspec validate facet-plugin-host --strict
node --test test/facet-plugin-host.test.mjs          # 31 pass / 0 fail（工作树版；HEAD 版 30 条已在 CI 绿）
bash /tmp/facet-verify/acceptance.sh                 # 真进程/HTTP/CLI 全链
node /tmp/facet-verify/probe-m1-hang.mjs             # STILL HANGING
node /tmp/facet-verify/probe-m2-audit-failure.mjs    # EISDIR → list 仍有 audit / events 0
bash /tmp/facet-verify/probe-r4-http.sh              # 400 UNSUPPORTED_HARNESS
grep -c facetPlugin ../fleet-packs/tide/tide-coding-fleet/manifest.json   # 0
node scripts/tide-regate.mjs bl-facet-plugin-host--verify --role verifier --db /Users/chengsishi/.facet/tide.db
```

## 结论

CI 未绿（本 commit 无 run；工作树 81 行判据不在任何 CI）+ 2 条 must-fix 复现 + R4/R6 未落地 → **block**，卡片停在未过。放行条件见 `notes/verify-20261212-194744.md` 第七节。
