# 2026-12-06 登记取证：Slice-1′（1.1 + 1.2 + 1.3′）

本文件记录 `onboard-commitment-market-solution` 第一轮实施（Slice-1′）的真实读数与命令输出，供复核与后续 3.1/3.2/1.4/1.5 接手使用。只记录实际跑过的东西；没跑的不写。

## 0. 树与分支

| 仓 | 基线 | 工作树 | 分支 | 提交 |
|---|---|---|---|---|
| `fd-infra-deploy` | `gitee/main` = `e0d033c2`（`fix(domain-ledger): register education demo readiness`） | `/tmp/s70-onboard-infra` | `s70/onboard-commitment-market-slice1` | **`3da30307`** |
| root `openspec` | `gitee/main` = `7ab0f5e9`（`docs(commitment-market): record post-fix gate greens (0.3)`） | `/tmp/s70-onboard-openspec` | `s70/onboard-commitment-market-record` | 本文件所在提交（`git -C /tmp/s70-onboard-openspec log -1 --format=%H`） |

- 未 merge、未 push、未动 `main`；两棵主树与其它 worktree 未触碰。
- 闸的 cwd 布局：`/tmp/s70-onboard-ws/` 下 `fd-infra-deploy -> /tmp/s70-onboard-infra`、`paas`/`fd-official-web` 只读符号链接，命令在此根下跑（`click_script` 是相对工作区根的路径，必须在这样的根下解析；`DDR_SRC_DIR` 未使用）。
- `check_domain_backing.py` 用 `--recipes /Users/chengsishi/finddata/paas/packages/core/src/lib/recipes.ts` 显式给出就绪角色清单——该脚本 `ROOT = HERE.parents[1]`，worktree 不在 `<root>/fd-infra-deploy` 形态下时默认路径解析不到 recipes.ts。

## 1. 落点与文件位置（`3da30307` 内容）

| 文件 | 新增块 | 行 | blob |
|---|---|---|---|
| `tools/domain-catalog.json` | `commitment-market` 目录条目（含 `tagline`，`packs` 五个展示名字符串数组，无 `demo`） | **1130–1155**（`id` 在 1131） | `5baa74fb` |
| `tools/domain-dossiers.json` | `commitment-market` 档案（`outcomes` 3 / `how_it_works` 3 / `audience` 2+2 / `included.packs` 5 / `included.mcp` 6 / `boundaries` 3 / `faq` 2 / `distinct` / `solves` 3 步含 `step`+`evidence` 双语） | **1411–1546** | `a21303a4` |
| `tools/domain-demo-readiness.json` | 就绪账本行（`credentials.kind: none`+`detail`、`demo.surface` 需求方套装、`demo.reset` instance/mp-demo-sandbox、**无 `click_script`**） | **390–416**（`id` 在 391） | `257a20da` |
| `tools/domain-coverage.json` | `"commitment-market"` | **21**（`facet` 之后） | `9311ab51` |

`git diff --stat`：`4 files changed, 191 insertions(+), 1 deletion(-)`；`git diff --check` 无输出。

## 2. 落前基线（同一 worktree、同一 cwd，未改任何文件）

```
##### catalog   ✓ 目录与账本一致（16 个领域；证据过期软点名 2 条）            rc=0
##### dossiers  ✓ 档案与目录一致（15 个可展示领域）                          rc=0
##### channels  ✓ 通道证据一致（14 个 demo 域）                              rc=0
##### readiness 0 finding(s)                                                rc=0
##### backing   ✓ 背书可解析（11 个领域有套装/角色背书；市场 160 个名字）      rc=0
```

（首跑时 readiness 曾 rc=1 `RED facet: script-missing`——那是 cwd 不在「工作区根形态」下导致 `fd-infra-deploy/tools/api_slice_probe.py` 解析不到，换到 §0 的 shim 根即 rc=0；与本次改动无关。）

## 3. 落后五闸（`3da30307`）

```
$ cd /tmp/s70-onboard-ws
$ python3 fd-infra-deploy/tools/check_domain_catalog.py
· 证据过期（软）: serious-text: demo.sample.as_of=2026-09-09 已 88 天（窗 30）
· 证据过期（软）: serious-text: demo.expected.as_of=2026-09-09 已 88 天（窗 30）
✓ 目录与账本一致（17 个领域；证据过期软点名 2 条）
rc=0

$ python3 fd-infra-deploy/tools/check_domain_dossiers.py
✓ 档案与目录一致（16 个可展示领域）
rc=0

$ python3 fd-infra-deploy/tools/check_demo_channels.py
✓ 通道证据一致（14 个 demo 域）
rc=0

$ python3 fd-infra-deploy/tools/domain_demo_readiness.py --check
0 finding(s)
rc=0

$ python3 fd-infra-deploy/tools/check_domain_backing.py --recipes /Users/chengsishi/finddata/paas/packages/core/src/lib/recipes.ts
✓ 背书可解析（12 个领域有套装/角色背书；市场 160 个名字）
rc=0
```

