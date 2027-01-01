# AGENTS.md — paas（壹座）工作区指令

> 本仓库的完整仓库导览见 `CLAUDE.md`（架构、命令、测试、部署细节都在那里）与 `CONTEXT.md`。
> 本文件只放**必须每次遵守、且容易被忽略**的少数硬规则。

## 可验证性红线（强制，先于实现）

**可验证性是 Tide 开发流程与 FACET 实现流程的第一原则：写测试代码的同时就要产出可被 Tide verify 消费的证据，而不是写完实现再补断言。**

- **先判据后实现**：动代码前先写清可观察验收判据（Given/When/Then 或可复跑命令/可展示界面）；说不出判据不动手。
- **测试必须绑定蓝图**：新增/修改测试时同步在 `verification/verification.yaml` 增加/更新 binding（`blueprint` / `story` / `scenario` / `tests`）；未被 binding 引用的测试不进 Tide 验证链路，不算交付。
- **用户可见面必须有视觉证据**：改 `web/src/**`、`facet/web/src/**`、`packages/core/src/shared/components/**` 必须补/改 `visual: true` 的 Playwright 用例；CI 证据模式自动截图+录屏，缺一不通过。
- **真实运行优先**：跨进程/服务/存储/协议边界的改动必须有真实链路测试（真进程/真盘/真 IO/真 HTTP）；mock 单测只能作补充，`evidenceMode: mock|mixed` 必须写清 note，不得冒充 real。
- **证据必须进入迭代**：CI 或 `tide-verification.mjs ingest` 生成 `verification/iterations/<id>/` 并同步到看板 `#/tide?view=evidence` 才算完成；只过本地单测、只推 main、只有口头结论都不算。
- **本地/CI 机检**：`node scripts/check-verifiability.mjs --base origin/main --head HEAD`（CI PR 自动跑）；UI/源码改动无绑定测试或改动测试未绑定直接失败；临时豁免只能写入 `verification/verifiability-waivers.json`（必须有 files/reason/owner/未来 expires）。

细则与 8 条验证原则见 `docs/tide/development-philosophy.md`「可验证性原则（强制）」和 `docs/tide/verification-evidence.md`。

## 能力组装范式（范式级，强制）

**Ability 不只是后端契约，而是平台级、可版本化、可装配的能力包；pack 只做语义引用与组合，不复制实现。**

- Ability 交付面 = `contract`（必须）+ `toolkit` / `components` / `dashboards`（可选）；会议、Chat 等横向能力归平台 Ability，由多个 pack 按 id + 版本范围语义引用，禁止各产品线私有复制。
- 组件按 headless / 原子 / 复合分层，主题、i18n、鉴权、租户、当前用户、路由由宿主注入；Ability 不得依赖具体 pack 或硬编码路由，权限与租户隔离在服务端 Contract 执行。
- 每个声明的 tool / component / widget 必须有契约测试或可运行证据；dashboard 是 widget + `workbench-spec/1` 模板，不是锁死整块页面。引用解析失败/版本不兼容必须可见降级，不得静默伪造。
- 这是跨领域范式要求（下一轮 5 套业务范式 `0.5.0` 的必过项）；所有新增或修改的 Ability / pack / dashboard 立即遵循。裁决与清单见 `docs/adr/0038-ability-delivers-contract-toolkit-components-dashboard-kit.md`、`docs/domain-patterns/ability-composition-requirement.md`。
- **一份能力，双面呈现（范式级，2027-01-02）**：同一份 Ability manifest 是唯一事实源，机器语义（contract/toolkit/components/dashboards/verifiers/版本）保持完整给 AI 与构建者读取；面向普通用户的页面必须从同一 manifest 生成人类投影（一句话、典型场景、可用入口、可交互预览），技术规格折叠到「给开发者 / AI 读」。禁止另写一套不同步的能力文案；`presentation` 走 kernel fail-closed 校验与版本化发布。裁决见 `docs/adr/0040-ability-dual-presentation-single-source.md`。

**存量/传统项目接入 Tide**：走 `tide-adopt` 技能（`packs/tide-guide/skills/tide-adopt/SKILL.md`）与 `node scripts/tide-adopt.mjs audit|plan|bootstrap`——先只读审计定级（L0–L4）与缺口、再按迁移计划分批补蓝图/测试绑定/CI 与视觉证据；方案与六步法见 `docs/tide/adoption.md`。回补同样受上面的可验证性红线约束，`L4-tide-native` 不等于历史测试已全部绑定。

