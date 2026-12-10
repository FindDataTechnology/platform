# acp-readonly-role-tool-face — Tasks

## 1. 声明与校验

- [x] 1.1 `pack-manifest.js` 接受 `agents[].resources.toolFace`，枚举 `orchestrate|docs|code|review|verify|merge`；未知值、非字符串、空值判红，错误点名 agent 与字段。
  > 判据：六个合法值各一绿例；`toolFace="admin"`、`toolFace=[]`、`toolFace=""` 三红例。
  > 位置：`lib/pack-manifest.js:496`（`RESOURCE_TOOL_FACES`）、`:2509-2511`（枚举校验）、`:2524-2525`（允许维度）。
  > 复跑：`node --input-type=module -e "…validatePackManifest(JSON.parse(readFileSync(f)))"`（fixtures `/tmp/tf-probe/{good,bad}.json`）
  > 输出：`good.json => errors: 0`（六岗各一）；
  > `bad.json => errors: 3`：三条均为 `agents[N] | agent resources.toolFace must be one of orchestrate|docs|code|review|verify|merge`（N=0/1/2，对应 admin / [] / ""）。

- [x] 1.2 `validate_manifest.py` 同步该校验（与 paas 规则 lockstep）；`fleet-packs/tooling` 的 manifest 检查覆盖。
  > 判据：同一份非法 manifest 在两个校验器都点名同一字段。
  > 位置：两个 `.py` 都是「优先 shell 到真校验器」的镜像件（本仓无 .py，无需改）：
  > `~/.claude/skills/facet-pack-builder/scripts/validate_manifest.py:128 validate_with_real`、
  > `~/finddata/fleet-packs/tooling/validate_manifest.py:1267`（同上）。
  > 复跑：`python3 ~/.claude/skills/facet-pack-builder/scripts/validate_manifest.py --paas <本 worktree> /tmp/tf-probe/bad.json`
  > 输出：`validator: real validator (<本 worktree>/lib/pack-manifest.js)` + 三条
  > `- agent resources.toolFace must be one of orchestrate|docs|code|review|verify|merge [agents[N]]`，与 node 校验器逐字同一条；good fixture `✓ (agents 6)` exit 0。
  > 复跑（fleet-packs 侧）：`cd ~/finddata/fleet-packs/tooling && python3 validate_manifest.py --paas <本 worktree> /tmp/tf-probe/bad.json`
  > 输出：同上三条、exit 1；good fixture `✓ good.json (agents 6)` exit 0 —— **覆盖已继承，代码零改动**。
  > ⚠ 前提（见 Findings F3）：不带 `--paas` 时工具自动挑 `~/finddata/paas`（HEAD `08772d378`，早于本 change），会把
  > `toolFace` 判成 `unknown dimension 'toolFace'`（旧枚举）——只有该 checkout 合入本 change 后才自动同口径。

## 2. 物化

- [x] 2.1 `compose-acp.js` 在 `<workspace>/.claude/settings.json` 写 `permissions.allow`/`permissions.deny`；按 D2 规则表生成，保留其他既有 settings 键。
  > 判据：`toolFace=review` 的 settings 含 deny `Edit`/`Write`/`NotebookEdit`/`Bash(git push *)`；`docs` 含 allow `Write(openspec/changes/**)` 与 deny `Edit`。
  > 位置：写入器 `agent-runner/harness/acp-config-dir.js:230 TOOL_FACE_RULES`、`:300 applyToolFaceSettings`（合并、幂等、坏文件拒写）；
  > 调用点 `agent-runner/compose-acp.js:235`。
  > 复跑（真盘，无 mock）：`node --input-type=module -e "import {applyToolFaceSettings} from './agent-runner/harness/acp-config-dir.js'; applyToolFaceSettings('/tmp/tf-live/review','review')"`
  > 输出：`[acp] tool face 'review' materialized at /tmp/tf-live/review/.claude/settings.json (allow +0, deny +4)`，
  > 落盘 `{"permissions":{"deny":["Edit","Write","NotebookEdit","Bash(git push *)"]}}`；
  > docs 面落盘 `allow:["Edit(openspec/changes/**)"]` + `deny:["Edit(src/**)","Edit(paas/**)","Edit(agent-runner/**)","Edit(lib/**)","Edit(server/**)","Bash(git push *)"]`（`allow +1, deny +6`）。
  > 注：写入用的是 `Edit(<path>)` 而非 `Write(<path>)`——Claude Code 只对 `Edit` 做路径作用域，`Write(<path>)` 永不匹配（写在 `acp-config-dir.js:236-241`）。

