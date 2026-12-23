# blueprint-authoring-skills — 第四十五轮（基线 4e18d5bc98，分支 drive/blueprint-authoring-skills）

## 结论：不是零 diff——补掉「整张 resources.mcpServers 缺省 = 保留整包」的未判面

工作树 `/Users/chengsishi/finddata/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt`，
分支 `drive/blueprint-authoring-skills`，基线 `4e18d5bc9814931f4374d20a0cbdcb72723e8c70`。
`origin/main`（`e802511098`）是 HEAD 祖先（`git merge-base --is-ancestor origin/main HEAD` → 0）。

前四十四轮把「pack 先扩」「topology 先授」「清单存在但单边编辑」三个面都判了红。
本轮实测第四面：**角色整段省略 `resources.mcpServers`** 时，`effectiveMcpTools`
（`lib/pack-manifest.js:885`：`const keep = Array.isArray(declaredMcp) ? new Set(declaredMcp) : null` →
`if (keep && !keep.has(name)) continue`）把它读成「保留整包」，而活 pack 已带第二个 server
`blueprint-author`。

## 发现（真实 pack 形状，只读副本）

```js
for (const a of r.agents) delete a.resources.mcpServers;
validateTideTopology({ rolesManifest: r, fleetManifest: fleet })
// 修前：ok = true  errors = []
// effectiveMcpTools（每岗）：{"fd-memory":[…三件],"blueprint-author":["blueprint_drafts_list"]}
```

七个岗位全部拿到蓝图叶，其中六个是 R1 明令 MUST NOT 的非提案岗。这正是
`criterion-must-fire-on-real-data` 的形态：判据缺一面，真实数据上触发不了。

## 处置

- `server/tide-topology.js`：逐岗校验原 `if (keptServers) { … }` 拆成
  `if (keptServers === null) { …按 server 判 WIDEN… } else if (keptServers) { …原两向… }`。
  「缺省」不再等于「没问题」，每个未被 `mcpTools` 收窄的 server 按 WIDEN 记账。
- `server/tide-topology.test.js`：新增
  `red: an absent resources.mcpServers list must not inherit the whole pack`（`skip: PACK_SKIP`）。
  先断言运行时 `effectiveMcpTools(r, reviewer)["blueprint-author"] === ["blueprint_drafts_list"]`，
  再断言 `validateTideTopology` 判 `TIDE_ROLE_MCP_TOOLS_WIDEN` 且点名 `tide-reviewer` + `blueprint-author`。
- `openspec/changes/blueprint-authoring-skills/specs/blueprint-authoring-skills/spec.md`：
  R1 正文加「禁令在生效面上成立」，R1 新增 S3「省略 server 清单不得按整包默认放行」；
  R2 正文补「省略该字段 = 保留整包，按 WIDEN 判」，R2 新增同名 Scenario（正文压到 500 字以内，
  strict 的 `Requirement text is very long` 警告已消）。
- `notes/probe-scenarios.mjs`：新增 `R1S3`，同时断言运行时物化结果与判红签名。

### 第一版补丁的假红（已撤回，留档）

第一版还多判了一条「清单缺省 → 该 server 即使已在 `mcpTools` 收窄也按整包下发」。
套件里新加的运行时断言立刻推翻它：清单缺省时 `effectiveMcpTools` 仍与角色 `mcpTools` **求交**
（`lib/pack-manifest.js:891-893`），已收窄的 server 保持收窄，只有**未出现在 `mcpTools` 的 server**
才按整包下发。我据此撤回该分支，并把「清单全缺省但每个 server 都在 `mcpTools` 出现」写成
套件与探针的**反向对照**（不得判 widen），spec 的两个 Scenario 也同步精确到「未在 mcpTools 收窄的
那一个 server」。这是 `criterion-must-fire-on-real-data` 的双向用法：新判据既要能红，也不能在真实
合法形状上假红。

## 复跑（真实输出）

| 判据 | 命令 | 输出 |
|---|---|---|
| strict | `openspec validate blueprint-authoring-skills --strict` | `Change 'blueprint-authoring-skills' is valid` / `RC=0` |
| 新用例 | `node --test --test-name-pattern="absent resources.mcpServers" server/tide-topology.test.js` | `tests 1 / pass 1 / fail 0` |
| 聚焦判据 | `node --test --test-name-pattern="proposer's blueprint face\|blueprint_drafts_list\|server-scoped duty\|memory duty is pinned\|server list and mcpTools\|absent resources.mcpServers" server/tide-topology.test.js` | `tests 7 / pass 7 / fail 0` |
| 探针 | `node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` | `scenarios=8 pass=8 fail=0` / `RC=0` |
| 活 pack 不变 | `validateTideTopology({rolesManifest: 活 pack, fleetManifest})` | `ok = true errors = 0 []` |
| full 单文件 | `node --test server/tide-topology.test.js` | `tests 31 / pass 30 / fail 1`（唯一红 = R6 别簇） |
| 车道闸 | `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` / `RC=0` |

## 红对照（`criterion-must-fire-on-real-data`）

`cp` 备份 `server/tide-topology.js`（`/tmp/tide-topology.bp-round45.js`）后把新分支改回原形
（`if (keptServers === null)` → `if (false)`，下一分支回到 `else if (keptServers)`）：

```
node --test --test-name-pattern="absent resources.mcpServers" server/tide-topology.test.js
✖ red: an absent resources.mcpServers list must not inherit the whole pack
  AssertionError: an absent server list must not pass — the whole pack would materialize
  true !== false
ℹ tests 1 / pass 0 / fail 1
```

`cp` 还原后 `cmp` 一致（`RESTORED_IDENTICAL`），同命令回 `pass 1`，探针回 `8/8`。

## 未做

- 3.2 BLOCKED(needs-environment)：五步真机链要活舰队运行时（`fleet_draft` / `fleet_turns_read` /
  `propose_action` 与 owner 批准面），本机 8GB 无在跑会话；不伪造证据。
- 3.3 归档归主理人（合并后、先备份 `openspec/specs`）。
- 未提交（本轮规则，由 Tide 门结算；`.facet-acp-sessions.json` 脏但非本轮改动，未触碰）。
- R6（reviewer skills 3→4 含 `tide-norm-carrier`）仍属 `add-tide-norm-injection`，本簇不翻。
