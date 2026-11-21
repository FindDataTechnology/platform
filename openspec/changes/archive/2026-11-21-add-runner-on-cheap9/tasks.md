> **延后（2026-11-21）**：2026-11-12 用户裁决后置，本 change 保留为调研与设计留档、不执行；0.1 前置（包可部署）与 add-personal-staff-fleet D7（内部团不入市场）冲突，解除前不推进。

# Tasks — add-runner-on-cheap9

> **本 change 卡在 0.1**：包可部署性没解决，后面全都不能做（切了也只会静默回退成原载体）。
> 其余任务按顺序，0.2 起都是可回滚的小步。

## 0. 前置（不满足就停）

- [ ] 0.1 **包可部署性**：确认幕僚团的包能在当前网关被部署（`metadata.packId` 存在、且在允许范围内）。
      内部团按 `add-personal-staff-fleet` D7 不入公开市场 ⇒ **要在非公开面解决**，否则本 change 不执行。
      判据：`GET /api/agents` 里能找到该包的 agent 条目，且带 `metadata.packId`
- [ ] 0.2 读回现役名册，确认默认分片 id 与端口段（`agent_runners` 现有行），cheap9 的
      `port_base/port_span` 必须与现役**不重叠**

## 1. cheap9 上起分片

- [ ] 1.1 拉现役同代 runner 镜像（与 `agent-runner-c.yaml` 同 tag），确认 cheap9 能拉（TCR 可达）
- [ ] 1.2 容器参数：`--network host --restart unless-stopped`，`/data` 挂宿主机目录，端口用 1.x 的规划
- [ ] 1.3 **两个必须显式设的环境变量**：
      `AGENT_RUNNER_FLEET_ID=cheap9`、`AGENT_RUNNER_DEFAULT_ID=cheap-1`（**少了后者它会全揽未打标部署**）
- [ ] 1.4 故意报小预算：`AGENT_RUNNER_RESIDENT_BUDGET_MB=1536`（让自动选址把它排最后）
- [ ] 1.5 判据不是 `docker ps`（会一闪而过）——看 `docker logs` 有监听行、名册探针有 `seen_at`
- [ ] 1.6 负例对照：**先故意不设** `AGENT_RUNNER_DEFAULT_ID` 起一次，确认它开始揽未打标条目
      （看到即停），再补上重起——证明这条闸真的在生效，不是纸面要求

## 2. 注册名册

- [ ] 2.1 `runnerUpsert`：`id=cheap9`、`baseUrl=http://100.64.0.17:<port>`、`portBase/portSpan`、note 写清用途
- [ ] 2.2 读回 `GET runners` 确认一行；
- [ ] 2.3 观察一个调度周期，确认**没有**新的自动选址落到 cheap9（判据：`board` 里它的 children 保持 0）

## 3. 部署五个 Agent Service

- [ ] 3.1 逐个部署并**显式** `runnerId: cheap9`（不依赖自动选址）
- [ ] 3.2 读回注册表：五条 entry 都带 `metadata.runner_id=cheap9` 且 `metadata.packId` 正确
- [ ] 3.3 负例：故意部署一个不带 `runnerId` 的，确认它**不**落到 cheap9

## 4. 切承载

- [ ] 4.1 舰队岗位 `carrier=runner`（五岗，reconcile 走原位改写；确认 task id / 会话 / 历史未变）
- [ ] 4.2 跑一个真实回合，看回合 detail：`carrier=remote` 且**无** `carrierFallback`
- [ ] 4.3 若出现 `runner-no-entry`：停下，说明 3.1 的 agent 键与岗位 persona 键没对上（不是"再等等"）

## 5. 回滚演练（先证明能回）

- [ ] 5.1 把 carrier 改回 `cell`，确认下一回合在主链、历史连续
- [ ] 5.2 停 cheap9 容器，确认舰队仍可用（回合回主链），名册行与部署条目保留
- [ ] 5.3 把以上步骤写成一页 runbook（回滚命令先验过再写）

## 6. 归档前

- [ ] 6.1 `openspec validate add-runner-on-cheap9 --strict` 绿
- [ ] 6.2 只 `git add` 本 change 的文件（部署清单若在其他仓，单独记账）

## 撤回（2026-11-21）

理由：2026-11-12 用户裁决后置：先让团队在平台现有 cell 上跑通，cheap9 后置；保留为调研与设计留档、不执行（0.1 前置与 add-personal-staff-fleet D7 内部团不入市场冲突）

归档豁免：2026-11-21 整条撤回（理由见上「撤回」节），本文件全部未勾任务随之不再推进