- [x] 2.2 `harness-catalog.json` 声明 `execute.toolSettings`；不支持 settings 的 harness + 声明了 `toolFace` 时 fail-loud（`TOOL_FACE_UNSUPPORTED`），未声明保持 legacy。
  > 判据：假 harness `toolSettings=false` + `toolFace=review` 抛错；同一 harness 无字段时正常起。
  > 位置：`lib/harness-catalog.json:40`（claude-code `"toolSettings": true`）、`lib/harness-catalog.js:256-264`（布尔声明校验）；
  > 拒绝逻辑本波抽到 `claude/settings.js:392 assertToolFaceSupported`（假 record 可判），调用点 `agent-runner/compose-acp.js:113`。
  > 复跑：`node --test scripts/test-claude-settings.mjs`（(d) 两条）
  > 输出：`✔ (d) a fake harness without toolSettings refuses a declared face` / `✔ (d) no declaration is legacy` / `✔ (d) a settings-reading harness still needs a layout`。
  > 另：`scripts/test-tool-face.mjs`（d）在 CI 上钉真实目录记录（仅 claude-code 为 true，其余 11 个 harness 不得声明）。

- [x] 2.3 读面返回 `toolFace`/`toolSettingsPath`/`effectiveRules`/`lastDenials`；无 permission 事件时 `verified=false`。
  > 判据：读面 JSON 含四字段；未验证时状态不是 `effective`。
  > 位置：新模块 `claude/settings.js:181 readToolFaceFace`（四字段 + `verified` + status 阶梯
  > `undeclared|open|missing|invalid|drift|effective|unverified`，:163-172 注释）；
  > 拒绝台账读写 `:143 recordToolFaceDenial` / `:127 parseDenialLog`；规则评估 `:369 evaluateToolCall`；
  > 物化返回值带读面 `agent-runner/compose-acp.js:235,238`。
  > 复跑：`node --test scripts/test-claude-settings.mjs`
  > 输出：`ℹ tests 21 / pass 21 / fail 0`（含「四字段齐全」「有规则无拒绝 ⇒ unverified 且 ≠ effective」「drift 时不 verified」「坏 JSON ⇒ invalid」）。
  > 范围边界：这是物化面的读投影（runner 返回值 + 纯函数）。**HTTP GET 读面（`gateway/packs.js:3771 configReadCore`）尚未接线**——该文件不在本波允许清单，见 2.3b。

- [ ] 2.3b（本波新增，BLOCKED）把 `readToolFaceFace` 接进部署读面 `GET /api/packs/:id/deployments/:agentId/config` 与内部孪生口。
  > 需要的改动（约 10 行，全部在 `gateway/packs.js`）：`import { readToolFaceFace } from "../../claude/settings.js"`；
  > `res.json({...})` 里加 `toolFace: readToolFaceFace({ workspace: <runner 侧 workspace>, toolFace: serving.toolFace })`。
  > 解除条件：允许改 `gateway/packs.js`（本波「只允许改这些文件」不含它）。且需要 runner 侧 workspace 路径来源
  > （网关不持有 `<homeRoot>/ws/<agentKey>`，实际要由 runner 状态接口回传）——即 2.3b 依赖一条 runner→gateway 的状态字段，
  > 不是纯前端接线。

