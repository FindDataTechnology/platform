# Tasks

> 前提已在 2026-12-04 用 gitee/main 文件取证。动手前复跑 §0；若某条已变，按现状改写。
> 本 change 只加「读者 + 告警 + 登记」，不改验票逻辑。先决定入口（集群 CronJob vs cheap1 systemd timer），再按对应清单实施。
>
> **2026-12-04 实现时发现的现实偏差（已按现状改写）**：platform 的旧换票车道
> `LINE_EXCHANGE_LINES` 已于 2026-11-25 退役并置空，铸票搬到 mcp-registry 的
> `Secret line-token-keys`（`LINE_TOKEN_KEY_<LINE>`，与旧 `line-signing-keys` 同一把钥，
> 已按指纹核对）。旧 `LINE_EXCHANGE_LINES` 名单为空时，探针第 ② 层按「旧车道退役」处理，
> 第 ① 层改由「私钥推公钥 ↔ 线侧 `public_key_pem`」直比（旧 JWKS 已回 401）。不改验票逻辑，
> 只把判据接到现行车道。

## 0. 取证（实现前复跑）

- [x] 0.1 `grep -rn "check_line_token_tracks" fd-infra-deploy/tools/fd_hygiene_check.sh scripts/fd_hygiene_check.sh` ⇒ 只出现在 `GATE_SELFTESTS` 清单与注释，无 live 调用。
- [x] 0.2 `grep -rn "check_line_token_tracks" fd-infra-deploy/all-services fd-infra-deploy/argocd fd-infra-deploy/host` ⇒ 无 CronJob / systemd unit（本次新增清单前）。
- [x] 0.3 `python3 fd-infra-deploy/tools/check_line_token_tracks.py --self-test` ⇒ 原 21 臂全绿；本次新增臂后仍全绿（rc=0）。
- [x] 0.4 带集群上下文手工跑 live（原判据）：exit 1、0/8——第 ③ 层 8/8 全过，但第 ② 层名单读成 `none`、第 ① 层 JWKS 401。按 §0 的「若已变按现状改写」定位到 2026-11-25 车道退役，探针已接到现行车队（见上）。
- [x] 0.5 已有登记条目（`tools/chain-probes.json` 的 `跨线（门K客户轨）`，`reader: null`、`state: probe_only`），本次只补读者与登记，不重复造探针。

## 1. 选入口并写清单

- [x] 1.1 选**集群 CronJob**：live 判据要 exec 进线 pod，宿主 timer 无法在集群内取证；改动只集中在 `fd-infra-deploy`，不需要新镜像。
- [x] 1.2 CronJob 清单：`all-services/prod/line-token-tracks-reader.yaml`
  - 专用 ServiceAccount + Role（`fd-prod`）：`deployments/pods get,list`、`pods/exec create`、`secrets get` 限 7 本 `*-line-token`；`mcp-registry` Role 只 `secrets get` 限 `line-token-keys`。无 `cluster-admin`。
  - 容器：主镜像 `fd-info:sha-c74e9eb`（python3 + pyjwt[crypto]）；initContainer 从 `infra-telemetry:sha-1b0bb94` 拷 `kubectl` 到共享卷（两个镜像均已在役/在 ccr）。
  - `schedule: "25 9 * * *"` Asia/Shanghai；`concurrencyPolicy: Forbid`；`backoffLimit: 0`；`activeDeadlineSeconds: 600`。
  - 命令：`python3 /src/check_line_token_tracks.py --context in-cluster ... --surface wire=rest:/api/v1/datasets`；`/src` 由 ConfigMap 内联（`finddata.io/inline-sources` 指向 gitee/main 真源）。
- [x] 1.3 不选宿主 timer（1.1 已说明）；故无需 liveness 心跳对象。

## 2. 红要可见（不得只写日志）

- [x] 2.1 退出码 `1`（三层不一致）/`2`（判不出）均让作业非零结束（CronJob Failed）；`main()` 的判定顺序保持 `1` 优先于 `2`。
- [x] 2.2 既有 `check_cronjob_health` 只看作业是否跑完/停滞，不看 lastSuccessfulTime 判绿；Failed 的 Job 会被历史保留（`failedJobsHistoryLimit: 24`）并可被告警链接住。
- [x] 2.3 输出逐条带层号（`[②私钥]`、`① 铸票私钥 ↔ 线侧公钥`、`[本线票]` 等）与具体状态码；私钥/完整 token 从不打印。

## 3. 登记与自证

