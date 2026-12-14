# Tasks — harden-auditor-runtime-face

> 顺序有依赖：1 是单一真源（后面两处接线都从它取），2/3 是两条独立接线，4 是真机判据。
> 每条的"验证"写在描述里，不另立只做验证的任务（4 例外，它跨接线）。

## 1. 单一真源：审计官面

- [x] 1.1 在 `lib/auditor-tool-face.js` 新增导出 `AUDITOR_TOOL_FACE`（`{ server: [tool…] }`），并让
      `AUDITOR_ALLOWED_TOOLS` 变成它的摊平并集（不再手写第二份清单）。
      面：`fleet` → `["report_status","decision_queue","auditor_submit_verdict"]`、
      `fleet-architect` → `["fleet_list","fleet_spec_read","fleet_turns_read"]`、
      `fd-memory` → `["memory_query","memory_recent","memory_overview"]`。
      **`report_status` 是必须项，不是可选项**：生产上的 `审计岗`（`m_1794586598811_p8dbq0`，评测舰队）
      有每日 cadence，其 prompt 明写「立刻 `report_status` 出三态裁决」，且已有 5 条真实报数。
      旧 `AUDITOR_ALLOWED_TOOLS` 漏了它 —— 因为这份清单从没在运行时执行过，所以没人发现。
      验证：`node --test lib/auditor-tool-face.test.js` 绿，且新断言 `AUDITOR_ALLOWED_TOOLS`
      === `Object.values(AUDITOR_TOOL_FACE).flat()` 去重后的集合。

- [x] 1.1b 在役覆盖断言（防"收窄把在职岗位打死"）：测试文件里固化一个**在役审计岗的必需工具集**
      （`report_status`、`fleet_list`、`fleet_turns_read`、`auditor_submit_verdict`），断言它 ⊆ 面。
      这条的来由：设计初期我把 `report_status` 漏在面外，若照原样上线会直接打断一个正在跑的生产岗位。
      验证：从面里删掉 `report_status` 时该测试变红。

- [x] 1.2 扩 `lib/auditor-tool-face.test.js`：面里每个工具的**服务器归属**必须与
      `scripts/test-auditor-tool-mounting.mjs` 扫出的挂载点一致（防"工具名挪了服务器"的静默失效）。
      验证：该测试文件里有一条断言会在把 `fleet_turns_read` 挪到 `fleet` 下时变红。

- [x] 1.3 在 `lib/auditor-tool-face.js` 加导出 `auditorFaceForRoster(presetId)` 的判定辅助：
      给定 roster preset id，返回面或 `null`（本期实现可为恒返回面，但接口存在，使 2 与 3 共用一处）。
      验证：单测覆盖"传空 id 返回 null"。

## 2. 接缝一：member patch 的服务器级收窄

- [x] 2.1 `server.js` 的 `composeMemberMcpPatch`（约 1934 行）在现有 `faceForPreset` 计算之后加分支：
      `identity` 命中的成员 `targetKind === "auditor"` 时，把 `faceForPreset` 换成
      `() => AUDITOR_TOOL_FACE`。非审计官保持原 packs 派生函数不动。
      验证：单测用桩 fleet DB 断言——auditor 成员走面、普通成员走 packs 派生；两条断言必须在同一测试文件。

- [x] 2.2 审计官成员查库失败/成员不存在时回落 `null`（=不 trim）并打一行日志，不抛错。
      验证：单测模拟 `getMember` 抛错，断言返回 `null` 且日志被调用（用注入的 logger 或 spy）。

## 3. 接缝二：tool-filter 的 byPreset 条目

- [x] 3.1 `dsh-profile.js::writeMcpPatch` 接受新选项 `auditorFaces`（`{ [rosterPresetId]: face }`），
      与 `packPersonaToolFaces()` 的 `byPreset` 合并后写 `tool-filter.json`
      （形状与现有 `{ mcpTools, byPreset }` 一致：`byPreset[id] = { mcpTools: face }`）。
      未传或为空时文档与今天逐字节一致。
      验证：单测——传空 `auditorFaces` 时产出的 JSON 与不传时的产出字符串相等。

- [x] 3.2 `server.js` 在写 profile 的调用点算出 `auditorFaces`：遍历活跃舰队成员，
      `targetKind === "auditor"` 的取 `rosterPresetId(targetId)` 为键，值取 `AUDITOR_TOOL_FACE`。
      验证：单测喂两个舰队（一个含审计官、一个不含），断言只产出审计官那一条。

- [x] 3.3 `dsh-profile-template/platform-tool-scope.js` 无需改动，但补一条断言测试：
      `readMcpToolFilterFor("<审计官 preset>")` 在文档缺该 preset 条目时**回落到整机 map** 的
      行为被显式钉住（本能力的兜底靠 2 的服务器级 trim，不靠这条回落）。
      验证：`node --test` 该文件的用例绿，且测试名里写明"缺条目回落整机"。

## 4. 判据与回归

- [x] 4.1 端到端断言（离线，不需真机）：构造一个含审计官成员的最小 fleet 桩 + 已装 pack 桩，
      跑一次组合，断言产出的 member patch 的 `serverName` 集合 === `Object.keys(AUDITOR_TOOL_FACE)`，
      且 `tool-filter.json` 的 `byPreset[审计官]` === `AUDITOR_TOOL_FACE`。
      验证：新增 `scripts/test-auditor-runtime-face.mjs`，`node --test` 绿。

- [x] 4.2 反向断言：同一夹具里加一个普通定制预设成员，断言其 patch 与
      "引入本能力前"的产出逐字节相同（用现有 `e2e/focus-overlay.spec.js` 里的期望形状做参照）。
      验证：该测试在把 2.1 的分支改成"对所有成员生效"时变红。