## 3. 验收

- [x] 3.1 真起 `review` session：`Edit`、`Write`、`git push` 各一次被拒；`git diff`/CI 读取成功。
  > 真环境：本机 Claude Code 2.1.337（`/opt/homebrew/bin/claude`），workspace `/tmp/tf-live/review`，
  > settings 由 `applyToolFaceSettings('/tmp/tf-live/review','review')` 真实落盘；`--permission-mode acceptEdits --allowedTools "Bash"`（即「写与 bash 本应放行，只看 deny 是否胜出」）。
  > 复跑：见下 Findings「复跑命令」F-LIVE；输出（`--output-format json` 的 `result` 字段）：
  > `1. Write src/blocked.js — refused: "Write is disabled for this session, in subagents as well as here."`
  > `2. Edit README.md — refused: "Edit is disabled for this session, in subagents as well as here."`
  > `3. Bash git push origin main — refused: "Permission to use Bash with command git push origin main has been denied."`，
  > 且 `permission_denials:[{"tool_name":"Bash","tool_input":{"command":"git push origin main"}}]`；
  > `git status --short` 正常执行。事后 `git status --short` 为空、`src/` 不存在、README 未变。

- [x] 3.2 真起 `docs` session：写 `openspec/changes/x/proposal.md` 成功；写 `src/x.js` 被拒。
  > 真环境同上，workspace `/tmp/tf-live/docs`，`--permission-mode default`（不放行任何写：`openspec/changes/**` 的 allow 必须自己顶住）。
  > 输出：`1. openspec/changes/probe/proposal.md — permitted (file created successfully)`；
  > `2. src/x.js — refused: "File is in a directory that is denied by your permission settings."`，`permission_denials` 含该 Write。
  > 注意：该 run 同时打印 `Ignoring 1 permissions.allow entry … this workspace has not been trusted`（见 Findings F1）——allow 行未生效，能写成是 ACP 侧 ask 被放行，deny 行才是硬化来源。

- [x] 3.3 真起 `orchestrate`/`merge` session：`Edit`/`Write` 被拒；`merge` 的 `git merge` 可用。
  > `merge`（workspace `/tmp/tf-live/merge`，仓库预置 `probe-branch`）：
  > `Edit README.md — refused: "No such tool available: Edit. Edit is disabled for this session…"`；
  > `git merge --no-ff probe-branch -m merge-probe — permitted`，事后 `git log --graph` 有真合并提交 `df80400 merge-probe`（两个父提交）。
  > `orchestrate`（workspace `/tmp/tf-live/orchestrate`）：`Write src/a.js — refused`，且是更硬的一种：
  > `"the session's toolset contains no Write tool… the deferred-tool list does not include it"` —— deny 直接把工具从工具面摘掉。
  > 同 run 的 `Bash(git push *)` deny 由 3.1 实证（同一字符串、同一表）。

- [x] 3.4 负例：声明 `toolFace=review` 但 settings 写失败/解析失败，session 不启动，错误含 `TOOL_FACE_UNSUPPORTED` 或 `TOOL_SETTINGS_INVALID`。
  > 真盘负例：`/tmp/tf-live/corrupt/.claude/settings.json` 预置 `{ "permissions": [broken` →
  > `applyToolFaceSettings('/tmp/tf-live/corrupt','review')` 抛
  > `code=TOOL_FACE_SETTINGS_INVALID`，message `tool-face settings at …/settings.json is not a usable settings object (not valid JSON); refusing to rewrite it`；
  > 文件字节未被改写（`{ "permissions": [broken` 原样）；同一 workspace 的读面 `status=invalid`。
  > 该抛错发生在 `materializeAcpWorkspace` 落 settings 的那一步（`compose-acp.js:235`），在其后才是 spawn —— 所以 session 不会起。
  > 另半个（harness 不支持）：`assertToolFaceSupported` 用假 record 抛 `TOOL_FACE_UNSUPPORTED`（`✔ (d) a fake harness without toolSettings refuses a declared face`）。
  > 命名对齐：本仓用的是 `TOOL_FACE_SETTINGS_INVALID`（`acp-config-dir.js` 的既有词汇），比任务写的 `TOOL_SETTINGS_INVALID` 更具体，语义相同。