即 **rc = 0/0/0/0/0**；16→17 域、15→16 档案、11→12 背书域；channels 仍 14（本领域无 `demo` 块，理应不进通道账本）；`serious-text` 两条 88 天软告警仍只进 stderr、未计入 rc。

## 4. 负例（删条目必红，三臂）

副本分别为 `/tmp/s70-neg-root`、`/tmp/s70-neg2`、`/tmp/s70-neg3`（`cp -a` 自 `3da30307` 内容，主 worktree 不动）。

```
# 甲：删 catalog 条目（17→16）
✗ 账本多出目录外的领域: commitment-market     → catalog rc=1
✗ 档案多出目录外的可展示领域: commitment-market → dossiers rc=1

# 乙：删 dossier 条目（16→15）
✗ 可展示领域缺档案: commitment-market          → dossiers rc=1

# 丙：删 readiness 行（17→16）
✗ 目录多出账本外的领域: commitment-market       → catalog rc=1
RED commitment-market: domain-not-in-ledger — 在 coverage 里在册，但 ledger 没有这一行 → readiness rc=1
```

三臂都点名 `commitment-market`、都改变了对应闸的 rc，说明这四份 JSON 的对齐不是「补单边就能过」。

## 5. 只读验证（不构成 1.4 / 1.5 完成）

- **市场层**：`GET https://facet.finddatatech.cloud/api/packs?page=…&locale=zh-CN` 200、`total=160`；五套装 `packId ↔ 展示名` 逐字一致（`sZCzVC4Jg6NOdg5JfdPFdQ` 承诺市场 · 需求方、`kt_Fa1cmqBpZ0hOtmR9SMQ` 供给方、`XrcoYAtPtP_oRWNkQmFBzg` 承诺协议、`8jXkCpwFe6dIZctAlpBaLQ` 裁决协议、`1pY6RBfVPGHpE_Q2QlNmPQ` 责任协议）。`check_domain_backing.py --dump-market | grep 承诺` 与声明逐字相同。
- **账本层**：`cm-seed20261206` / `v-seed20261206` 经 `fd-commitment-registry`（cheap `fd-prod`，svc `8330:31500`，pod 内 SQLite `mode=ro`）取到 `state=pass`、`stale=true`、`staleReasons=["criterion_bumped(weekly-report-seed20261206:1->2)"]`。该读数已写进 `solves[].evidence`（三条都带工具名与日期），但**未**落 `example_exchange` / `demo.sample`。
- **未做**：`example_exchange`（1.4 的档案侧写入）、`demo` 块与 `domain-demo-channels.json` 的 workspace 证据（1.5 需要在真实平台跑一次首试）、`click_script`（3.1 探针 + 3.2 登记）。

## 6. 未勾项与原因

| 任务 | 状态 | 原因 |
|---|---|---|
| 1.1 / 1.2 | 已勾 | 条目/档案落盘，catalog 与 dossiers 闸 rc=0，负例反向可红 |
| 1.3 | **未勾** | 账本行与 `domain-coverage.json` 已落且 `--check` rc=0；但 tasks 1.3 明确要求 `click_script`，该字段属 3.1/3.2，本轮**刻意不写**（写了即 `script-missing`+`script-unregistered` 两条静态红）。待 3.1/3.2 落地后补一行再勾 |
| 1.4 | 未勾（半完成） | 真实账本已取到，`example_exchange` 已落（§9）；`demo.sample` 与 1.5 的通道证据互锁，未写 |
| 1.5 | 未勾 | 需要真实平台首试 + channels 证据（30 天窗），本轮无登录态会话，未做 |
| 1.6 | 已勾 | 纯验证项：`check_domain_backing.py` rc=0，且五套装 `packId↔展示名` 已按市场 API 逐条核对（闸本身只比展示名，id 比对是人工完成的，见 §5） |

## 7. 残留风险

1. **派生未跑**：三面 `domains.json` 未重新生成（4.1）。1.x 阶段源侧闸已绿，`check_domain_render_parity.mjs` 只读提交物因此仍绿；但线上谦面/官网在 4.1+出片前看不到该领域，`#/domains/commitment-market` 会落 not-found 面板。
2. **`click_script` 缺口**：本行读数只能是 `surface-only`，不会被读作 clickable；这既是设计（避免无证据按钮），也是 1.3 未勾的原因。
3. **`solves` 形状双轨**：本轮按 spec 写 `{step:{zh,en}, evidence:{zh,en}}`；官网 `fd-official-web/src/components/DomainDetail.astro` 现读顶层 `problem_zh/evidence_zh`，渲染会空——属 2.1/4.1 待修缺口，未在本轮迁就旧键。
4. **`how_it_works` 过渡**：当前 dossiers 闸强制该字段恰好三步，故与 `solves` 并存；`gate-domain-solution-section-order` 落地后应删旧字段。
5. **外部依赖不可判**：live registry 六个 `GET /api/servers/<name>` 匿名 401（在册性未验证）；`commitment-verdict-stale-scan` 有一个 Job 长时间 Running（3.2 登记新探针时应复查）。

