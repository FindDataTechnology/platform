# 改 tide 编制：四层真源与全部闸（agent 用）

`SKILL.md` 给人「改哪层、敲哪条命令、怎么判过」；这一份是四层真源全图、每道闸的错误码与最小负例、以及别的编制改动会踩的契约。

## 一、四层真源

```
fleet-packs/                                  编制仓库（正本）
├── tide/<pack>/template.json                 ← 唯一手写真源：agents[].persona/resources、skills[] 正文、fleet 成员
├── tide/<pack>/cast.json                     ← 壳字段：name/description/tags/visibility/category/i18n/notes
├── tide/<pack>/manifest.json                 ← 派生件，只由铸造器写，禁止手改
├── tooling/cast_fleet_template.py            ← 铸造器：template + cast → manifest；tide 编制铸前跑 validateTideTopology
├── tooling/check_en_coverage.py              ← en 副轨覆盖闸
└── scripts/test_tide_build_gate.py           ← 铸造闸 7 臂自测（含真铸）

paas-tide/                                    运行时仓库
├── server/tide-topology.js                   ← TIDE_PERMISSION_ROLES / TIDE_RUNTIME_PRESETS / TIDE_ROLE_TOOLS / validateTideTopology
├── lib/pack-manifest.js                      ← skills/resources/provenance/toolFace 契约与枚举（真校验器）
├── agent-runner/harness/acp-config-dir.js    ← TOOL_FACE_RULES：toolFace → .claude/settings.json permissions
└── claude/settings.js                        ← TOOL_FACE_UNSUPPORTED（harness 不读 settings 时）
```

分层记忆：

| 层 | 改什么 | 真源 |
|---|---|---|
| 1 | persona / 技能正文 / 编制成员 / 工具面声明 | `fleet-packs/tide/<pack>/template.json` |
| 2 | duty 级工具面上限、运行时车道 | `paas-tide/server/tide-topology.js` |
| 3 | skills/resources/provenance/toolFace 的契约与枚举 | `paas-tide/lib/pack-manifest.js` |
| 4 | 发布前闸 | `cast --check` / `validate_manifest.py` / `check_en_coverage.py` / `test_tide_build_gate.py` |

## 二、第 1 层：template 与铸造

```bash
python3 tooling/cast_fleet_template.py tide/<pack> --check   # 只比 template/cast 与既有 manifest
python3 tooling/cast_fleet_template.py tide/<pack>           # 真铸：写 manifest，tide 编制先跑拓扑前置闸
```

- `--check` **不跑** prevalidation；只有真铸路径跑 `validateTideTopology`。所以「改完只跑 --check」不算收口，至少要真铸一次（或跑 `scripts/test_tide_build_gate.py`，它内含真铸）。
- `drifted keys = ['skills']`：template 的 `skills[]` 与 manifest 不一致——重铸生成，不要手补 manifest。
- 负例（自证闸会红）：手改 `manifest.json` 里任一键后跑 `--check` → 该键进 `drifted keys`。

## 三、第 2 层：topology 与双处一致闸

`server/tide-topology.js` 的关键常量：

```js
TIDE_PERMISSION_ROLES = ["tide-dispatch","tide-proposer","tide-implementer",
                         "tide-reviewer","tide-verifier","tide-steward"]
TIDE_RUNTIME_PRESETS  = { conductor:[...], worker:[...], gate:[...] }   // 三车道，每岗恰好一条
TIDE_ROLE_TOOLS       = { "tide-reviewer": ["memory_query","memory_read_page"], ... }  // duty 级工具面上限
```

`validateTideTopology({rolesManifest, fleetManifest})` 对每个角色判：

