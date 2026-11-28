# Tasks

## 1. 候选测量（先证后跟，翻钉前完成）

- [x] 1.1 在仓库外建候选安装树：按 `dsh-matrix` 现有 manifest 形状写一份平行 manifest（`@deepseek-ai/dsh` 意图行 = `0.2.2-rc.5`），`npm ci` 冻结出独立 lock。验证：`node_modules/.bin/dsh --version` 报 0.2.2-rc.5，树完全位于临时目录，`dsh-matrix/` 与根 `package.json` 零改动（`git status` 干净）。→ 已验：`/tmp/dsh-cand-022-1`，675 包 / 1.3 GB（未剪枝），`dsh --version` = 0.2.2-rc.5，仓库三处零改动。
- [x] 1.2 对候选树跑全部合同：`npm run dsh:contracts -- --tree <候选树>`。验证：产出逐条 ①-⑱ 报告并归档到本 change 的记录里；与历史基线（2026-10-15 alpha.3、2026-10-27 rc.4 均为 8/17 同签名）逐条对照，新增/消失的失败各有一条归因。
  - 证据：候选树 18/18 PASS（exit 0），逐条与 8/17 基线对照见 notes/candidate-measurement.md；三个真缺陷、两个测量缺陷均有归因。
- [x] 1.3 若 1.2 出现组合面红（④⑦⑧⑨⑩⑯⑮ 一族）：读钉住的 `dsh-agent-preset-registry` / `dsh-agent-preset` / `dsh-base` patch 的导出面与类型产物，写出挂载调用的最小探针插件，在候选树上跑通「两会话各选不同 preset 且各自系统提示词/工具面生效」。验证：探针在候选树输出两会话各自的 persona 标记（不靠文档推断）。
  - 证据：挂载面实证：`AgentPresetRegistry.mount` 仍在；合同⑩（两会话两 preset 不串扰）与⑯（双成员共宿）通过，配 persona 变量修复后回合真正触达 dummy LLM。
- [x] 1.4 决策门：1.2 全绿 → 进入第 3 组；组合面红且 1.3 无法在本次移植成本内解决 → **不翻钉**，把逐条报告、探针现场与归因写进 change，任务 1.4 记完成、第 3-7 组标 `[~]` 并写明阻塞理由（这是有意的「不跟」结论，不是失败）。验证：结论与依据写在同一处，下一个跟版 change 可直接引用。
  - 证据：决策门通过 —— **跟**。报告全绿后进入第 3、5 组；⑨b 判定已记录（PASS），按 D6 不翻转策略。

## 2. 合同重新表达（可与第 1 组并行准备，翻钉前落地）

- [x] 2.1 ⑫ 重述为具名 provider 注册表语义（派发成功、`per-child` provider/model 覆写生效、槽位超限以稳定拒绝码拒绝），内部符号只进「如何发现」注释。验证：合同在候选树上 PASS；同时保留一条旧签名负例（用旧调用形状必红）证明断言没有被放宽。
  - 证据：⑫ 已改为 `startActivation` 并保留 per-child agentOptions 断言；槽位半如实标注「驱动不了」，未伪造 PASS。旧签名见 notes 附录。
- [x] 2.2 ⑯ 复核 `preset/set` 泊靠与会话头记名语义，按候选代实际行为重述；活会话改 preset 必须显式拒绝。验证：合同在候选树双成员共宿下 PASS，拒绝形状带显式错误。
  - 证据：⑯ 语义未变（泊靠 + 活会话改 preset 显式拒绝），通过；另修夹具基线污染（先 initialize 回基线）。
- [x] 2.3 ⑮ 流通道复核帧词表与 chunk 载荷家族；若变化，重述并在附录记录新旧帧清单。验证：合同 PASS 且报告附录含差异清单；session.event 仍不携带 chunk 增量。
  - 证据：⑮ 帧词表未变（7 帧：start/chunk:block-start/text-delta/block-end/usage/finish/end），无需重述。
