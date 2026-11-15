# Tasks: shard-the-e2e-lane

## 1. 预算闸多报告 + 并集校验

- [x] 1.1 `check-e2e-budget.mjs` 接受 N 个报告文件：聚合 `observed`/`failed`，打印每片归因（`shard 2: <file> — <title>`）；单文件用法行为不变
- [x] 1.2 `--lane <list.json>`：读 `--list --reporter=json` 输出，把「分片并集」与「车道枚举」双向比对；短侧/长侧逐文件点名；清单本身读不出 ⇒ 退 2（判不出，不许当绿）
- [x] 1.3 缺报告即点名失败：报告文件不存在或解析失败 ⇒ 点名该分片与可能成因（存储配额/boot 失败），exit 1（实跑文案：`no readable e2e report at … / UNKNOWN without it`）
- [x] 1.4 账本跨片聚合：登记文件在任一片红即计红；绿轮也打「读了 N 份报告 / 聚合 passed/red / 账本」
- [x] 1.5 `test-e2e-budget-gate.mjs` 增补：双报告聚合红/绿、缺片红证、并集短侧红证、并集长侧红证、lane 读不出退 2；全部两臂红证

## 2. ci.yml 拆分

- [x] 2.1 新增 `e2e` matrix job（shard 1..4，fail-fast: false）：checkout(fetch-depth 0) → setup-node → npm ci → web:install → facet install → dsh bootstrap → build/link/probe → `npm run test:e2e -- --shard=i/4 --reporter=line,json` → 上传 `shard-i.json`（`if-no-files-found: warn` + `continue-on-error`，**retention 1 天**——报告几分钟内就被汇总 job 消费，多留一天都在吃曾把全账户上传打死的 artifact 配额；保留期不是 3 天）
- [x] 2.2 `gates` 移除 e2e 步（probe/build 留守），job 名改 `lint → contracts → typecheck → locales → build`，timeout 收紧
- [x] 2.3 新增 `e2e-budget` job（needs: e2e）：下载全部报告（merge-multiple）→ `--list` 枚举车道 → 跑聚合闸；任一判据红即 job 红
- [x] 2.4 保留两条纪律：shard 步 continue-on-error + probe false 时「E2E could not run」点名失败；报告文件名带片号（merge-multiple 不可重名——unit 首轮实测过重名互覆）

## 3. 验证

- [x] 3.1 本地：闸测试全绿 + 既有 8 条不回归；单报告用法回归（旧调用形状仍通）
- [x] 3.2 本地按真实形状验：`--list` 得 137 个文件，`--list --shard=i/4` 四片 34/29/35/39、零重叠、并集 137；用这四份真实文件集生成报告跑聚合闸 → `✓ shard union matches the lane enumeration (137 files)` + `✓ e2e lane clean (749 passed, 4 shard reports)`
- [x] 3.3 镜像实跑：`gates` 1906s→**73s**，四片 e2e 全 success（最慢 **538s**），unit 167–184s ⇒ 作业图形状已验证
- [ ] 3.4 **待 GitHub 重算配额（6–12h）后重跑一次**，拿到聚合 job 的绿：前两次实跑四片都过、汇总因账户 artifact 配额（`Usage is recalculated every 6-12 hours`）拿不到报告而点名失败；配额已在 2026-11-15 清到 ~68 MB，但被强制执行的数字滞后
- [ ] 3.5 记录墙钟与 runner-minutes 前后对比进 change 收尾；`openspec validate shard-the-e2e-lane --strict` 绿后归档（先备份 specs）
