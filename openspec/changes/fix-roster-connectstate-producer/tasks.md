# Tasks

> 分支 `integrate/roster-connectstate`（基于 `integrate/pack-face-roster` @ `8dbe976fc`），worktree `/Users/chengsishi/finddata/paas-connectstate`。
> 不归档、不推 main；等第二片合并后随片复验。

## 0. 红证（先红后绿）

- [x] 0.1 真机读数为空：cell `3fdc7b8e8ac03b68`（pod `platform-57d8c845d9-24z57`，pid 92 / port 46201）
      `GET /api/debug/toolRegistry` → `total=144 servers=11`、`byServer` 10 个 server 名，而 `connectState: {}`。
  - 证据：`.scratch/change-digest-2026-12-08/evidence/cm15-registry-3fdc-2026-12-08.json`（原始快照）、`cm15-registry-triage-2026-12-08.md`。
- [x] 0.2 根因：`dsh-profile-template/platform-preset-bridge.js:523` 的 `if (runtime?.name !== "@deepseek-ai/dsh-mcp-client") continue;`；
      cordis 以回调函数名注册（`@deepseek-ai/cordis/lib/index.js:1676` `name: callback.name`），恒不等于包名 ⇒ 每个 runtime 被 continue。
  - 反证：同一遍历形状在 `cordis/lib/index.js:1423` 是能拿到 `runtime.fibers` 的；`connectionStatusIn` 按 `cellsByFiber.get(fiber.ctx.fiber)` 取值（`dsh-mcp-client/lib/index.js:1269-1271`），数据本就在。

- [x] 0.3 新片 `platform:sha-8619014`（pod `platform-768c566bdf-gxh9v`，cell `1da519`:36123 / `2b043`:38795 / `3fdc`:45627）
      真机复读：`connectState` 不再是 `{}`，三 cell 一致返回 `{"error":"connectState unreadable: identify is not a function"}`
      —— 说明片上带的是本分支的改动，但露出第二个缺陷。证据：`.scratch/.../evidence/cm16-newship-connectstate-2026-12-08.{md,txt}`。

## 1. 实现

- [x] 1.1 删除按注册名过滤的那行；改由 `connectionStatusIn(fiber) === undefined` 判"不是 mcp-client"。
  - `dsh-profile-template/platform-preset-bridge.js`：新增 `static collectConnectState(registry, identify, filter)`，`#connectState` 改为 `await import` 后一行委派（`#connectState` 由 28 行降到 7 行）。
- [x] 1.3 **第二个缺陷（同一函数）**：`#connectState` 里 `import { connectionStatusIn }` 是死代码时留下的错名字——
      包只导出 `connectionStatusOf`（`dsh-mcp-client/lib/index.js:1269` 定义私有 `connectionStatusIn`，`:1421` 由 `connectionStatusOf` 转出）。
      改为 `static CONNECT_STATE_IDENTIFY_EXPORT = "connectionStatusOf"` + 调用前 `typeof === "function"` 断言（改名时报诊断，不静默读成"无连接"）。
      不删掉那行名字过滤，这个 import 永远不会被执行，缺陷也就永远不会暴露。
- [x] 1.2 默认行为不变：`filter` 子串收窄、`closeConfirmed: false` / `cleanupError` 附加字段、异常降级 `{ error: "connectState unreadable: …" }` 原样保留。

## 2. 测试

- [x] 2.1 新增 `scripts/test-preset-bridge-connectstate.mjs`（4 用例）：非包名注册条目仍出状态；非 mcp-client fiber 不误收；`failed` + `closeConfirmed:false` 可读；`filter` 与空注册表。
- [x] 2.2 `node --test scripts/test-preset-bridge-connectstate.mjs` → **4/4 pass**。
- [x] 2.3 防回归：`test-debug-tool-registry` + `test-dsh-template-closure` + `test-preset-session-bridge` → **9/9 pass**。
- [x] 2.4 `openspec validate fix-roster-connectstate-producer --strict` → valid。
- [x] 2.5 导出名钉桩：新增两例（真包仍导出 `connectionStatusOf`；该符号对未知 fiber 返回 `undefined`，collector 退化为 `{}` 不抛错）→ 单测 **6/6**，连带回归 **26/26 pass**。

## 3. 后续

- 3.1-old ~~BLOCKED（片）~~ **已删除（2026-12-08）**：该项的判据「键数 == byServer 去 (builtin)」本身是错的（被 3.1 修正为 ⊇），且其 18/8/9 是旧 pod `platform-57d8c845d9-24z57` 的已挂条数，与本轮 builtin 分母不是同一量；已由 3.1 / 3.1a 取代，不留挂起项。
- [x] 3.1 **真机绿（ship5 快照 `5a541e3f`，pod `platform-84459fd997-rfng9`）**：`evidence/verify-connectstate-cells.sh` rc=0。
      1da519 :43569 / 2b043 :37771 / 3fdc :38123，`connectState` 键数 40 / 11 / 15，覆盖全部已挂 server（21 / 10 / 9）且每条带 `state`。
      **判据修正**：键数 ⊇ 已挂数（不是 ==）——`byServer` 只数"注册出工具"的 server，`connectState` 还覆盖正在重连/已放弃的零工具 server，这正是 3fdc 上 `fd-commitment-registry` 等 6 条的可见来源。
      证据：`evidence/cm16-ship5-connectstate-live-2026-12-08.md`。
- [x] 3.1a **判据加 source 分层（防漂移）**：`evidence/verify-connectstate-cells.sh` 现按 cell 的 `profiles/platform/mcp.patch.yml` 声明算 builtin 分母，owner（pack 自装/运行时注册）单列不参与判定，输出 `builtin 到齐 x/y · owner 增量 n · 缺键 m`。ship5 实跑 rc=0：40/11/15 → 12/12·11/11·15/15，owner 28/0/0，缺键 0。注入转红两次验证 rc=1（`BUILTIN=` 塞不存在的 `wire-build-mcp`、`EXPECT=3fdc=99`）。
- [x] 3.1b 反向自证钉桩：3 个源码级断言（禁回名字过滤、禁回私有 import、采集器必须被调用）；临时注回过滤行 → 5 例转红，还原 → 9/9 绿；连带回归 29/29。分支 tip `dd5347a46`。
- [ ] 3.2 归档：等 1.5 真机复验通过、与本 change 一并归档（本轮不归档）。