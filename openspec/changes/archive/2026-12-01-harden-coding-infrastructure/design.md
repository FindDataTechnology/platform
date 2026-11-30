# Design: harden-coding-infrastructure

## Context

动机见 `proposal.md`。基线（已建、在跑，不重造）：
- `fd-infra-deploy/tools/check_worktree_hygiene.py`（36KB）：卫生链第 16 项，做 LIVE/DEAD/越界分类、回收、生成物造脏过滤（`graphify-out/` 等）。**盲区：无 stale-checkout 感知。**
- `fd_hygiene_check.sh`：卫生链总入口，第 16 项调上述脚本。
- `test-process-hygiene`（进程泄漏）、`release-line-hygiene`（推送 lint）——不重叠。
- 本机 8GB 禁全量 build/test（既定约束）。

## Goals / Non-Goals

**Goals**
- 用最小改动补三个洞，全部挂在**既有**卫生链上（不新建体系）。
- 今天四类事故（提交错基 / 幻影误判 / mock 骗过 / 越界树）各对应一条可机检的闸或判据。

**Non-Goals**
- 不重写 worktree 分类/回收逻辑。
- 不要求全仓真跑（8GB 跑不动）。
- 不改既有 DEAD 回收语义。

## Decisions

### D1. stale-checkout 甄别 = 逐文件 hash 对远端（补进现有 is_dirty）

现有 `is_dirty(path)` 返回 (脏, 真改动数, 被过滤条数)。扩为：对每个 `git status` 改动文件，比 `git hash-object <f>` 与 `<tracked-remote-branch>:<f>`；相等 = 幻影，从"真改动"里剔除、单独计 `phantom` 数。理由：今天 52% 幻影，现有工具把它全算脏，导致"该回收的树被误当活"、主 checkout 幻影被当"有改动"。**只加一层过滤，不动分类骨架。**

### D2. 主 checkout 禁提交 = 提交前置闸，不靠人记

在主 checkout（`main` 根检出）提交前：若 `origin/main..HEAD` 非空 **或** 存在非幻影工作树改动 → 拒绝并提示开 worktree。实现为 git `pre-commit`/提交包装或卫生项，挂进既有 hook 安装器（`install_hygiene_hooks.sh` 已存在）。理由：今天两次错基都因"在主 checkout 上提交"；记忆里协定第 4 条只是建议，升成闸。
- 备选：只在 CI 拦（慢、已推出去）；只在文档写（人忘）——否。

### D3. 真跑闸 = 改动面判定，不做全量

"必须真跑"的判定按改动面：碰 descriptor 组合 / 服务启动 / 协议适配 / 数据落盘 → 要求真跑路径；纯函数/解析 → 既有单测足够。落地为**验证说明模板 + review 判据**，不是强制全仓跑测试。理由：8GB 硬约束；今天 mock 骗过的是"跨边界装配"这一类，正为该类设义务即可。
- 判据写进 spec 的 scenarios（"纯函数不被强制真跑" 已列）。

### D4. fd-workspace 纳卫生链 = 加一个卫生项，调 `fd-workspace doctor`

今天建的共享工作区能力（盘/认领/网关）现无任何机检。加卫生项调 `fd-workspace --root <ws> doctor`（已有子命令，0.8.0），证明盘可用、认领清、配置在。理由：建了不检=漂移无人知。

## Risks / Trade-offs

- **hash-object 对远端在大仓慢** → 只对"git status 报改动的文件"做（不是全树），且卫生链本就有 240s 超时；可接受。
- **主 checkout 闸误拦合理的紧急直改** → 提供 `SKIP_MAINCHECKOUT=1` 逃生口（带理由），与既有 `SKIP_LINT_HOOK=1` 同风格。
- **真跑判定"谁说了算"** → 写成 review 判据（改动面清单），不自动强制，避免假阳性卡住纯逻辑改动。
- **越界树太多（100+）** → 本次只保证"上报+可回收"，不一次性清空（留给运维按窗口回收，尊重"动别人在途树"风险）。

## Migration Plan

1. 改 `check_worktree_hygiene.py`：`is_dirty` 加 hash 甄别 + phantom 计数；报告单列幻影。
2. 加主 checkout 提交闸（hook 安装器 + 卫生项）。
3. 写验证真实性模板（review 判据），不强制全仓。
4. 加卫生项调 `fd-workspace doctor`。
回滚：三项都是增量（新过滤 / 新钩子 / 新卫生项），去掉即回旧行为。

## Open Questions

- 主 checkout 闸放 `pre-commit`（本地）还是卫生链定时（事后）？——本地钩子拦截更即时但需每人装；定时更省事但事后。落地时定（不影响 spec 行为）。