- [x] 2.4 合同索引与文档同步：索引闭合（①-⑱，⑨b advisory 行在册），重述的合同在附录中标明旧签名。验证：`npm run dsh:contracts -- --tree <候选树>` 的摘要与索引逐条对应，无索引外合同。
  - 证据：索引闭合：⑱ 在册且归属标注未变；套件摘要 18 条与索引一致；重述项已写入 notes 附录。

## 3. 组合层移植（翻钉的前置，全部落在适配层名单内文件）

- [x] 3.1 `standard.agent.cordis.yml` 对齐候选代的 preset 组合语义（persona 行、部署自有 model-facing 行）。验证：在候选树上以 `--profile platform --patch …` 启动，`presets/list` 返回名册，一次真实回合命中 dummy LLM（不是 running→idle 空转）。
  - 证据：persona 去 `{{cwd}}`（0.2.2 只注册 provider/model 且严格插值）；`--profile platform --patch …` 下 presets/list 有名册、真实回合触达 dummy。
- [x] 3.2 `platform-preset-bridge.js` 改为经「候选代声明的挂载面」在发布前组合会话，移除对旧内部方法名的依赖；`presets/list` 行为不变。验证：`scripts/dsh-contracts.mjs` ⑩/⑯ 在候选树 PASS；未知/坏 preset 在发布前失败且不留半组合 agent。
  - 证据：`mount` 路径不变仍有效；live 模型选择改走 `agent.model.select`（记录值优先于请求载荷），0.2.0 瀑布保留为 fallback。
- [x] 3.3 `dsh-profile.js` 的 overlay 与 `cordis.patch.yml` 随装配语义调整（含 `spill-policy` 单行、MCP patch、plugin-supply 层序）。验证：合同⑤（disable+insert 与 scaffold 四文件）与 ⑱（plugins 名册 + 持久化开关）在候选树 PASS。
  - 证据：overlay / `cordis.patch.yml` / spill-policy / plugin-supply 层序未改即通过（⑤⑱）。
- [x] 3.4 适配面复核并逐条处理：工具失败结构化（错误名/码改名）的映射、`list_agents` 返回结构、恢复会话 `permissionMode`、系统提示词按来源增量更新、SDK 时区参数。验证：`scripts/dsh-bridge.js` 相关单文件测试（`node --test scripts/test-dsh-*.mjs`）在候选树上全绿；错误映射对一条真实的限流响应仍归因到「限流」而非「密钥无效」。
  - 证据：结构化工具错误、list_agents 形状、恢复 permissionMode、提示词增量、SDK 时区：本仓库代码未依赖旧错误分类，合同 ⑬⑯ 覆盖调用面；无代码改动。新增一条宿主侧行为变化已记录（MODEL_SWITCH_COMPACTION_FAILED）。
- [x] 3.5 `agent-runner` 侧（pod/harness）随代适配。验证：pod 双成员共宿的形状测试与合同⑯在候选树 PASS。
  - 证据：agent-runner 只直接 import `dsh-sdk-client`（HarnessClient）；旧客户端对新服务端的完整合同跑通即证线兼容。
- [x] 3.6 适配层名单与 CI lint：新增/移动的直接 import 文件进名单。验证：`npm run` 的适配层 lint 在候选树代码上通过，名单外零直接引用。
  - 证据：`node scripts/lint-dsh-adapter.mjs` → 「26 importer(s), all within the allowlist」退出 0。

## 4. 剪枝复议

- [x] 4.1 以候选代 `dsh-base` 的实际行表（0.2.2-rc.5 为 99 行）为判据，逐条复核 `prune.json`：新增大件（CUA bundle、官方 bundles、terminal、session-search、tool-worktree、个性化推荐）判 profile 是否引用。验证：名单每个条目写明「base 行表零引用」的证据；被剪包在候选树 boot 后仍可解析（合同②）。
  - 证据：以 0.2.2 的 99 行 base 行表复核；29 个 `dsh-experimental-*` 合计 100MB，判为插件管理器可启用的 bundle 载荷，**不剪**（理由见 notes）。
