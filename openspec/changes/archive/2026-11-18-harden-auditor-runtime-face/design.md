## Context

See `proposal.md` — Why. The mechanism facts the design builds on (all verified against production `cell 1da519d4` and the code, 2026-11-18):

- **Two independent narrowing layers exist already.** Server-level: `trimServersToFace(insert, { allowed, keepMemory })` — `allowed` is the *server* name set derived from a face map (`serversFromFace`), and an empty set means "no narrowing" (the safety valve). Tool-level: `tool-filter.json`'s `byPreset[<roster preset>].mcpTools`, read at preset mount by `applyMcpToolRestrict(agentCtx, presetId)` and additionally enforced by the registration shadow and the call guard.
- **`writeMemberMcpPatch` takes `faceForPreset` as its own parameter** (`dsh-profile.js:1640`), so the caller decides what a preset's face is; the writer keeps no catalog knowledge. `server.js:1934` is the only production call site and currently supplies only `faceForPresetFromPacks(installedPacks, preset)`.
- **`packPersonaToolFaces()`** (`dsh-profile.js:1483`) builds `byPreset` from installed packs only — a custom preset has no entry, and `readMcpToolFilterFor` falls back to the whole-home map, which is `{}` ⇒ `null` ⇒ zero tool filtering.
- **`keepMemory: true`** is passed unconditionally to `trimServersToFace`, and `applyMemberOverrides` appends the fd-memory row when a member token exists. So server-level trimming alone can never remove the memory server — the *tool* layer is what must deny `memory_write_page`. This is why the change needs both layers, not just the server list.
- The staff fleet's auditor is `user.preset-8` (declares `["fleet","fleet-architect","fd-memory"]`, `mcp_tools = {}`). Other cells' auditors are built the same way (`inv-grade-auditor`, and templates), so the fix must not depend on any one preset row.
- **A second production auditor is already working, and it is the reason `report_status` must be on the face.** `审计岗` (`m_1794586598811_p8dbq0`, 评测舰队 `fleet_1794586598811_dd26mb`) has a daily cadence at 11:37, 10 successful turns and 5 real reports; its stored prompt says explicitly to call `report_status` with the three-state verdict after judging a turn. `AUDITOR_ALLOWED_TOOLS` never listed `report_status` — invisible for the same reason as everything else here (the list was never enforced at runtime). A face derived from that list alone would have killed a running post on roll. Hence D5.

## Goals / Non-Goals

**Goals**

- One server-side single source for the auditor's face, consumed by both narrowing layers.
- The face applies to any post marked `targetKind = auditor`, in any cell, with zero per-preset configuration.
- Non-auditor posts compose byte-for-byte as before.

**Non-Goals**

- Not resolving the `decision_queue` authorization conflict (`deputyGuard` rejects non-deputy posts even though the tool is on the auditor allowlist). The face keeps the tool; the 403 stays. That is a product decision, tracked in `add-personal-staff-fleet` 3b.2.
- Not changing custom presets' additive `keep` semantics generally.
- Not enabling `FULL_MODE_TOOL_SCOPE` (unset in production; touching it would re-scope every full-mode session).
- Not persisting a `toolFace` column on members. The face is derived at every composition, so it cannot drift from the code.

## Decisions

### D1 — The face is a static map in `lib/auditor-tool-face.js`, not a member column

**Decision.** Add `AUDITOR_TOOL_FACE` (`{ server: [tool…] }`) next to the existing `AUDITOR_ALLOWED_TOOLS`, and make `AUDITOR_ALLOWED_TOOLS` the flattened union of its values (one source, no second list to drift). Keep the existing `validateAuditorToolFace` API for save-time UX.

**Why over a stored column.** 3b.4's diagnosis was "the field never got persisted", but persisting it would only move the problem: a stored face is a snapshot that goes stale on the next platform release, and it has no writer in the member PATCH path today. Deriving it means every cell gets the fix on image roll, and there is no repair step for existing rows. It also keeps the blast radius at zero for cells with no auditor.

**Alternative considered.** Write a focus overlay (`removeMcp`) per auditor preset. Rejected: it is per-preset data, must be redone for every new auditor, and cannot express tool-level denial at all.

