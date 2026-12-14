# R11 失败恢复动作落地 + 剩余阻塞复核（2026-12-10，backlog wave）

> 本轮基线 `67c5e380d` / 分支 `tide/consume6`。只改本 worktree 内、change 点名的文件；未提交、未出片、未动生产 tag。

## 1. 为什么补这一块

- specs/recruitment-local-executor/spec.md「失败必须给出可执行的恢复动作」是 **ADDED Requirement**：
  执行器与云端 MUST 区分 `bridge_offline`/`device_revoked`/`tool_not_installed`/`auth_required`/
  `blocked_risk`/`rate_limited`/`lease_expired`/`unknown`/`needs_manual_review`/
  `external_apply_not_supported`，**每种失败 MUST 有用户可见文案与下一步命令**。
- design.md D10 给了这十行的页面文案与「自动重试」列；tasks.md §7 只覆盖五态结果标签（7.3），没有这一项。
- 落地前 `RecruitmentResult` 对失败只渲染 `错误码：X`，用户拿不到下一步；`resultView` 对五态以外一律「失败」。

## 2. 改了什么

| 文件 | 位置 | 内容 |
|---|---|---|
| `web/src/lib/recruitmentGate.ts` | `:93` | `FAILURE_RECOVERY`：D10 十态 → `{label, action}`，文案与下一步命令按设计表 |
| 同上 | `:136-149` | `FailureRecovery` 类型 + `failureRecovery(code)`；`autoRetry: false`；未知码返回 `null`，不编造动作 |
| `web/src/components/recruitment/RecruitmentResult.tsx` | `:30` | `const recovery = failureRecovery(errorCode)` |
| 同上 | `:40-46` | 渲染「原因 + 下一步」；`unknown` 已有核对命令块时不重复渲染 `action` |
| `web/src/lib/recruitmentGate.test.ts` | `:83` | 十态全覆盖 + 具体命令断言（`fd-recruitment-bridge run/pair`、`boss login`、`boss clean --risk-lock`、`boss me --section deliver`、`get_saved_jobs(stage="applied")`）+ 未知码 null |
| 同上 | `:120` | 不冒充成功（无「已投递」）、blocked 声明「不会绕过」、unknown 声明「不会自动重发」、不承诺自动化 |
| `web/src/lib/recruitmentPageCopy.test.ts` | `:41` | 组件渲染路径扫描（`failureRecovery(errorCode)` / `下一步：` / `recruitment-recovery`），防静默回退 |

## 3. 复跑命令与真实输出

本机默认 `node` 是 v20.20.2，不能直接跑 `.ts`（`ERR_UNKNOWN_FILE_EXTENSION`）；用 homebrew node@22（v22.23.5，自带 type stripping）：

```bash
cd /Users/chengsishi/finddata/paas-tide-consume6-wt
/opt/homebrew/opt/node@22/bin/node --test \
  web/src/lib/recruitmentGate.test.ts \
  web/src/lib/recruitmentPageCopy.test.ts \
  web/src/components/recruitment/RecruitmentApplyModal.render.test.ts \
  server/routes/recruitment.test.js
```

输出（2026-12-10）：

```
1..22
# tests 22
# pass 22
# fail 0
# duration_ms 215.723041
```

## 4. 边界（为什么没有更多改动）

- **未改 `web/src/pages/RecruitmentPage.tsx`**：它不在本 change 的落点集合内。数据面接线后需把
  intent 的 `error_code` 透传给 `<RecruitmentResult errorCode=…>`，否则恢复文案不会显示（当前组件已就绪，纯展示层）。
- **未 tick 任何 tasks.md 勾选**：本轮没有完成新的勾选项；`8.8` 保持未勾。

## 5. 剩余阻塞（复核结果）

### 5.1 §8.8 领英真实验收 — BLOCKED_EXTERNAL（不变）

- 本机无 `~/.linkedin-mcp/`、无 `FD_LINKEDIN_*`/`BOSS_*` 环境变量、无 `~/.config/fd-recruitment-bridge/`；
  缺专用个人号、公司主页/Jobs 管理员、Easy Apply 测试岗位。
- 解除条件/持有人/步骤包：沿用 `docs/TEST-ACCOUNTS.md §九 EXT-LI-8.8`（该文件不在本 worktree）、
  `notes/2026-12-07-blocked-execution-plan.md §8.8`、`notes/2026-12-08-sh3-r3-account-acceptance.md §8.8`。

### 5.2 跨仓代码缺陷 — BLOCKED_CROSS_REPO（本 worktree 不可改）

**(a) 领英适配器四个函数未定义（确定性 AttributeError）**

- 调用点：`fd-recruitment-bridge/fd_recruitment_bridge/runtime.py:172,183,190,197`
  调 `adapters.map_get_easy_apply_form` / `map_linkedin_form_outcome` /
  `build_submit_easy_apply_args` / `map_linkedin_submit_outcome`；
- 定义面：`adapters.py` 只有 `map_linkedin_preview`（`:64`）与 `map_linkedin_outcome`（`:83`）。
- 复跑（不写字节码）：

```bash
python3 -B -c "import sys;sys.path.insert(0,'/Users/chengsishi/finddata/fd-recruitment-bridge');from fd_recruitment_bridge import adapters;[print(n,hasattr(adapters,n)) for n in ['map_get_easy_apply_form','map_linkedin_form_outcome','build_submit_easy_apply_args','map_linkedin_submit_outcome','map_linkedin_preview','map_linkedin_outcome']]"
```

```
map_get_easy_apply_form False
map_linkedin_form_outcome False
build_submit_easy_apply_args False
map_linkedin_submit_outcome False
map_linkedin_preview True
map_linkedin_outcome True
```

后果：第一个领英 intent 执行即 `AttributeError`；`tests/test_linkedin_fixture_matrix.py` 只测 `map_linkedin_outcome`，所以 8 例仍绿，掩盖了这条路径。
解除：在 bridge 仓补齐四个函数（或让 runtime 改调既有 preview/outcome），并加一条真跑 `_execute_linkedin` 的 fixture 测试。

**(b) BOSS CLI 版本口径未对齐（需确认，不能断言坏）**

- 本机 `boss --version` = 0.3.5，子命令面无 `apply`（有 `greet --securityId`），`me` 无 `--section`；
- 适配器构造 `boss apply <security_id> <job_id>`（`adapters.py:135`）与 `me --section deliver`（`:166`）；
- §8.7 的真实投递走的是 `scripts/fd-boss-ui`（bridge commit `3549a9c`），不是这条 CLI 路径。
- 解除：确认被验收环境的 `boss` 版本是否含 `apply`；不含则改适配器命令面（`greet` + `applied`）并回填 §8.7 证据口径。

**(c) G2-b 已不成立（前 note 过期）**

- `fd-recruitment-mcp/fd_recruitment_mcp/server.py:524` heartbeat、`:556` result 均已存在，路由注册在 `:649,:651`；
  `notes/2026-12-08-rle-account-acceptance-entry.md` 的 G2-b 属 12-08 当时的检出，现已闭环。