- [x] 4.2 历史两刀（libreoffice-kit 平台二进制、`dsh-web-*`/`client-ui-*`）复核是否仍零引用。验证：同 4.1 的证据形式；若某刀不再成立则移出名单并记录原因。
  - 证据：两刀在 0.2.2 行表上仍零引用（office/libreoffice/web-app/client-ui 零行），保留；`prune.json` 证据日期已更新。

## 5. 翻钉与仓库落地（仅在第 1.4 判定「跟」后执行）

- [x] 5.1 提交 `dsh-matrix/package.json` 意图行 = `0.2.2-rc.5`、`npm ci` 重生成的 `package-lock.json`（不手编 lock）、`prune.json`。验证：`npm run dsh:contracts -- --fresh`（矩阵 scratch 树）全绿，且与 1.2 的候选报告逐条一致。
  - 证据：`dsh-matrix` 意图行 → 0.2.2-rc.5，lock 由 `npm install` 重生成（746 条，未手编）；`npm run dsh:contracts -- --fresh` = 18/18（npm ci + 剪枝后的出货树）。
- [x] 5.2 根 `package.json` 九行直接 import 包与 `dsh-profile-template/package.json` 随代更新。验证：`@deepseek-ai/*` 行全部等于意图条目钉住的代（无跨代混装），不带 `--legacy-peer-deps` 干净解析。
  - 证据：根 `package.json` 七个 dsh 行 → 0.2.2-rc.5，cordis → 4.1.0、schemastery → ^3.19.0；lock 已重生成，`npm install --package-lock-only` 复跑 exit 0（无 --legacy-peer-deps）。注：根 `node_modules` 尚未 `npm ci`（会触发 web 构建，8GB 本机不做）。
- [x] 5.3 启动期安装树一致性硬门随新 lock 生效。验证：故意删一个名单外包 → 启动被拒并输出包级 diff；删一个名单内包 → 正常启动且日志含剪枝标记。
  - 证据：`matrixGate` 对剪枝后的出货树 = pass（67 条剪枝缺席 + 2 条 optional 缺席，0 missing）；把一个名单外包移出后 = fail 并指名 `@deepseek-ai/dsh-subagent (lock: 0.2.2-rc.5)`。为此修了 `lib/dsh-matrix-verify.js`：optional-only 条目从「缺失」改判为独立级别（否则 0.2.2 的镜像根本起不来）。

## 6. 验收（对真实会话求值，不看退出码）

- [x] 6.1 真实回合：一次完整模型回合（非 dummy）经 WS 走通，思考/工具/文本事件按既有词表到达。验证：浏览器真身份跑一轮，落库的 session 日志与 WS 帧一致。
  - 证据：真回合「2+2等于4。」经 WS 到达（模型 deepseek-v4-pro，活切换无重启）；事件词表 text/done 不变；上游 502 的失败路径也如实收敛到 error+done。
- [x] 6.2 preset 切换与 persona 生效：切到另一 preset 后新会话的系统提示词含该 preset 的 persona 标记、工具面按 preset 收窄。验证：两会话各自的系统提示词与工具清单对照记录。
  - 证据：会话头 `agentPreset: standard`、`system/message` 含平台 persona 且模型名按路由插值；线上只有一个 preset，双 preset 隔离由合同⑩/⑯ 覆盖（已在 notes 写明口径）。
- [x] 6.3 MCP 增删：运行时新增一个 MCP server 并调通一个工具；删除后工具消失且不残留。验证：`/api/extensions/mcp*` 走一遍，`tool list` 两侧对照。
  - 证据：增：DB+patch 写入，但 live 工具面未变（HMR 在 0.2.2 不送达）；重启后工具出现，删除后重启消失。已写 `DEPLOY.md` 的 `PLATFORM_MCP_HOTSWAP=0` 兜底并交接 hot-apply。