1. `agents[].resources.mcpTools[server][]` 的每个叶 ⊆ pack 的 `mcpServers[].allowTools`，且 ⊆ `TIDE_ROLE_TOOLS[role]`；超出 → `TIDE_ROLE_MCP_TOOLS_WIDEN`（两条判词：`is outside the pack allowlist for '<server>'` / `exceeds its duty-level tool face`）。
2. 每个 server 的列表必须保留 `memory_query` 与 `memory_read_page`；缺 → `TIDE_ROLE_MCP_TOOLS_REQUIRED`。
3. `resources.skills` 必须含 `tide-openspec-workflow`；缺 → `TIDE_ROLE_SKILL_MISSING`。
4. 六岗 set-equal、三车道全覆盖、fleet 六成员、`orchestration.mode === "supervisor"`、0 条 `kind:"handoff"` 边。
5. 实施岗 `serving.protocol === "a2a"`，`serving.harness` 为 `claude-code` 或 `flotilla[:profile]` 且 catalog 里 execute-verified。

双处一致的最小负例（在 paas-tide 检出里跑）：

```bash
# 方向一：pack 改宽、TIDE_ROLE_TOOLS 没跟上 → TIDE_ROLE_MCP_TOOLS_WIDEN
node --input-type=module -e '
import { readFileSync } from "node:fs";
import { validateTideTopology } from "./server/tide-topology.js";
const rolesManifest = JSON.parse(readFileSync(process.env.ROLES, "utf8"));
const fleetManifest = JSON.parse(readFileSync(process.env.FLEET, "utf8"));
rolesManifest.agents.find((a) => a.id === "tide-reviewer").resources.mcpTools["fd-memory"].push("memory_write_page");
const r = validateTideTopology({ rolesManifest, fleetManifest });
console.log(r.ok, r.errors.map((e) => e.code));   // 期望 false [ "TIDE_ROLE_MCP_TOOLS_WIDEN" ]
'
# 方向二：pack 漏掉必备工具 → TIDE_ROLE_MCP_TOOLS_REQUIRED
#   把某岗 mcpTools 里的 memory_query 删掉再跑同一段（期望 REQUIRED）
```

收窄是允许的：pack 少声明一个 topology 仍允许的工具不会红（角色只是拿不到它）；红的是「宽出上限」与「丢了必备项」。

## 四、第 3 层：pack-manifest 契约

```bash
python3 ~/.agents/skills/facet-pack-builder/scripts/validate_manifest.py tide/<pack>/manifest.json
```

`validate_manifest.py` 优先 shell 到 `paas-tide/lib/pack-manifest.js`（唯一真校验器），mirror 规则只兜底。

- `skills[] = {name, description, content, files?, provenance?}`；单件 `content` ≤ 64 KiB（`maxSkillBodyChars`），整包聚合 ≤ 6 MiB（`maxSkillPackChars`）。
- `skills[].provenance`：`{kind, origin, revision, license, license_text?, license_file?}`，`kind ∈ inline|vendor|external`。
  - `inline`：没有上游，**不得**带 `origin/revision/license*`（带了报 `skill_provenance_inline_has_upstream`）。
  - `vendor` / `external`：`origin` 必须 http(s)；`revision` 必须是完整 40 位 commit 或版本形 tag（分支名 → `skill_provenance_revision_moving`，短 sha → `skill_provenance_revision_short`）；`license` 必须 SPDX id；`NOASSERTION` 必须带 `license_text` 或 `license_file`。
  - 文件里带 SPDX 头而 `provenance.license` 不同 → `skill_provenance_header_mismatch`；上游头被剥掉 → `skill_provenance_header_stripped`。
- `agents[].resources` 只认 `skills | mcpServers | mcpTools | lineage | toolFace`；`resources.skills` 只能引用本 pack 声明的技能名。
- `agents[].resources.toolFace` 枚举：`RESOURCE_TOOL_FACES = ["orchestrate","docs","code","review","verify","merge"]`（`lib/pack-manifest.js:629`，校验在 `:2643`）；其它值 → `agent resources.toolFace must be one of orchestrate|docs|code|review|verify|merge`。