## 8. 独立复核与更正（2026-12-06 12:0x CST）

- **五闸 / 负例 / 位置 / blob**：独立复核在 `git archive` 出来的**新副本**上复跑，13 项 PASS、1 项 PARTIAL（档案终点行我写成 1547，实际条目闭合在 **1546**；父级 `dossiers` 花括号在 1547——已在本文件与 tasks.md 更正），无 FAIL。计数 17 / 16 / 14 / 12 与改动前基线 16 / 15 / 14 / 11 逐项对上。评审原件：`.scratch/autopilot/audit/S70-verify-gates.md`。
- **内容审计发现 1 处越权声明（已改）**：`outcomes[2]` 原写「劳动争议三态」，但 `wenshu_search`（`fd-find-data-business-mcp/.../tools_wenshu.py:123`）只返回文书元数据列表，全仓无争议三态分类；`province_wage_read` 的两口径是真的（`server.py:227-235`，`urban_unit` 城镇单位 / `urban_on_post` 在岗职工）。已改成只陈述工具实际返回：按标题/案由检索、标注语料缺口、零命中不等于无争议、两口径分列。评审原件：`.scratch/autopilot/audit/S70-verify-content.md`。
- **更正后复跑**：五闸仍 **0/0/0/0/0**；`domain-dossiers.json` blob `97e4461f` → **`a21303a4`**；infra 分支 HEAD 由 `783a4b9e` amend 为 **`3da30307`**（唯一差异是 `outcomes[2]` 的 zh/en 文案，行数不变，档案块仍 1411–1546）。
- **未受影响的 PASS**：`solves` 键名与本 change spec / `restore-solution-distinctiveness` 一致（`step`/`evidence` 双语），官网 `DomainDetail.astro:97,267-268` 读的旧键 `problem_zh/evidence_zh` 与本轮无关，已在本文件 §7.3 记为 2.1/4.1 待修；`included.skills: []` 两侧渲染都按 `?.length` 判空，不出空块。

## 9. 1.4 推进：真实账本已取到，`example_exchange` 落地（2026-12-06 12:3x CST）

- **取数通道**（真实工具，不是 DB 直读）：`kubectl --context cheap -n fd-prod port-forward svc/fd-commitment-registry 18330:8330` → MCP streamable HTTP `POST /mcp`（`initialize` 拿 `mcp-session-id` → `notifications/initialized` → `tools/call`）。bearer 门用 secret `fd-commitment-registry-env.MCP_BEARER_TOKEN`；**值未打印、未写入任何文件**。server 自报 `commitment-registry 4.2.7`。脚本 `/tmp/s70-1.4/fetch_ledger.py`，原始文本 `/tmp/s70-1.4/{commitment,verdict}.raw.txt`。
- **返回**：`get_commitment("cm-seed20261206")` = `status:ok`、`atRisk:50.0`、`deadline:2027-06-30T00:00:00Z`、`deliver:["一份周报草稿"]`、`refuse` 三条、`criteria:[weekly-report-seed20261206 v1]`、`executorKind:human-with-agents`；`get_verdict("v-seed20261206")` = `state:pass`、`stale:true`、`staleReasons:["criterion_bumped(weekly-report-seed20261206:1->2)"]`、`verdictBy:bootstrap-judge`、`expiresAt:2027-06-30`、`upstreamVersions:{fd-info:2026-12-06}`。
- **落地**：`domain-dossiers.json` **1546–1571**，blob **`d64ac8d3`**，`example_exchange.turns` 4 轮，agent 两轮为上述两段返回**原样**；`source` 写服务与两个工具名，`as_of=2026-12-06`。infra 分支 HEAD `3da30307` → **`0feb749d`**。
- **为何 1.4 仍不勾**：本条另一半是 `demo.sample`（目录 `demo` 块）。实测：只要目录出现 `demo` 块，`check_demo_channels.py` 就要求 `domain-demo-channels.json` 有一条 30 天内证据——
  - `channels:["workspace"]`、无账本行 → catalog rc=0，**channels rc=1**（`✗ 有 demo 但证据账本没有该域`、`✗ 通道 workspace 无可执行证据`）；
  - `channels:[]` + 动作型 prompt → **catalog rc=1**（`✗ 现场请求指名数据动作，但没有可执行通道`），channels rc=1（`✗ 有 demo 但证据账本没有该域`）。
  那条账本行属 1.5（真实首试）。现在写 `demo` 块要么伪造证据、要么带红过夜，故 `demo.sample` 留给 1.5，本条不勾。
- **落后续跑**：五闸 **0/0/0/0/0**（17 域 / 16 档案 / 14 demo 域 / 12 背书域）。
