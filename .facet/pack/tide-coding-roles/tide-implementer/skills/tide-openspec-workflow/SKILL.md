---
name: tide-openspec-workflow
description: 潮汐开发舰队的 OpenSpec 操作手册：认根、立 change、写 spec delta、strict 校验、按 tasks 实施与归档。立账、实施、审核、合并任一岗位在触碰 openspec 前先读本技能。
---

# 潮汐 OpenSpec 操作手册

本技能是潮汐岗位使用 OpenSpec 的唯一操作口径。**没有本技能就不要执行 openspec 命令**；persona 里的「跑 openspec validate」只是口令，不是知识。

## 一、先认根，再动手

1. 先跑 `openspec context --json`，读 `root.path`。根不是当前目录时，所有相对路径以它为准；`root` 为 `null` 时停手，报「无 OpenSpec 根」，不要 `openspec init`。
2. 工作区根是 `/Users/chengsishi/finddata`，`openspec/` 在它下面；`openspec/`、`paas/`、`fd-wanxing/`、`fd-open-data-mcp/`、`fd-infra-deploy/` 可以各有自己的 openspec 根。**先确认你在哪个根里**，不要跨根改 change。
3. `openspec list` 看的是在途 change；`openspec list --specs` 看的是已生效能力。两者不要混。
4. 根目录不是 git 仓；`openspec/` 自己是一个仓。提交只在 `openspec/` 仓里做，不要在工作区根 `git add`。

## 二、change 的固定形状

```
openspec/changes/<change-name>/
├── .openspec.yaml          # schema: spec-driven, created: YYYY-MM-DD
├── proposal.md             # Why / What Changes / Capabilities / Impact
├── design.md               # Context / Goals / Decisions / Risks / Migration（可选但复杂变更必须）
├── tasks.md                # - [ ] 1.1 ...，每条带验证
└── specs/<capability>/spec.md   # delta，不是完整 spec
```

delta 只允许四种节：`## ADDED Requirements`、`## MODIFIED Requirements`、`## REMOVED Requirements`、`## RENAMED Requirements`。每个 Requirement 至少一个 `#### Scenario:`，`WHEN` / `THEN` 必须可执行、可判红。

## 三、MODIFIED 是整块替换，不是打补丁

`## MODIFIED Requirements` 下的 Requirement 会**替换**现有 spec 的同名块。因此：

- 必须把现有 spec 里该 Requirement 的**全部 Scenario 原名原样复制**进来，再追加新 Scenario。
- 少一个旧 Scenario，`openspec validate --strict` 会点名「omits scenario(s) the current spec still has」，archive 拒绝。
- 一个 delta 里每个操作只留一个 `## MODIFIED Requirements` 节；出现多个时只应用最后一个，等于前面的改动静默丢失。
- 改 requirement 名字用 `RENAMED`，不要直接改 `### Requirement:` 标题冒充 MODIFIED。

## 四、工作流

1. **propose**：只写 proposal / specs delta / design / tasks，不改项目代码。`openspec new change "<name>"` → `openspec status --change "<name>" --json` → 按 `instructions` 写四件套 → `openspec validate "<name>" --strict`。
2. **apply**：按 `tasks.md` 逐条做；每条做完立即勾选并在同条写「验证：命令 + 输出要点」。不要批量勾选，不要把没跑过的验证写成通过。
3. **sync**：只把 delta 合入 `openspec/specs/`，必须走 `openspec` 的 sync/archive 通道，不手改 `openspec/specs/`。
4. **archive**：`openspec validate "<name>" --strict` 通过后才归档；归档前必须备份：
   `cp -R openspec/specs /tmp/openspec-backup-$(date +%Y%m%d-%H%M%S)/`
   归档后 change 进 `openspec/changes/archive/`，不再复活。

## 五、常用命令

```bash
openspec context --json
openspec list
openspec list --specs
openspec show <capability> --type spec --json --no-scenarios
openspec show <capability> --type spec
openspec new change "<name>"
openspec status --change "<name>" --json
openspec instructions <artifact> --change "<name>" --json
openspec validate "<name>" --strict
openspec archive "<name>"
```

先 `command -v openspec` 确认二进制存在；不存在就停手报 `NOT_WIRED`，不要猜路径、不要用 `npx` 顶替、不要手写 `openspec/` 目录冒充。

## 六、各岗位怎么用

- **提案岗 / conductor**：立账前先 `openspec status` 看在途；只写 change 四件套，不实施；WIP 超限先 triage，不新开账把数字做小。
- **实施岗 / worker**：只读本 change 的 `tasks.md` 与 `specs/<cap>/spec.md`；按 tasks 改代码；不改 `openspec/specs/`，不替别人勾任务；每条完成写验证命令与输出。
- **审核岗 / reviewer**：逐条对拍 Requirement/Scenario 与最终文件内容；只认 `git diff` 与 CI，不认实施者口述；发现 delta 缺 Scenario 直接打回。
- **验证岗 / verifier**：跑 strict、跑 CI、跑真端点；`unknown` 不算 pass；证据写进台账。
- **主理人 / steward**：只合并证据齐备的 change；合并后跑 strict；归档前备份；不并行合并两批。

## 七、失败模式（看到就停）

| 现象 | 处理 |
|---|---|
| `validate --strict` rc=1，点名 `MODIFIED ... omits scenario(s)` | 把旧 Scenario 原名补回，不要删旧场景 |
| 报 `multiple ## MODIFIED Requirements` | 合并成一个节，保留全部 requirement |
| `root: null` | 停手报无根，不 `openspec init` |
| `openspec` 命令不存在 | 停手报 `NOT_WIRED`，不猜路径 |
| 有人直接改 `openspec/specs/` | 拒绝提交，走 sync/archive |
| 归档前没备份 | 先备份再归档 |
| 工作树脏且不是自己的改动 | 不提交、不 `git add -A`；只 add 自己点名的文件 |

## 八、负例

- persona 写了「跑 openspec validate --strict」但 pack `skills` 为空 ⇒ 判定「有口令无知识」，拒绝开波。
- `commands` 里写 `openspec validate` 但没确认二进制存在 ⇒ 判定未接线，不得假装跑过。
- 为了过 strict 删掉旧 Scenario ⇒ 判定破坏既有契约，打回。
- 把 change 的 `specs/` delta 直接拷进 `openspec/specs/` ⇒ 判定绕过 archive，打回。