### D2 — Two call sites, each given its own input; the writer stays catalog-free

**Decision.**

- `server.js::composeMemberMcpPatch` — it already resolved `identity` (`{fleetId, memberId}`). Look up that member; when `targetKind === "auditor"`, hand `faceForPreset = () => AUDITOR_TOOL_FACE` (instead of the packs-derived function). Member-scoped, so a preset that is an auditor in one fleet and an ordinary post in another keeps the ordinary post's face.
- `dsh-profile.js::writeMcpPatch` — accept a new `auditorFaces` option (`{ [rosterPresetId]: face }`) and merge it into the filter document's `byPreset` alongside `packPersonaToolFaces()`. `server.js` computes it from the fleet DB (`listMembers` over active fleets → auditor members → `rosterPresetId(targetId)`), because `dsh-profile.js` deliberately keeps no fleet/catalog knowledge.

**Why the tool layer must be written even though the server layer already trims.** `keepMemory: true` keeps the fd-memory row by design, and `applyMemberOverrides` re-appends it — server trimming cannot deny `memory_write_page`. The tool layer is the only place that can.

**Why an option rather than an import.** `dsh-profile.js` is also loaded by the desktop supervisor, which has no fleet database. Passing the map in keeps the module pure and mirrors how `faceForPreset` is already injected.

### D3 — Fallback is the current behavior, and it is logged

**Decision.** Empty/unreadable face ⇒ pass `null` to the existing writers, which is exactly today's composition. Log one line naming the fallback. Never invert the failure direction into "grant everything" *silently* — the log is what makes the fallback visible.

**Why fail-open rather than fail-closed.** Fail-closed on a derivation bug would empty an auditor's tool face and make it unable to submit verdicts (its only write), turning a config error into a dead watchdog. The precedent in `faceForPreset` already documents this direction.

### D4 — Preset-scoped tool face, member-scoped server face — stated as a ceiling

**Decision.** Accept that the tool-filter entry is keyed by preset, while the server trim is keyed by member. If one preset were shared by an auditor post and an ordinary post, the ordinary post would inherit the narrow tool face. Direction of error is *narrow*, never wide, and no production cell currently shares an auditor preset.

**Alternative considered.** Making the filter session-scoped would require a per-session filter file and reader path — a new mechanism for a case that does not exist. Not worth it.

### D5 — The face is derived from the allowlist *plus* a checked-in "in-service posts" constraint

**Decision.** `AUDITOR_TOOL_FACE` is the single source, and it MUST include every tool an in-service auditor post calls each round. `report_status` is on it. A test pins a frozen set of in-service requirements (`report_status`, `fleet_list`, `fleet_turns_read`, `auditor_submit_verdict`) and asserts it is a subset of the face.

**Why not just derive from `AUDITOR_ALLOWED_TOOLS`.** That list is the historical artifact of a save-time validator nobody executed; it is provably incomplete (missing `report_status`) precisely because nothing ever ran it. Copying it wholesale would ship the same blind spot with a new enforcement mechanism behind it — the worst combination: a wrong face that now actually binds.

**Why not derive the face from each post's stored prompt / observed tool calls.** Tempting (it would be self-correcting), but it makes the security boundary a function of content a builder can edit. A post whose prompt says "call `pack_publish`" would widen its own auditor face. The boundary must be code.

**Trade-off accepted.** Adding a new auditor tool now takes two edits (the map + the in-service set if it is a per-round necessity). That is the intended friction: widening a watchdog's surface should be a deliberate act with a failing test in the way.

## Risks / Trade-offs

- **[An auditor's legitimate tool is missing from the face and it can no longer work]** → the face is a static map covered by `test-auditor-tool-mounting.mjs` (every name must exist in a server's `name: "<tool>"`), plus the new assertion that the map's union equals `AUDITOR_ALLOWED_TOOLS`. Adding a tool to the allowlist without mounting it fails the test.
- **[A written `byPreset` entry leaks to a non-auditor session of the same preset]** → D4, documented; direction is narrow-only.
- **[Composition-time DB read fails]** → D3 fallback + log; the auditor keeps today's behavior and the failure is visible, not silent.
- **[The auditor face is right but the guard still sees the whole roster]** → `applyMcpToolRestrict` narrows the roster and the register shadow drops out-of-face registrations; both read the same doc entry, so one write covers both layers.

