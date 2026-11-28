# dsh-contracts Delta

## MODIFIED Requirements

### Requirement: 套件接入镜像冒烟与矩阵变更 PR
镜像管线的冒烟阶段 SHALL 在容器内对 /opt/dsh 运行该套件（冒烟通过 = boot 探活 + 六合同双门）；PR CI SHALL 在 dsh-matrix 清单或 lock 变更时对该变更的 scratch 树运行套件，失败阻断合并。合同清单的新增 SHALL NOT 要求修改接线方（runner 单一入口、聚合退出码）。

跳代（矩阵意图条目指向新的上游代）SHALL NOT 以「先翻钉版、跑不动再回滚」的方式进行：翻钉版的同一个变更 SHALL 携带**一份对候选树（新代）的逐条合同报告**作为准入证据，且报告 SHALL 与最终翻钉的 lock 一一对应（同 manifest、同剪枝名单）。

当跳代使某合同所钉的上游面发生变化时，该合同 SHALL 被**重新表达**为新代语义（断言同一类外部可观察行为），并在报告附录保留旧签名与新旧差异；SHALL NOT 静默退役该合同，也 SHALL NOT 为了保留旧字面而把一个内部符号继续钉在合同里。

#### Scenario: 镜像冒烟携带合同门
- **WHEN** 镜像管线执行冒烟步骤
- **THEN** 除 /api/config 探活外，六合同在容器内对 /opt/dsh 执行并通过，否则冒烟失败不推送

#### Scenario: 矩阵 PR 被合同门守卫
- **WHEN** PR 修改 dsh-matrix/package.json 或 package-lock.json
- **THEN** CI 对该 PR 的 scratch npm ci 树运行套件，任一合同 fail 则检查结论为失败

#### Scenario: 跳代变更携带候选树报告
- **WHEN** 一个变更把矩阵意图条目从旧代改到新代
- **THEN** 该变更的记录中包含对候选树运行的逐条合同报告
- **AND** 报告所依据的 manifest 与剪枝名单与最终翻钉的一致（报告先于翻钉产生，不是翻钉后补跑）

#### Scenario: 合同被重新表达而非退役
- **WHEN** 新代改变了某合同所钉的上游面（如子代理派发 API 改名或组合装配语义重写）
- **THEN** 合同按其外部可观察行为改写后继续执行并报告 pass/fail
- **AND** 报告附录列出旧签名、新签名与差异归因
- **AND** 合同中不再保留该内部符号的字面引用

### Requirement: 活控制合同钉住 model/set、session/cancel 与多会话并发

套件 SHALL 新增活控制合同（在既有六条之外独立执行、独立报告）：

7. **模型活切**：`model/set` 在空闲与流中均可调用；切换后该会话的下一个模型请求按新 provider/model 路由（agent/request 瀑布请求粒度生效），子进程不重启；未知 provider 拒绝；
8. **真取消**：`session/cancel` 中断活跃回合并收敛 idle（agent.cancel + whenIdle），取消后的会话可立即接受新 prompt；
9. **多会话派发并发**：一会话回合在途时，另一会话的 prompt 不被拒绝、其请求正常派发并驱动自身回合（各自独立的 session.status 流）。（0.2.0 代已知限制：**并发打开的回合其收尾不保证收敛**——即使挂起请求解除，仍可能非确定地卡在 running；取消（⑧）是可靠的解卡手段。平台宿主因此以派发器强制共享子进程同一时刻最多一个开着的 web 回合（`turn-dispatch` 的 `queue` 策略），不消费自然收尾交错。）
9b. **收尾交错（advisory）**：在 ⑨ 的布置上释放挂起请求后不发任何取消，A、B 两会话 SHALL 在界内（20s）均收敛到 idle。本条 SHALL 作为 **advisory 行**执行与报告：照常打印 PASS/FAIL 与 detail，但 SHALL NOT 计入失败数、SHALL NOT 影响套件 exit code，摘要末尾 SHALL 单列 advisory 结果。它是 `turn-dispatch` 的 `concurrent` 策略的开启条件：候选矩阵 ⑨b 绿 → 可另立变更翻转默认策略并把 ⑨b 升格为门禁；红 → `queue` 策略即终态。

⑦⑧⑨ 均基于 dsh-agent 公开导出面（非 internal-API 标签），但 SHALL 与六合同同流程：候选 rc 任一条 fail 即按 ADR-0007 不跟版或归因决策。

#### Scenario: 合同⑦捕获快照语义破坏

- **WHEN** 候选版本使流中 model/set 撕裂当前请求（当前请求被中途换模型或报错）
- **THEN** 合同⑦ fail 并指名 model/set

#### Scenario: 合同⑧捕获取消不收敛

- **WHEN** 候选版本使 session/cancel 后会话不回 idle 或后续 prompt 被挂起
- **THEN** 合同⑧ fail 并指名 session/cancel

#### Scenario: 合同⑨捕获会话串扰

- **WHEN** 候选版本使 A 会话在途时 B 会话的 prompt 被拒绝或不派发
- **THEN** 合同⑨ fail 并指名多会话派发并发

#### Scenario: 合同⑨b 在冻结矩阵上红而不翻总判定

- **WHEN** 对当前冻结矩阵运行套件（无论该矩阵钉哪一代；0.2.0-rc.2 上的历史判定为 FAIL）
- **THEN** ⑨b SHALL 如实报出 PASS 或 FAIL 并携带未收敛会话的现场
- **AND** 套件总判定与 exit code SHALL 与 ⑨b 无关（其余全绿则 exit 0）
- **AND** 该判定 SHALL 写入跳代变更的记录：FAIL 表明 `queue` 策略即终态，PASS 表明可另立变更翻转 `turn-dispatch` 默认策略

#### Scenario: 合同⑨b 绿是并发策略的开启证据

- **WHEN** 候选 dsh 树上 ⑨b 报 PASS
- **THEN** 该结果 SHALL 被记录为该候选支持回合收尾交错，供 dsh 升级 change 决定翻转 `TURN_DISPATCH` 默认值
