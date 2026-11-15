# Tasks — harden-cell-isolation

依据：`docs/audit-ponytail/01-paas-backend.md`（2026-11-09 审读）。本 change 只落**验收条目**，
实现在 paas 目录自己的会话里做。每条都给了「凭什么判它做完」——审计原文的 §Must fix n /
§Should fix n 号一并抄着，避免改到一半找不到出处。

## 1. 凭据与文件边界（Must fix 1 / 2）

- [ ] 1.1 网关为每个 cell 签发**只属于它**的凭据（`cellId → secret`，网关持有映射）；cell 侧只认自己的那份
  - 验证=临时改一个 cell 的环境变量去冒充另一个 cell 的身份 → 被拒；审计记录里找不到「B 被正常调用」这一行
  - 回滚点=保留旧的共享 secret 校验作为**灰度开关**（缺省关），但它 MUST NOT 与按 cell 的凭据同时被接受
- [ ] 1.2 每个 cell 的数据根独立 uid + 模式 `700`；容器级 `shareProcessNamespace` 不再构成越界手段
  - 验证=以 A 的 cell 用户 `cp /data/cells/<B>/data/data/app.db /tmp/` → 权限拒绝；A 自己的库读写正常
- [ ] 1.3 角色写入的身份取自凭据：删掉请求体里的 `email`，由网关从凭据推导
  - 验证=提交 `{"email":"victim@corp.com","roles":["finance"]}` → 受害者角色不变，改动落在调用方自己
  - 验证=正常的自改角色仍生效且审计可归因

## 2. 匿名入站不再扫全盘（Must fix 3）

- [ ] 2.1 `botId → cellId` 建反向索引（建 bot 时写入），定位改成一次索引查询
  - 验证=以随机 `botId` 打 10 次：每次打开的数据文件数为常数（与 cell 总数无关），且未知 id 在触碰任何 cell 库之前 404
  - 验证=真实 bot 带正确 secret 仍能投递；错误 secret 得 403 且不启动该 cell
  - 回滚点=索引表为空时退回旧扫描**但加并发闸**（同一时刻只允许一个扫描），避免退回无界阻塞

## 3. 数据保护（Must fix 4 / Should fix 7）

- [ ] 3.1 备份覆盖全部 cell：逐 cell `sqlite3 <cell>/app.db ".backup <dst>/<cell>-<stamp>.db"`，保留 N 份
  - 验证=新建一个 cell 后，下一次备份轮次自动包含它（不依赖人工维护清单）
  - 验证=从备份恢复任一 cell 后 `PRAGMA integrity_check` = ok
- [ ] 3.2 删掉对活库的三文件 `cp`（主文件 + `-wal` + `-shm`），统一走 `.backup`
  - 验证=备份过程中并发写入，产物可打开且事务边界自洽
- [ ] 3.3 恢复步骤写成文档（谁执行、命令、校验、失败回退）

## 4. 启动与就绪（Must fix 5 / 6）

- [ ] 4.1 生产清单给**网关容器**设 `CELL_DATA_ROOT`（现在只有 `browser-lane` 有）；生产模式缺该变量时拒绝启动
  - 验证=生产模式不设该变量 → 非零退出并点名变量；设了之后数据落持久卷
  - 注意=仓内 `k8s/deployment.yaml` 与生产实际（`fd-infra-deploy all-services/prod/platform.yaml`）是两份，**判据以生产那一份为准**（审计 §Must fix 4 的 2026-11-08 复核已记录这条差异）
- [ ] 4.2 迁移失败 → 进程非零退出；`/api/ready` 反映数据库就绪而不只是 agent
  - 验证=注入一个会抛错的迁移 → 进程退出、探针判未就绪；运行期句柄丢失 → 就绪返回未就绪

## 5. 资源与日志（Should fix 8 / 9）

- [ ] 5.1 平台容器声明 `limits.memory`（与节点规模相称）；设置 `CELL_IDLE_REAP_SECS` 让空闲 cell 被回收
  - 验证=单个租户吃满内存时触发的是本容器上限/回收，其它租户可用
- [ ] 5.2 内存采样失败时准入闸**按失败处理**（拒绝新唤醒），不再 fail-open
- [ ] 5.3 入站日志只写形状（消息 id、长度、chat key 散列），不写正文与原始载荷片段
  - 验证=日志行无法还原消息正文

## 6. 销毁（Should fix 10）

- [ ] 6.1 登记写入失败时中止删除并返错（`registryDbFire` 返回成功与否，删除据此决定）
  - 验证=模拟登记库写失败 → 数据仍在、接口报错；随后请求不会得到一个全新空 cell

## 7. 收尾

- [ ] 7.1 本 change 的十条需求逐条有实测记录（含回滚点），`openspec validate harden-cell-isolation --strict` 绿
- [ ] 7.2 上线前把「哪几条已经在跑」与「哪几条只落代码未上产」分别列出（别用「已合入」代替「在役」）