负例：给一个 vendor 技能写 `revision: "main"` → `skill_provenance_revision_moving`；写 `revision: "14f133a"` → `skill_provenance_revision_short`。

## 五、toolFace 六档与物化路径

`agent-runner/harness/acp-config-dir.js::TOOL_FACE_RULES`（`:228`）：

| face | allow | deny | 用途 |
|---|---|---|---|
| `orchestrate` | — | `Edit` `Write` `NotebookEdit` `Bash(git push *)` | 调度/协调岗：只读与派活 |
| `docs` | `Edit(openspec/changes/**)` | `Edit(src/**)` `Edit(paas/**)` `Edit(agent-runner/**)` `Edit(lib/**)` `Edit(server/**)` `Bash(git push *)` | 文档岗：唯一可写是 change 文件 |
| `code` | — | — | 实施岗默认面 |
| `review` | — | `Edit` `Write` `NotebookEdit` `Bash(git push *)` | 只读审阅 |
| `verify` | — | 同 `review` | 只读验证 |
| `merge` | `Bash(git merge *)` `Bash(git push *)` | `Edit` `Write` `NotebookEdit` | 收口合并，仍不写树 |

- 物化入口：`applyToolFaceSettings(workspace, toolFace)`（`acp-config-dir.js:300`）把 allow/deny **合并**进 `<workspace>/.claude/settings.json` 的 `permissions`，deny 胜过 allow；已存在的键不动，二次调用零写入。未知 face → `toolFaceRules` 抛 `TOOL_FACE_UNKNOWN`。
- harness 没有 settings 通道时由 `claude/settings.js:397` 抛 `TOOL_FACE_UNSUPPORTED`（`no_tool_settings_channel` / `no_layout`）。
- 边界：dsh 车道（非 ACP harness）对 `resources.toolFace` 没有消费点——声明了不报错也不执行；只有 ACP/claude-code 车道物化。

## 六、env-gated 任务分类标记

`scripts/tide-task-classify.mjs::classifyOpenTasks(tasksMd)` 把 `tasks.md` 的未勾任务分成 `codeable / envGated / unclassified`（另有 `isEnvGatedOnly`）。判据是**文本命中**：

- `ENV_GATED_PATTERNS`：真机、模拟器、真 runner、Maestro、体验版、GitHub 公开仓、CI 结论、CI 绿、nightly、待真实 tag、集群、独立仓、独立部署、生产存储、真 usage、真事件、断言…真数、真 dsh、真实 harness、真跑一次、在真机、线上、以 GitHub…判据、跑通一轮、真实 `claude-code-acp`、断网演练、断网 →、无壹座机器。
- `FUZZY_ENV_PATTERNS`（仍按 codeable 派，但要在卡/prompt 里点名）：待环境、环境待定、视环境、按环境(确定|决定)。

含义：写 tasks.md 时，凡判据落在这台机器之外（真机/CI/独立仓/生产存储/真 provider 往返），就用上表的词写清楚——派发侧会自动剥离成环境尾巴，不会把「做完的代码」判成 failed。

## 七、跨仓成对派发（`--repos`）

```bash
tide dispatch --changes <change-id> --repo <左仓> --cwd <隔离 worktree> \
     --repos left:<左仓路径>,right:<右仓路径>[:分支] \
     --note "右仓在 <右仓路径>；只改各自 change 点名的文件" --dry-run
```

- 每个 change 按仓扇出成子卡，子卡共享一个 `pairId`；`status --json` 的 `pairing[]` 给 `{pairId, changeId, repos, landed, missing, verdict, reason, ok, children}`。
- 一仓都没落 → `pending(no_repo_landed)`；部分落地 → `blocked(unpaired_cross_repo)`，**永不算 done**；全落 → `paired`。
- 合并要两仓都落地；单边合并会被 gate 判 `blocked`。

## 八、发布前闸的固定顺序与负例