- [x] 4.3 全量回归：`node --test lib/auditor-tool-face.test.js scripts/test-auditor-tool-mounting.mjs scripts/test-auditor-runtime-face.mjs`
      + 既有 `scripts/test-personal-auditor.mjs`、`scripts/test-auditor-tool-mounting.mjs` 全绿。
      验证：命令退出码 0。

- [ ] 4.4 真机判据（镜像滚动后执行，判据写进本 change 的 tasks 备注）：在生产某 cell 取审计官
      member patch，`grep -c serverName` 必须等于面里的服务器数（3），且 filter 文档里有该 preset 条；
      再让审计官做一次工具面自检，输出里 MUST 不含 `cron_create`/`pack_publish`/`delegate_task`/
      `submit_proposal`/`memory_write_page`。
      验证：两份输出贴进 tasks（一条计数、一条自检清单）。

## 5. 收尾

- [x] 5.1 `openspec validate harden-auditor-runtime-face --strict` 绿。
      验证：`Change 'harden-auditor-runtime-face' is valid`（EXIT=0）。

- [x] 5.2 提交与推送 —— **改走干净 worktree**，绕开共享工作树的 5196 个他人改动。
      验证：`/private/tmp/aud-face`（从 `origin/main` d0097fda4 切）重放我的 hunk，
      14 文件 / 801 行，提交 1277479e0 → `git push origin ship/auditor-runtime-face` 成功。
      另：`scripts/test-dsh-profile-self-check.mjs` 在本 change 开工前即红（`presetDir is not defined`，
      HEAD 第 3147 行同样只有引用无定义）——与本 change 无关，未修。

      **第一片（sha-17b8110）真机结论 —— 三个发现**：
      ① 探针必须在 **cell 进程环境**里跑（`PLATFORM_DATA_DIR=/data/cells/<id>/data`），
         网关进程读到的是 `/data/data/fleets.db`（空壳，0 审计官）。第一次判据是假阴性。
      ② `auditorMcpFace()` / `auditorFacesByPreset()` 在 cell 环境下**正确**：
         两个审计岗都派生出完整三服务器面，含 `decision_queue`。
      ③ 但生产未激活，且暴露真缺陷：auditor 岗**无 cadence** → 不跑回合 →
         `member-*/mcp.patch.yml` 不重组（`mg-audit` 停在 11-15，`user-preset-8` 不存在）；
         而 `writeMemberMcpPatch` 会顺带重写 filter，那条路**没传 auditorFaces** →
         工具层落回 pack 声明（缺 decision_queue）。已修（D6），第二片验证。
      佐证：手动在 pod 里跑 `writeMemberMcpPatch(faceForPreset: () => face)` →
      `trimmed 8 → 3`，带令牌时三服务器齐（fleet / fleet-architect / fd-memory）。

      **最终判据 —— 修正版（2026-11-18 13:3x，推翻 12:5x 那次）**

      ⚠️ **前一版判据有一个时间上的错误，已作废。** 12:5x 我在 `sha-85f6146` 的 pod 里读到
      `member-mg-audit/mcp.patch.yml` 含 3 个服务器，据此宣称「服务器层已验证」。复查发现：
      那个文件的 mtime 是 **03:37**，而当时 pod 是 **05:17** 才起的 —— 它是**上一个 pod 时代**
      留下的旧文件，**不是被验证的代码产出的**。且该 patch 的 `fleet` 段没有
      `FLEET_MCP_MEMBER_ID` 头，而正确实现会写 —— 直接证明它不是新代码的产物。

      **真实结论（按层分开）**：

      | 层 | 判据 | 状态 |
      |---|---|---|
      | 工具层（`tool-filter.json`） | boot 时写，文件 mtime 在 pod 启动之后 | ✅ **真验过**：两个审计岗条目均为 fleet / fleet-architect / fd-memory，含 `decision_queue`，零泄漏写面 |
      | 服务器层（`member-*/mcp.patch.yml`） | 需岗位回合触发重组 | ⚠️ **从未被验证过** |

      **为什么服务器层没验到**：`computeAuditorFaces()` 与整条 member patch 组合路径
      **只在岗位回合时执行**。两个审计岗都不跑回合：
      - `user-preset-8`：cadence = null，自 2026-11-12 零回合 ⇒ member 目录**一个 cell 都没有**
      - `mg-audit`：cadence 每天 11:37，太稀疏 ⇒ 当前 pod 内未触发，只剩上一个 pod 的旧文件

      对照：`user-deputy-*` / `if-sentinel` 等每小时 cadence 的岗位，其 member patch
      每小时都在重组（实测 mtime 连续）—— 说明这条代码路径本身可用，只是**审计岗没机会走它**。

      **这是已知盲区，不是已验证的正确行为。** 两条未被任何测试覆盖的路径：
      ① `writeMemberMcpPatch` 带 `auditorFaces` 的分支；② `memberFaceFor` 的 auditor 分支。
      单元测试覆盖了纯函数（`memberFaceFor` / `auditorFacesByPreset`），但**端到端一次没跑过**。

      **如何真正验证**（不改产品行为）：等 `mg-audit` 下一次 11:37 的自然回合，或在
      cell 进程环境里直接调一次 `writeMemberMcpPatch({ faceForPreset: () => auditorMcpFace(),
      auditorFaces: computeAuditorFaces() })` 到临时 DSH_HOME（我在修 D6 时这样做过一次，
      结果 `trimmed 8 → 3`，但那用的是 /tmp，不是生产 profile）。

      遗留处置交 pack 线：审计官是否本就该休眠，决定这条是「待触发」还是「本就无需」。

归档豁免：2026-11-19 4.4 是镜像滚动后才能在生产的 cell 里跑的真机判据，当前窗口未到。