## 资产耐久性（范式级，强制）

**规范只能发新版本，实现/产物按锁定规范增量重生；事实只追加。**

- 资产按 `config/durability/policy.json` 分四类：`spec`（Ability 规范、领域范式、蓝图、平台协议）不可原地改写；`fact` append-only；`artifact`/`derived` 可重建。
- 改规范后跑 `node scripts/durability.mjs lock --write` 重锁；提交前 `node scripts/durability.mjs check`（同版本改写/版本回退/删已锁规范会失败）。
- 改范式后先 `node scripts/durability.mjs plan` 看受影响领域，只 `rebuild --write` stale 的受管产物；不要全仓手改生成物，更不要手改 `@generated-by` 受管文件。
- 改 Ability 先跑 `ability-change --from old.json --to new.json`：只换实现也要抬 version 发新版本；语义变更需新版本，major 必须声明 `compatibility.breaking=true`；`skills`/contract/MCP/权限/工具 schema 属于规范，不是可再生产物。
- 详见 `docs/adr/0039-asset-durability-contract.md` 与 `docs/tide/durability-contract.md`。

## 出片与发布：先跑一条命令，不要人工调查

**任何**涉及镜像构建、出片、滚版、发布的任务，**第一步**是：

```bash
fd-build-channel            # 现在用哪条通道 + 各账号额度余额 + 成本陷阱（吃 24h 缓存，~2s）
fd-build-channel pick <项目> # 该项目走当前最佳通道的逐步命令
```

- 它是**唯一判路入口**；不要再靠读 `gh run view` 的注解试错。
- **私有仓 = 2000 分钟/月/账号**（GitHub Free，月初重置）；**公开仓标准 runner 免费无限**，
  且**不受同账号私有额度耗尽影响** → 能公开就优先公开。
- run 注解 `recent account payments have failed…` **不是欠费**，是**私有额度用尽**
  （实测 FDT = 2011/2000）；**私有 CI 全停、同账号公开仓照跑**。
- **macOS runner 计费 ×10**、Windows ×2。快照推全仓会误触 `app-e2e`/`win-install-smoke`，
  每次烧 80-170 分钟额度 → 推快照前**修剪到只剩 `image.yml`**，或直接用 `fd-build-snapshot`
  （它已排除 `/.github`）。

出片一条命令（私有源码走通用池）：

```bash
fd-build-snapshot <源码仓URL或本地路径> -R <org>/build-pool --namespace <TCR ns> --image <镜像名>
```

**纪律（用户 2026-10-11 明令）**：镜像**永远走 GitHub Actions 构建**，禁止在节点上本地
`docker build`；链路一律 `GHA → hkccr.ccs.tencentyun.com → cheap-3 tcr-relay → ccr`，**禁止 US runner 直推 ccr**。

- **非 web 端通道（2026-10-27 建制，revive-nonweb-ci）**：私仓只跑 ubuntu 经济门
  （web 六门 / app 三棒 / miniapp 三棒）；桌面 release 矩阵、win-smoke、APK/Maestro/iOS
  一切 mac/win/模拟器重腿一律走池侧分支通道或手动 dispatch，**不吃私仓分钟**。
  分工表+快照纪律+实测分钟见 `docs/registry-maintenance.md`「非 web 端通道」节。

## 判红两分法（额度 vs 真缺陷）

- run **5-10 秒即终、注解 payments failed** → 额度用尽：换有余额的池，或走公开仓线。
- run **跑了 ≥10 秒**在业务步红 → **真缺陷或 flaky，必须 `gh run view <id> --log-failed` 看错误文本**，
  **别默认 flaky、别当额度问题**。（已知 flaky 仅 dsh 合同 ⑨；2026-10-14 `896e142` 是**真回归**：
  `ctx.userQuestions.registerProvider is not a function` → `/api/ready` 超时。）

## 本仓工作方式

- **`.zcode/` 不入库**（`.gitignore:79`）：本地 skills / hooks / config 只在本机生效，不要提交。
- 出片/发布运行手册：`.zcode/skills/deploy-registry-image/SKILL.md`（registry 专项，含 relay、
  cheap-1 切换、验证证据链、回滚）；ppas 通用上线线再看全局 skill `paas-release` / `tcr-image-pipeline`。