## Migration Plan

1. Ship in the next platform image roll (no data migration, no new column).
2. Verify on one production cell: the auditor member patch's `serverName` count equals the face's server count, and the filter doc carries `byPreset[<auditor preset>]`.
3. Rollback = remove the two call-site branches (the writer's `auditorFaces` option is inert when absent), restoring byte-for-byte pre-change composition.

## Open Questions

- Whether `decision_queue` should stay on the auditor face while `deputyGuard` rejects non-deputy posts (3b.2). Deferrable: keeping it costs nothing, and removing it is a one-line change in the same map once the product decision is made.

## D6 — 两层必须同一时刻写（2026-11-18 真机暴露，原设计漏了）

**发现**：`writeMemberMcpPatch` 在组合岗位的服务器级 patch 时，会**顺带重写 filter 文档**（它内部先调 `writeMcpPatch`，再基于产出的 patch 做 trim）。原实现在这条路里只传了 `faceForPreset`，没传 `auditorFaces`。

**后果**：auditor 的 `byPreset` 条目落回 pack 声明——评测舰队 pack 写的是 `{fleet:["report_status","auditor_submit_verdict"]}`，而面里有 `decision_queue`。于是服务器层是对的（trim 到 3 个）、工具层是错的（少一个工具），两层互相打架，且各自都"成功"，没有任何报错。线上 `mg-audit` 那条旧条目就是这么来的。

**改法**：岗位回合路径也传 `auditorFaces`，且 `member` / `auditorFace` 必须提到 `try` 外（`writeMemberMcpPatch` 调用点在 try 之后）。

**为什么不重构成"单次派生"**：看起来更优雅，但会把「服务器集合」与「工具集合」两个生命周期绑死——服务器层按**成员**（member targetKind）派生，工具层按**预设**（filter 文档的键）派生，合并成一个会有意丢掉"同一预设在一个舰队当审计官、在另一个舰队当普通岗"的能力。正确的做法是**同一个面在同一时刻喂给两条写路径**，而不是把两条路径合并成一条。

**测试**：`scripts/test-auditor-runtime-face.mjs` 9/10 钉住不变量——两层必须拿到同一个面；pack 声明不得盖回 auditor 的工具层。这两条读的是合成函数而非 `server.js` 的调用字符串（后者易漂）。

**同时修正**：搬 hunk 时丢了 `fleetIdentity`（回执归属靠它）。这是既有功能，不是本 change 引入的，但同一条调用，一并补回。

### D6 后续（2026-11-18 第二片真机，两个追加缺陷）

**缺陷 2 — 闭包不可见**。`composeMemberMcpPatch` 是**模块级**的 `ctx` 赋值（boot 之后），而 `computeAuditorFaces` 被定义在 `initDshAgent` 内部。两者看似相邻（同文件），实则不同作用域 —— `initDshAgent` 在 1173 行结束，`ctx.composeMemberMcpPatch` 在 1899 行。所以岗位回合路径**根本调不到**那个函数。改为模块级 `function` 声明。

**缺陷 3 — 传自己的还是传全部**。修 D6 初版时传的是 `{ [personaPreset]: auditorFace }`（只有自己那条），且非审计官传 `undefined`。后果：**任何别的岗位**跑一回合都会把 boot 写进去的**全部** auditor 条抹掉，因为 `writeMcpPatch` 是整体重写 `byPreset`。正确语义是：每个岗位回合都传**完整的** `computeAuditorFaces()`。

**验证顺序（这次学到的）**：真机判据要**分层看**——服务器层（`member-*/mcp.patch.yml` 的 serverName 数）与工具层（`tool-filter.json` 的 byPreset 条）是两条独立的写路径，一层对不代表另一层对。第一片只有服务器层对，工具层被抹；不看两层就会误判"已生效"。

**形态测试**（`test-auditor-runtime-face.mjs` 11/12）：作用域缺陷调不到函数，只能读源码钉——`computeAuditorFaces` 必须模块级、每个 `writeMcpPatch` 调用点必须带 `auditorFaces`。
