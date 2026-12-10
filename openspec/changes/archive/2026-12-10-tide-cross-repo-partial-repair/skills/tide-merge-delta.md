# tide-merge skill delta for tide-cross-repo-partial-repair

This document specifies the additions to the `tide-merge` skill required by the `tide-cross-repo-partial-repair` change. The skills-alignment change is the landing point for these modifications.

## Required additions to tide-merge/SKILL.md

### 1. Cross-repo cleanup section (insert after "## 3. 同步远端" and before "## 4. 收尾")

```markdown
## 3.5 跨仓半落地补对（pair-repair / env-round）

跨仓 change 常见半落地：A 仓 done、B 仓因环境门（env_gated_pending）或并发阻塞卡住。合并前必须补齐，否则 gate 里是 `blocked(unpaired_cross_repo)`。

### 判读顺序（固定）：先 env-round，再 pair-repair

| 场景 | 先做什么 | 再做什么 |
|---|---|---|
| B 仓 `env_gated_pending` | `tide env-round <taskId>`（只补环境门尾巴） | `tide pair-repair <changeId>`（补对缺的仓） |
| B 仓 `blocked`（并发/其它非环境） | 直接 `tide pair-repair <changeId>` | — |
| B 仓 `blocked` 但看不出原因 | `tide show <taskId> --json` 看 `gate.envGatedPending` 有无任务 | 有→先 env-round；无→pair-repair |

### 实操步骤

1. **查配对状态**（wave 关闭后也能查，台账持久化）：
   ```bash
   tide status --json | jq '.waves[].pairing[] | select(.verdict=="blocked")'
   # 或
   tide pair-repair --status <changeId> [--wave <id>] [--json]
   ```

2. **先补环境门尾巴（如有）**：
   ```bash
   # 找到 env_gated_pending 的任务（gate.envGatedPending.taskIds 里的 id）
   tide env-round <taskId> [--wave <id>] [--dry-run] [--json]
   # 等 env-round 跑完、gate 重评为 pass
   ```

3. **再补对缺仓（pair-repair）**：
   ```bash
   tide pair-repair <changeId> [--wave <id>] [--dry-run] [--json]
   # 只会派 missing 仓；landed 仓零重跑（prompt 断言无 landed 仓工作项）
   # 跑完自动重评配对：全 landed → verdict 升 paired
   ```

4. **幂等复核**：
   - 再跑一次 `tide pair-repair <changeId>` → missing 不变、不产生重复 offer（offerTask 去重）
   - `tide pair-repair --status <changeId>` → verdict=paired、missing=[]

### 合并门槛（cross-repo 专用）

- 单边落地（`blocked(unpaired_cross_repo)`）不准合并
- 必须走完 `env-round`（如有环境门）→ `pair-repair` → `tide status --json` 显示 `paired`
- 两仓都要推远端（`git push origin <branch>`），单边推不算数

### 常见误区（反例）

| 误区 | 后果 | 正确做法 |
|---|---|---|
| 直接 `pair-repair`，没先跑 `env-round` | 环境门尾巴没补，pair-repair 跑完还是 blocked | 先 `env-round` 再 `pair-repair` |
| 只推 landed 仓、missing 仓放着 | gate 仍 blocked，change 卡在收尾 | 必须两仓都推，才算 paired |
| pair-repair 后不复核 | 以为好了其实 missing 没变 | 再跑一次 `--status` 确认 paired |
```

### 2. Update "## 1. 对账" section - add cross-repo check

After the existing deliverable check, add:

```markdown
- **跨仓 change 额外对账**：`tide pair-repair --status <changeId> --json` 确认 `verdict: "paired" / missing: []`。单边 `blocked(unpaired_cross_repo)` 直接拒合，去补对。
```

### 3. Update "## 4. 收尾" - add cross-repo validation

Before `openspec validate`, add:

```markdown
# 跨仓 change：先确认配对已 paired
tide pair-repair --status <changeId> --json   # 必须显示 "verdict": "paired", "missing": []

openspec validate <change-id> --strict
```

---

## Verification checklist for skills-alignment change

When applying this delta to `packs/tide-guide/skills/tide-merge/SKILL.md`:

- [ ] Section "3.5 跨仓半落地补对" inserted after "## 3. 同步远端"
- [ ] "## 1. 对账" updated with cross-repo check bullet
- [ ] "## 4. 收尾" updated with paired check before openspec validate
- [ ] Skill version bumped (e.g., 1.2.0 → 1.3.0)
- [ ] `openspec validate skills-alignment --strict` passes