# Tasks

## 1. 九域候选盘点与缺口
- [ ] 1.1 从 facet 市场与 `fleet-packs/` 盘点九域候选舰队，产出 `scripts/continuous-work-catalog.mjs` 可机检矩阵（domain / packId / fleetId / cron / KPI / probe / verdict），缺域点名。
- [ ] 1.2 为缺模板或契约不全的域补 fleet pack：cast `--check` + `validate_manifest.py` 0 错 + en 覆盖，发布到 facet 市场。

## 2. 真实例化与探针
- [ ] 2.1 每域至少一支舰队经 `POST /api/fleets/from-template` 真实例化并手动点火一轮，记录 fleetId 与真实报数/产物/decisions。
- [ ] 2.2 写 `scripts/probe-continuous-work.mjs`：复用四判据（报数 / 草稿 / 汇总数字 / decisions），支持九域映射、EXIT=0/1/2、负例（暂停一岗）必红。
- [ ] 2.3 对九域真实例各跑一次探针，产出带真实输出的验收报告；任何域判不出要明确 BLOCKED_ENV。

## 3. 定时读者与登记
- [ ] 3.1 每域配置定时读者（cronjob 或 CI workflow），先跑通一轮。
- [ ] 3.2 在 `fd-infra-deploy/tools/chain-probes.json` 登记九域探针；真跑通过且读者成功的才标 `electrified`，其余 `probe_only`。
- [ ] 3.3 `check_chain_probes.py --self-test` 20/20 + 针对本登记的离线快照绿；更新覆盖矩阵。

## 4. 验证
- [ ] 4.1 `npx openspec validate promise-continuous-work-fleets --strict` 过。
- [ ] 4.2 验证岗跑真机验收：九域矩阵完整、一域负例判红、API 不可达判不出，task_id 记入 notes。
