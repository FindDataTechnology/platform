## Why

`add-personal-staff-fleet` 把五岗立起来了，但「书记知道项目最新进度」这件事是空的：永忆里只有**团队自己回合**的历史，
项目进度在三个它读不到的地方——各仓 git、各仓 openspec 在途变更、以及我这边蒸馏过的 handoff。

没有这条进料，书记只能凭回合记忆猜；有这条进料但不做失败可见，它会拿三个月前的页自信作答。
本项目已经吃过这个形态（「上产 ≠ 可用」「拉不到 ≠ 没变化」），所以本 change 把**进料**与**过期的表达**一起做。

## What Changes

- **新增确定性进料器** `scripts/progress-feed.mjs`：不调 LLM，只读 git / openspec / 显式 handoff 元数据，
  产出一张带 `as_of` 的进度页写进永忆。每条结论都能回指（`source_commit` / 文件路径），MUST NOT 生成无法回指的综述。
- **落点钉死**：经**成员 deployment 令牌**写舰队的 `shared` 分区——平台/runner 令牌在 `/pages` 上会被 403
  （"service_tokens_carry_no_data_plane_identity"），person 令牌写 `shared` 会落到 owner 的 `u/` 根（SDK 注释里已写明这个坑）。
- **每轮一页**：写面（`POST /pages` 与 `memory_write_page`）都用随机 slug，**没有 supersede 参数**，
  所以靠"每轮只写一张、标题带 `as_of`"来控量，而不是指望覆盖。
- **失败可见**：状态段写清 `ok|partial|failed` 与逐源计数；写不进去时该页的 `as_of` 停止前进——**这就是信号**。
- **消费者契约**：书记（与任何引用进度的岗位）引用时必须报 `as_of` 与距今时长；超过阈值必须声明"可能已过期"；
  一张进度页都没有时必须报"进度未知：进料未接通"。这条落在书记的 persona 与规格里。
- **明确不读**：MUST NOT 读原始会话内容；handoff 只读显式标记的 handoff 文件。

## Non-goals

- 不做 LLM 蒸馏（v1 是确定性抽取；"为什么这么定"的判例仍由人/会话侧写页）。
- 不做全仓代码索引（那是 graphify 的事，且它不在 cheap9 上）。
- 不改永忆的写面（不加 supersede 参数）。
- 不在 cheap9 上跑（进料器要读我本机的仓；cheap9 上的团队只读永忆）。

## Impact

- 代码：新增一个零依赖 Node 脚本 + 一份 launchd/cron 配置；`docs/fleet-templates/personal-staff-fleet.seed.json`
  的书记 persona 增一段"报 `as_of` 与距今、超阈值声明过期"（小改）。
- 数据：每轮一张页，2 轮/天 ≈ 60 页/月；无迁移。
- 凭据：本机需要一个**只对 `d/<fleetId>/sta-clerk` 有效的成员令牌**（在服务端一次性铸出），
  NOT 平台令牌、NOT person 令牌。
- 回滚：停 launchd 即可；已写页保留（永忆不删页），书记会因 `as_of` 变旧而自动降级为"可能已过期"。