```bash
cd fleet-packs
python3 tooling/cast_fleet_template.py tide/<pack> --check        # 1 漂移
python3 tooling/cast_fleet_template.py tide/<pack>                # 2 真铸（拓扑前置）
python3 ~/.agents/skills/facet-pack-builder/scripts/validate_manifest.py tide/<pack>/manifest.json   # 3 契约
python3 tooling/check_en_coverage.py tide/<pack>/manifest.json    # 4 en 副轨
PAAS_ROOT=<含 server/tide-topology.js 的 paas-tide 检出> python3 scripts/test_tide_build_gate.py    # 5 闸自测 7 臂
```

| 闸 | 判红输出 | 负例怎么造 |
|---|---|---|
| `cast --check` | `drifted keys = [...]` | 手改 manifest 的对应键 |
| 真铸前置 | `validateTideTopology FAIL: <CODE> ...` | 去掉某岗 `resources.mcpTools` 的 `memory_query` |
| `validate_manifest.py` | `skill_provenance_*` / `resources.toolFace must be one of ...` | vendor 写短 sha；toolFace 写 `readonly` |
| `check_en_coverage.py` | `official_en_coverage_incomplete` | 新增技能不补 `i18n.en.skills.<name>.description` |
| `test_tide_build_gate.py` | 某臂非零退出 | 向副本 template 注入一条 handoff 边 |

## 九、错误码速查

| code | 出现处 | 修法 |
|---|---|---|
| `TIDE_ROLE_MCP_TOOLS_WIDEN` | pack 工具超出 allowTools 或 `TIDE_ROLE_TOOLS` | 缩回，或两处同改并写论证 |
| `TIDE_ROLE_MCP_TOOLS_REQUIRED` | 某岗丢了必备工具 | 补回 `memory_query` / `memory_read_page` |
| `TIDE_ROLE_MCP_UNKNOWN` | `mcpTools` 引用了未声明的 server | 在 `mcpServers[]` 声明或改键名 |
| `TIDE_ROLE_SKILL_MISSING` | 岗位没引 `tide-openspec-workflow` | 补进 `resources.skills` |
| `TIDE_ROLE_COUNT` / `TIDE_ROLE_MISSING` / `TIDE_ROLE_DUPLICATE` | 六岗不齐 | 按 `TIDE_PERMISSION_ROLES` 补齐 |
| `TIDE_FLEET_HANDOFF_FORBIDDEN` | fleet 里有 handoff 边 | 删边；tide 只走 supervisor 编排 |
| `TIDE_HARNESS_NOT_DECLARED` / `TIDE_HARNESS_NOT_VERIFIED` | 实施岗 harness 不合规 | 声明 `claude-code` 或 execute-verified 的 flotilla |
| `TIDE_SKILL_MISSING` | roles pack 没内联 `tide-openspec-workflow` | 从 manifest 搬回 template 的 `skills[]` |
| `skill_provenance_revision_moving` / `_short` | vendor revision 不是不可变 pin | 换 40 位 commit / 版本形 tag |
| `official_en_coverage_incomplete` | en 副轨缺描述 | 补 `i18n.en.skills.<name>.description` |
| `TOOL_FACE_UNKNOWN` / `TOOL_FACE_UNSUPPORTED` | face 不在六档 / harness 不读 settings | 换合法 face；或换支持 settings 的 harness |

## 十、改完的收口清单

- [ ] 只改了 template/cast（派生 manifest 由铸造器写），没有手改 manifest 当发布源。
- [ ] `cast --check` 绿 + 真铸退出 0（拓扑前置无 `TIDE_*`）。
- [ ] `validate_manifest.py` 绿；`check_en_coverage.py` 绿。
- [ ] 工具面改动两仓成对提交，`test_tide_build_gate.py` 7 臂绿。
- [ ] `git status` 只有本次点名文件；并行会话的在途改动没被 `git add -A` 带走。
