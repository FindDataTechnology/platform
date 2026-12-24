# Design: tide-commitment-chain-write

## Context

v0 / gate 之后，链的数据形状（`tide-commitment/v0`）、落盘位置（change 目录 `commitment.json`）与准入判据（A7 硬闸）都已冻结；唯一还靠人手的是「写一条记录」：上一轮的 4 条真实链（v0、gate、元层记录、投研备忘）全是临时 node 脚本拼 JSON——`makeEvidenceId` 手算、`dec:` 编号手排、写完才跑读面。本 change 补这一刀。

## Goals / Non-Goals

**Goals**

- 用纯函数 + 一条窄 CLI 把「写一条合法记录」变成可机检动作：内容寻址、编号递增、拒绝覆盖。
- 写后立刻回报 `lintChain` 读数，坏链当场看见。

**Non-Goals**

- 不自动生成 Evidence / 自动裁决 / 自动迁状态（状态由调用方声明）。
- 不碰只读 CLI、硬闸、台账与 `--json` 键集。

## Decisions

### D1 写面也是纯函数，CLI 只做 IO 外壳

`lib/commitment-chain-write.js` 每个函数吃 `doc + input` 返回新 `doc`（不就地改入参、不读文件）。CLI 只负责参数解析、读文件、tmp+rename 原子写、写后 `lintChain`。与 v0 把判定做成纯函数同一思路：规则可单测，IO 可薄。

### D2 只追加：内容寻址幂等、判据不覆盖、编号不重用

- Evidence：`id = makeEvidenceId(content)`；文档里已有同 id → `added:false`、`doc` 原样返回（A4 幂等）。
- VerifyCondition：同 id 直接拒绝——改判据必须换 `@n` 版本号（保留历史判据）。
- Decision：编号取已有序号最大值 + 1，防止覆盖或乱序；approve 无 cites、reject 无 reason_code、revoke 无 revokes 在写前就拒。

### D3 写后不代判 ok

链的构建过程天然暂时缺环（init 后必缺 evidence / decision）。写 CLI 写入成功即 exit 0，把 `lintChain` 的 `{ok, missing, violations}` 打到 stdout；是否 ok 由读面（`--change`）与 A7 硬闸判。写面只负责两件事：不产生非法记录、让读数立刻可见。

### D4 落盘只认已存在的 change 目录

写面不创建 `openspec/changes/<id>/`（目录是 change 存在的事实来源）；`init` 不覆盖已有 `commitment.json`；`--root` / `TIDE_OPENSPEC_LOCAL_ROOT` 与 gate 的读面同一约定，夹具可测。

## Risks / Trade-offs

- 写面与内核各写一份枚举校验 → 可能漂移：由测试兜住（写面建出的链必须过 `lintChain`）。
- `set-state` 不校验状态迁移合法性（如 proposed 一步跳 landed）：v0 的 A7 只在 landed 时强制「有效 approve」；迁移流转留给后续 change。

## Migration Plan

纯增量：不改既有文件；回滚 = 删 `lib/commitment-chain-write.js`、`scripts/tide-commitment-write.mjs`、`test/tide-commitment-chain-write.test.mjs` 与本 change 目录。

## Open Questions

- 归档（`openspec archive`）时是否自动封存链、是否由 `tide` 收口自动补 Evidence：留给后续 change。
- 写面是否要 `--dry-run` 与文件锁（并发写同一条链）：当前单写者串行使用，未做。