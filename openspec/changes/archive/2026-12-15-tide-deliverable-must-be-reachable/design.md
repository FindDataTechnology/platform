# Design: tide-deliverable-must-be-reachable

## D1 为什么在探针而不是 collector

collector 已经是补偿者（漏收时兜底），根因在判定：「有脏文件 = 有交付」这个等式
在临时 worktree 模型下不成立。探针在源头拒绝假收敛，collector 只处理真漏收。

## D2 reachable ref 的定义

lane 分支（`drive/<slug>`）、`origin/integrate/tide`、以及本轮 dispatch 记录的
baseSha 之后的任何本地 ref。判据：`git cat-file -e <ref>:<path>` 任一命中。
未知 ref（临时未命名 worktree 的 HEAD 不算）→ 不构成可达。

## D3 与既有 gate 的关系

gate 的 file-whitelist 是事后判据；本 change 是**收敛时**的判据。两者不重叠：
一个管「改动范围」，一个管「交付是否存在」。
