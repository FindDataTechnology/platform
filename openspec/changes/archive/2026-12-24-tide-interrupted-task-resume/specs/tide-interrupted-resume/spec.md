# tide-interrupted-resume delta

## ADDED Requirements

### Requirement: 续跑按卡判定，不是全局一刀切

重派一张卡时 SHALL 按该卡上次执行留下的痕迹决定是否 `facet chat --resume <facetSessionId>`：
台账最近 `task.session` 事件含 `facetSessionId`、上轮不是 init 期死（该轮已有轮内事件或
运行已达阈值）、且该 change 的 worktree 存在 → MUST 带 `--resume`；否则 MUST 开新会话。
`TIDE_NO_RESUME=1` SHALL 仅作显式逃生门（强制新会话）保留，launcher MUST NOT 全局导出它。

#### Scenario: 有会话锚且非 init 期死 → 接回原会话

- **WHEN** 一张卡被重派，台账最近 `task.session` 含 `facetSessionId` 且上轮有进度
- **THEN** 组出的 argv 含 `--resume <facetSessionId>`

#### Scenario: 无锚点或 init 期死 → 开新会话

- **WHEN** 卡没有 `task.session` 事件，或上次在 init 期就死
- **THEN** 组出的 argv 不含 `--resume`，并留下具名日志/事件说明原因

### Requirement: 会话锚提前落账

`facet chat` 一产出会话 id SHALL 立即写入 `task.session` 事件（不等整轮结算/settle），
使中途被杀或重启的卡也有 `facetSessionId` 可接。

#### Scenario: 轮到一半被杀仍有会话锚

- **WHEN** 一轮在产出 facetSessionId 之后、结算之前进程被杀
- **THEN** 台账已有该卡的 `task.session` 事件（含 facetSessionId）

### Requirement: 重派提示工作树残留

重派时若该 change 的 worktree 存在未提交改动（`git status --porcelain` 非空），发给 worker 的
prompt SHALL 含残留提示（先 `git diff` 看残留再接着做）；worktree 干净时 MUST NOT 出现该段；
worktree 目录缺失时 SHALL 具名重建。

#### Scenario: 脏 worktree 重派带残留提示

- **WHEN** change 的 worktree 有未提交改动，卡被重派
- **THEN** prompt 含「工作树有上轮残留，先 git diff」提示行

#### Scenario: 干净 worktree 不带残留提示

- **WHEN** change 的 worktree 干净，卡被重派
- **THEN** prompt 不含该提示行