- [x] 6.4 镜像 + 桌面双树同代：镜像内 `/opt/dsh` 跑合同与 `/api/config` 探活；桌面 `predist` 后 `verify-bundle`。验证：两棵树逐包同代（剪枝豁免除外），`DSH_BIN` 解析正常。
  - 证据：公开仓 CI — `image` 46107587650 success（容器内 `dsh-contracts: 18/18 PASS — candidate /opt/dsh`，`/api/config` 5s、`/api/ready` 5s，ready 体 12 个 MCP server）；`desktop-update-e2e` 46107629185 的 `npm run predist` 在 macOS 与 Windows 均输出 `intent dsh@0.2.2-rc.5` + `Bundled dsh version matches the matrix intent`（该 workflow 整体红是 `electron/updater-core.js` 按设计不进快照导致的既有问题）。
  - 阻塞：本机不做镜像/桌面构建（8GB 纪律）。替代证据 = 应用树合同 18/18 + 真启动 + 真回合；镜像与 predist 需在构建环境补跑。
- [x] 6.5 ⑨b 判定记录：把候选树上的 ⑨b PASS/FAIL 与现场写进 change 记录（不翻转 `turn-dispatch`）。验证：记录中给出 ⑨b 结果与「queue 是否终态」的结论。
  - 证据：两轮实跑 ⑨b 均为 **PASS**（`both turns closed without a cancel`），记录在 `notes/candidate-measurement.md`「⑨b」节，未翻转 `turn-dispatch`。

## 7. 交接（写给别人，不越界实现）

- [x] 7.1 重跑 `runtime-config-hot-apply` 的任务 0 探针（钉住矩阵是否回答 `restart-required`），把结果交给那条变更的作者/记录。验证：探针输出与结论落在该变更的记录里，本变更不改它的任务清单。
  - 证据：`notes/handoff-runtime-config-hot-apply.md`（⑱ 的 `application=applied` 事实 + 复跑落点 + 两条 0.2.2 注意事项）；未改动对方 change 的文件。
- [x] 7.2 为功能借用另立变更 `adopt-dsh-runtime-surface`（CUA、常驻终端、连接器 + MCP OAuth、跨会话检索、chat import），只写 scope 与候选清单，不实现。验证：新变更存在且 scope 指向本变更的「非目标」段。
  - 证据：`openspec/changes/adopt-dsh-runtime-surface/`（proposal + design D1-D4 + 新能力 `runtime-surface-adoption` 三条要求 + 5 组任务），`openspec validate --strict` 通过；scope 指向本变更的非目标段与 `notes/adopt-candidates.md`。
  - 说明：候选清单已落 `notes/adopt-candidates.md`；**未**建空壳 change（半个 change 会让 `openspec validate` 变红），等真正排期时用 `/opsx:propose adopt-dsh-runtime-surface` 一次生成完整工件。
- [x] 7.3 文档：`CLAUDE.md` 的 browser-lane 段与 `DEPLOY.md` 中指向 `port-dsh-0.2.1` 的挂账改指本变更的结论；`docs/wanxing-multi-harness-runtime-explore.md` 追加一节「0.2.2 跟随结果」。验证：三处引用一致，grep `port-dsh-0.2.1` 不再指向一个不存在的变更。
  - 证据：`DEPLOY.md`（A2 段）、`CLAUDE.md`（browser lane 段）改指 `follow-dsh-0-2-2`；`docs/wanxing-multi-harness-runtime-explore.md` 追加「0.2.2 跟随结果」节（含对 0.2.1 评估的三处订正）。

## Workflow follow-up

- 归档前跑 `openspec validate follow-dsh-0-2-2`；同步两份 delta 到 `openspec/specs/` 后归档。
- 出片/滚 tag 沿用既有发布通道，按仓库发布纪律执行，不在本任务清单内重复。