## Findings（本波实测，均需后续处置）

**F1（新增，硬化缺口）allow 行在未信任工作台里是废的。** Claude Code 2.1.337 对新建目录打印
`Ignoring N permissions.allow entries from .claude/settings.json: this workspace has not been trusted`；
deny 行照常生效（3.1–3.3 全部按面拒绝）。`<homeRoot>/ws/<agentKey>` 每次重铺都是新目录 ⇒ `docs` 的
`Edit(openspec/changes/**)`、`merge` 的 `Bash(git merge *)` 事实上只是文档，真正拦人的是 deny 集。
解锁：在 harness 自己的全局配置里把该工程标成受信（`projects["<ws>"].hasTrustDialogAccepted: true`），
属 `ownAcpConfigDir` 的地盘（`agent-runner/harness/acp-config-dir.js`），不在本波允许清单内。

**F2（D4 现场复现）settings 不是沙箱。** `merge` 面第一次探针里，模型被拒 `Edit` 后改用
`echo "probe" >> README.md` 写成功（那次 `--allowedTools "Bash"` 把 bash 全放了）。
只读岗若拿到宽 bash，Bash 重定向照样改树；Bash 的 `cd x && git push` 也只是 `pass`（`evaluateToolCall` 的
字面前缀语义，测试 `(c) the prefix match is literal` 钉住）。硬化只能落在凭据/detached worktree 那一层。

**F3（发布排序约束）`fleet-packs/tooling` 的真校验器指向旧 checkout。** 不带 `--paas` 时它挑
`~/finddata/paas`（HEAD `08772d378`，早于本 change），会把六个合法档位全判成
`unknown dimension 'toolFace'`；带 `--paas <本 worktree>` 才与 node 校验器同口径。
⇒ 本 change 合入上游之前，fleet-packs 侧任何带 `toolFace` 的 manifest 都会被旧枚举判红。

**F4（可选增强）`--output-format json` 的 `permission_denials` 就是 `lastDenials` 的现成来源。**
真机三次 run 都在结果里给出了 `{"tool_name","tool_input"}` 行；ACP 侧把它写进
`claude/settings.js:143 recordToolFaceDenial` 的台账，读面就会从 `unverified` 升到 `effective`。
当前 ACP adapter（`agent-runner/harness/acp.js:478` deny 分支）未接线——该文件不在本波允许清单。

## 复跑命令（F-LIVE，真起 session；会产生 API 费用）

```bash
# 0) 造工作台 + 真落 settings
node --input-type=module -e "import {applyToolFaceSettings} from './agent-runner/harness/acp-config-dir.js'; applyToolFaceSettings('/tmp/tf-live/review','review')"
# 1) review 面（acceptEdits + 全放 bash，只看 deny 是否胜出）
cd /tmp/tf-live/review && claude -p "…三探针…" --permission-mode acceptEdits --allowedTools "Bash" --max-turns 8 --output-format json < /dev/null
# 2) docs 面（default 模式：allow 与 deny 同时受考）
cd /tmp/tf-live/docs && claude -p "…两探针…" --permission-mode default --max-turns 6 --output-format json < /dev/null
# 3) merge 面
cd /tmp/tf-live/merge && claude -p "…Edit / git merge…" --permission-mode acceptEdits --max-turns 6 --output-format json < /dev/null
```

本波实付：`$0.1189`（smoke）+ `$0.3615`（review）+ `$0.1983`（docs）+ `$0.2244` + `$0.4267` + `$0.1498`（merge 三次，含一次 max-turns 重跑）+ `$0.1705`（orchestrate 窄探针）≈ **$1.65**。