- [x] 3.1 `tools/chain-probes.json` 的 `跨线（门K客户轨）` 条目已补 `reader`（cronjob `fd-prod/line-token-tracks-reader`，`25 9 * * *`），`state` 仍 `probe_only`（读者未部署、未无人值守跑过）；`all-services/prod/chain-probes-gate.yaml` 的内联 `chain-probes.json` 已同步为逐字节一致。
- [x] 3.2 `--self-test` 保留判定表变异，并新增：①「私钥↔线侧公钥不一致」断言红且点名「不是同一把」；②「旧车道退役空名单不误红」；②「退役但新车道缺钥仍红且点名第 ② 层」。全绿 rc=0。
- [x] 3.3 live 红臂（可回滚、不碰生产钥）：在 `fd-prod` 临时建 `Secret line-token-tracks-redproof`（新生成的错钥，`LINE_TOKEN_KEY_INFO`），跑读者 `--lines info` ⇒ exit 1，输出点名「铸票私钥与线侧 Secret 的公钥不是同一把」；随即删除该 Secret（已确认 NotFound）。
- [x] 3.4 `openspec validate schedule-line-token-tracks-gate --strict` ⇒ valid。

## 4. 上产与真判定

- [x] 4.1 出片/滚版：本次用既有镜像（fd-info:sha-c74e9eb + infra-telemetry:sha-1b0bb94）+ ConfigMap 内联，无需新镜像；CronJob/SA/Role 已由 ArgoCD 部署到 fd-prod（line-token-tracks-reader，见 4.2）。
- [x] 4.2 部署后跑一次 Job（2026-12-04）：CronJob `fd-prod/line-token-tracks-reader`（schedule `25 9 * * *`，已由 ArgoCD 部署，`suspend:false`）。手动触发 `kubectl create job --from=cronjob/line-token-tracks-reader line-token-tracks-manual-183805`。结果：**exit 2**（非零，符合 2.1「判不出也非零」）——5/8 线三层全过，0 条硬红，3 条判不出（`fd-info`/`fd-sentiment`/`fd-wire-api` 当时无 Running pod：这些 Deployment 0/1 Pending/Error，与本读者无关）。日志尾部「判定：5/8 条线三层全过，3 条判不出」。即读者已无人值守跑通，判词如实。
- [ ] 4.3 部署后触发一次红臂并确认告警收到；恢复转绿。**未做（如实标）**：部署态红臂需改 `mcp-registry/line-token-keys`（共用铸票钥）或新建覆盖用 Secret，属共用资源 surface；且告警通道是否收到无法由本读者验证。漂移红臂已在 3.3（部署前）以临时错钥 Secret 证明 exit 1 且点名「不是同一把」，随后删除。
- [ ] 4.4 跑 `chain-probes-gate`，首轮成功后再把 state 改 `electrified`；未成功前保持 `probe_only`。**保持 `probe_only`**：4.2 首轮为 exit 2（3 条判不出），非「成功」；且首次**排期**无人值守运行尚未发生（CronJob 建于 05:14Z，错过当日 9:25 CST）。按本条「未成功前保持 probe_only」不改状态。
- [ ] 4.5 一周后复核（可选）。**未做（可选）**。

## 5. 交付

- [x] 5.1 任务勾选与证据写回本 change（本节）。
- [x] 5.2 交接记录：部署（已由 ArgoCD 完成）+ 首轮手动实跑（4.2，exit 2/3 判不出）已完成；待 ① 那 3 条线下游 Deployment 恢复 Running 后重跑至 exit 0，② 首次排期运行成功后把 `state` 改 `electrified`（改 `fd-infra-deploy/tools/chain-probes.json` + 同步 `all-services/prod/chain-probes-gate.yaml` 内联副本）。

## 6. 实现证据（2026-12-04）

- 工作区：`fd-infra-deploy` worktree off `gitee/main`（commit 97cd85ea6）。
- `--self-test`：rc=0，含原 21 臂 + 新增 5 臂。
- live（现行车队，cheap/fd-prod）：
  `python3 tools/check_line_token_tracks.py --context cheap --signing-secret-namespace mcp-registry --signing-secret line-token-keys --signing-key-prefix LINE_TOKEN_KEY_ --surface wire=rest:/api/v1/datasets`
  ⇒ 5/8 三层全过，3 条判不出（`fd-info` / `fd-sentiment` / `fd-wire-api` 当时无 Running pod），0 条硬红；exit 2。
- live 红臂：临时错钥 Secret ⇒ exit 1 且点名「不是同一把」；Secret 已删。
- 注册条目：`state: probe_only`（不是 electrified——读者尚未部署）。
