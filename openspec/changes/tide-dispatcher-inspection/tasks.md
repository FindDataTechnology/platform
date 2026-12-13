# 任务：tide-dispatcher-inspection

> 本文件是 `tasks.yaml` 的人读投影；派发只读 `tasks.yaml`。

- [x] 1.1 调度岗巡检回合：inspect 数字 + skip 审查 + ci-only 会话数 + lane 形态 → `notes/inspection-<date>.md` — **verify**: note 存在且四段齐。验证：note `notes/inspection-2026-12-13.md` 已写，含「一、inspect 数字 / 二、skip 审查 / 三、ci-only 会话数 / 四、lane 形态」四段；命令 `node scripts/tide-inspect.mjs --json`（rc=0）、`node scripts/tide-drive.mjs --dry-run --json`（rc=0，planned=4/skipped=15）已复跑。
- [x] 2.1 review：四段内容对台账可复算 — **verify**: notes/2026-12-12-review.md 含「判据」。验证：note `notes/2026-12-12-review.md` 已写，含「判据」四段（inspect 数字 / skip 审查 / ci-only 会话数 / lane 形态），每条对台账可复算；命令 `openspec validate tide-dispatcher-inspection --strict`（rc=0, valid）
- [x] 3.1 verify：strict 复跑 — **verify**: openspec validate --strict。验证：`openspec validate tide-dispatcher-inspection --strict` rc=0，输出 `Change 'tide-dispatcher-inspection' is valid`，skip_specs 声明无 spec 级行为变更