- OpenSpec 流程：`openspec/changes/` 提案 → apply → archive（见本仓 `.zcode/skills/openspec-*`）。
- **并行会话常见**：提交只 `git add` 本变更文件，**勿 `-A`**（树上常有其他会话在途 change）。
- **单测别再本地跑全量**（2026-11-13 建制）：套件 574 文件 / 5115 条，本地全量 15 分钟起。
  改完只跑自己那片：`npm run test:unit:shard -- 3/8`（73 文件 / ~67 秒）。
  全量交给公开仓 CI——unit 已按**文件列表**切成 8 片并行（1:46–4:18/片），
  外加一个「并集 == 全集」的收口 job。**别用 `node --test --test-shard`**：它切的是用例
  列表，会让同一文件的用例并发到不同 runner（`scripts/test-unit-shard-safety.mjs` 钉着）。
  本机要看未跑/跳过了谁：`node scripts/unit-shard.mjs --list-runnable`。
- **fast e2e 不要按文件分片**（2026-11-13 实测）：`workers: 1` + `fullyParallel: false` 不是性能
  妥协而是正确性前提——服务端只有**一个**共享 agent session，run 前还会清空 `.e2e-store-3100`。
  实测整轮 737 条 = 689 绿 / **6 红** / 21.7m；`--shard=1/2` 是 336 绿 / 4 红 / 9.0m、
  `--shard=2/2` 是 358 绿 / 5 红 / 13.3m —— **两半合计 9 红 > 整轮 6 红，分片改变了结果**。
  最能说明问题的是 `e2e/websearch.spec.js`：整轮绿、单独跑 9/9 绿（7.6s）、落在后半片里红
  （`serverName: websearch` 的那条断言拿到的是别的 spec 改写过的 profile patch）。要提速得先让
  spec 彼此独立（各自种 profile、各自清理），且判据必须是**分片失败集 == 整轮失败集**，而不是覆盖率。
  排查「CI 红 / 单跑绿」先单跑那个**文件**：单跑绿而整轮或分片红 = 跨文件状态依赖，不是产品缺陷。
- 台账：`docs/registry-maintenance.md`（§1 运行表 + §9 发布记录）；每次发布后更新。

## 验证真实性（openspec: harden-coding-infrastructure，组 3）

判据写死在 spec `verification-authenticity`；这里是机器人照做的清单。**绿测试不是证据，「证据走的是哪条路径」才是。**

- **跨边界装配必须真跑**：改了「描述符组合 / 服务启动 / 协议适配 / 数据落盘（读写真实 FS/DB/进程）」这四类之一，
  验证 MUST 至少含一条**真跑路径**（真进程 / 真盘 / 真 IO / loopback 网络），**MUST NOT 只以「构造 payload + 断言对象」的 mock 测试为唯一证据**。
  判据：被验证的逻辑若**消费某上游真实产出的形状**，就 MUST 走真实上游至少一次——证明"形状真的对得上"，
  而非测试自己把形状写死。（2026-12-01 实撞：`composeDescriptor` 真丢了 `workspace.shared`，下游永远收不到，
  而所有模拟 payload 的单测全绿，直到真 ChildManager + 真磁盘才逼出来。）
- **按改动面判定，不全量**：纯计算（纯函数 / 解析 / 格式化）与 mock 充分的单测**不**强制真跑；只对上面四类边界改动施加真跑义务。
  本机 8GB 跑不动全量是既定约束，别拿"要全量真跑"当借口。
- **证据具名**：change 的 tasks / 验收为每处"必须真跑"的改动**点名**其真跑测试（哪个测试、真跑什么），
  **不许"已测"含糊带过**——review 者要能一眼分辨"这条真跑、那条 mock"。
- **动作前先证前提**：rebase/push 前用 `fd-infra-deploy/tools/verify_ref_fresh.py --ref <ref> --must-contain <并行 sha>`
  确认基线含最新提交，缺则别覆盖（2026-12-01 用过期 gitee/main 覆盖过并行提交，已恢复）。
  checkout 前同理：`git status` 的"未提交"可能是 stale 幻影，`check_worktree_hygiene.py` 已能甄别。
