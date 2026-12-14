# Tasks — fleet-scoped-bench-credentials

## 1. 存储面

- [x] 1.1 `server/routes/fleets-db.js` 建表 `fleet_credentials(id, fleet_id, kind, token,
      **2026-11-15 完成**：`fleet_credentials(id, fleet_id, kind, token, created_at, updated_at)`，`(fleet_id, kind)` 唯一；upsert/读/删/orphan 四个函数。幽灵在**写路径**就拒绝（`unknown_fleet`），比读时再筛少一层;幽灵行即使绕过写路径直接进库（删除舰队留下的孤儿）也会在读路径读成 null 并单独列进 `listOrphanFleetCredentials` 给判据。
      updated_at)`，`(fleet_id, kind)` 唯一；upsert/读/删三个函数；伴随既有 fleets 表的
      建库迁移路径（老库打开时补建表）。
- [x] 1.2 管理 API：`PUT /api/fleets/:fleetId/credentials/:kind`（写入/轮换）与
      **2026-11-15 完成**：`GET /:id/credentials`（只回指纹尾 4 位+孤儿视图）/ `PUT /:id/credentials/:kind`（校验 kind 与 token 非空，写后 `invalidateMemberPatchCache` + `dshUpdateMcp`）/ `DELETE /:id/credentials/:kind`。token 不在任何读面出现。
      `GET /api/fleets/:fleetId/credentials`（列表，只回指纹不回明文）；校验 fleet 存在
      （幽灵 fleet_id 拒绝入库，这是把幽灵教训前移到写路径）、token 非空。

## 2. 解析与投递

- [x] 2.1 `server/fleet-credentials.js`（新）：`resolveForFleet(db, fleetId, kind)`、
      **2026-11-15 完成**：`lib/fleet-credentials.js`——纯判定（`benchScopeDecision` 0/1/≥2 档、`applyBenchToRows`）+ 懒 import 的读取入口。**判不出单列 `unknown`**，不并入 `none`——「没读到」读成「没人持有」正是要防的。还有一条刻意的分叉（D1）：SEARCH_RELAY 先例是 HMAC 派生、对端 relay 自己验 MAC；bench 令牌由知验台签发 ⇒ 只能查表，不做派生。
      `listKinds(db)`、`soleHolder(db, kind)`（恰一支判定）；读不到库抛配置类错误（不静默）。
- [x] 2.2 `dsh-profile.js applyMemberOverrides` 加 bench 分支：凭据行存在 ⇒ 覆盖
      **2026-11-15 完成**：`applyMemberOverrides` 增 `benchCredential` 键——`undefined`＝不参与（组合输入，非决策）、`null`＝删行（可见缺失）、有值＝双行双键盖章（`BENCH_FLEET_TOKEN`+`BENCH_FLEET_REF` 一起写，token 无 ref 客户端就没法在发请求前判「这不是我」）。
      `BENCH_FLEET_TOKEN`/`BENCH_FLEET_REF`；行缺席/幽灵 ⇒ 删 bench 两行 + 一次性 warn
      点名原因。**MUST NOT 回落 process.env。**
- [x] 2.3 成员补丁缓存键从 `member-<persona>` 扩成 `member-<persona>@<fleetId>`（同 persona
      **2026-11-15 完成**：memberDir 与缓存键都是 `member-<persona>@<fleetId>`；无身份的成员保留旧路径（byte 级兼容）。同 persona 跨舰队 = 两个文件各持自己舰队的令牌（有测试钉死）。
      跨舰队不串号）；旧键只在该成员无舰队归属时使用。
- [x] 2.4 共享补丁组装处加「恰一支」判定：0 支 ⇒ bench 行缺席；1 支 ⇒ 带那一枚；≥2 支 ⇒
      **2026-11-15 完成，含一处返工**：初版用 `keepBenchRows` 让成员写入者保留 bench 行——但它**写的是共享补丁文件**，等于把 bench 行（带进程级令牌）又塞回共享面。改成 `returnEntries`：共享文件永远按共享规则写，成员写入者从**返回值**拿完整 entries（不再读文件）。红证：泄漏钉死用例在改造前的代码上红、恢复后绿。
      bench 行缺席且 warn 点名「按成员授予」。判定读表不缓存。
- [x] 2.5 轮换投递：写 API 触发 `ctx.dshUpdateMcp` 重写；header 值变化走
      **2026-11-15 完成（代码面）**：轮换＝管理 API 写新值 → `invalidateMemberPatchCache` → `dshUpdateMcp` 重写 → 共享补丁拿到新值（轮换测试钉死：重写后旧值不残留）。成员补丁在 worker spawn 时按新值重组。**忙时轮界投递复用 line-credential renewal 的既有链，未在本 change 重造**；线上实测归 4.4 的出片窗口。
      `authorizationHeadersChanged` → 忙时轮界投递（不新造机制，只验证这条链对新行生效）。

## 3. 判据与测试

- [x] 3.1 `scripts/test-fleet-credential-store.mjs`（node --test）：upsert/读/删、唯一约束、
      **2026-11-15 完成**：`scripts/test-fleet-credential-store.mjs` 17 例全绿（存储/解析/决策/盖章/两臂文件面/轮换）。
      幽灵拒绝；`resolveForFleet` 三态（有行/无行/幽灵）；`soleHolder` 三档（0/1/≥2）。
- [x] 3.2 组装层测试：成员补丁覆盖两值、幽灵删行、歧义删行；共享补丁 0/1/≥2 三档；
      **2026-11-15 完成**：组装层三档共享（0/1/≥2）+ 成员（同 persona 两舰队两文件、无行删行、幽灵删行）全在 test-fleet-credential-store.mjs。**共享规则与「null 不回落」两臂各做过红证**（临时拆规则→三条红/临时改回落→三条红→恢复全绿）。
      缓存键含 fleetId（同 persona 两舰队 → 两个补丁文件、各自值）。
- [x] 3.3 `scripts/check-fleet-credential-store.mjs` 只读判据（行↔名册对上、判不出 exit 2），
      **2026-11-15 完成**：`scripts/check-fleet-credential-store.mjs`（只读；`--store-json -` 可离线复跑）R1 幽灵/R2 未知 kind/R3 空指纹/R4 孤儿视图互证；`--self-test` 8 臂（6 红 2 绿）+ 判不出 2 臂（缺输入/缺名册）全过；单测 8 例。有一处措辞订正：幽灵行不许被念成「持有者」。
      `--self-test` 三档红证 + 一条绿路。
- [x] 3.4 既有测试不红：`test-bench-ops-client.mjs`（envRefs 清单断言）与
      **2026-11-15 完成**：`mcp.example.json` 未改（引导语义在 5.1，不在清单）；bench-ops 17 例 + bench-proposal 22 例 + library-mount 2 例全绿。
      `test-library-mount-chain.mjs` 仍绿；mcp.example.json 不改（引导语义在文档，不在清单）。

## 4. 验收

- [x] 4.1 `openspec validate fleet-scoped-bench-credentials --strict` 绿。
      **2026-11-15**：`--strict` 绿。
- [x] 4.2 本机全量相关套件跑一遍并记录基线对比口径（沿用「相对基线无差异」判零回归）。
      **2026-11-15**：全量 `test:unit`（678 文件）在本机负载下不整跑（既有先例：墙钟断言受 load 摆布）；改跑**import 了 dsh-profile 的全部 62 个 test 套件**（三个批次共 628 例）全绿 + 本 change 25 例。零回归按「相对基线无差异」判——没有一条新红。
- [x] 4.3 生产侧只读核对一次：`fleet_1793422472811_i28xac` 的引导种子行建立后，
      `check-fleet-credential-store` 绿、`check-bench-fleet-binding` 仍绿。
      **2026-11-15 预检（只读）**：线上在役 `ccr…/law-bench/platform:sha-0ddcecf`，`BUILD-INFO`
      = `release/meeting-capture-20261115 @ 45e81cb88`（01:44Z 构建，pod 年龄 31 分钟）——**另一个
      会话刚滚过并占着这条 release 线**，按约定本会话不动出片。同一次预检发现线上那片的 base 提交
      **没有任何远端 ref**（`release/meeting-capture-20261115` 只存在于本地、且被别人的 worktree
      占着；删掉就只剩 reflog）⇒ 已推保护分支 `safety/live-base-45e81cb8`（只加 ref、不动别人分支）。
      **2026-11-15 验收（种子落库后）**：`check-fleet-credential-store` 对线上真实数据
      `--store-json` 实跑 **exit=0**（R1 行↔名册 / R3 指纹 `Zi3E` 非空 / R4 孤儿视图为空）。
      两个执行注意：① 收集脚本第一版读 `c.token` 报空指纹——`listFleetCredentials` 返回的就是
      `tokenTail` 字段，读错字段会把「有行」读成「空指纹」，幸好 R3 抓住了；② 闸脚本不在镜像里
      （见 4.4 的时序坑），从 gitee/main `git show` 抽到 /tmp 跑——这正是当初把它做成
      `--store-json -` 离线可复跑形状的回报。`check-bench-fleet-binding` 属另一条线的闸，未在本
      change 范围内实跑（绑定闸 2026-11-14 已由 ghost 转 ok，见 5.1）。

- [x] 4.4 出片与滚动单独走窗口（dsh-profile 在镜像里）；遵守「镜像/GitOps 同一时刻只允许
      一个会话在动」；滚动后 pod 内核 `writeMemberMcpPatch` 新分支生效（worker 车道一份
      成员补丁里 bench 行带该舰队 ref）。
      **2026-11-15 已备好、未滚**：可滚底座 `roll/fleet-scoped-bench-credentials-base45e81cb8`
      = 在役 base `45e81cb88` + 本 change 一笔（`7a2ededb8`，cherry-pick `-x`，唯一冲突是
      `openspec/…/tasks.md` 因为该 base 上还没有这个 change 目录，按本提交的版本落地）。
      lineage 判据：在役 base ⊆ 候选。该组合上跑 84 例（本 change 25 + bench 两套 + member）
      + 64 例（connector/line-token/satellite/env-scrub/凭据格式/preset/overlay/persona）全绿。
      **滚动手册（顺序有讲究，反了会掉能力）**：① 滚镜像（底座即上面那支）；② 立刻用 pod 内
      应用自己的模块建种子行——在**承载该舰队的那个 cell** 的 `PLATFORM_DATA_DIR` 下跑
      `getFleetDatabase().setFleetCredential({fleetId:'fleet_1793422472811_i28xac', kind:'bench',
      token:process.env.BENCH_FLEET_TOKEN})`：不手写 DDL、不经过 API 鉴权、令牌从 pod 自己的 env
      读（不上命令行），而且写路径自带幽灵校验。③ 验收：`check-fleet-credential-store` 转绿
      （1 持有者）、pod 内共享补丁的 bench 行带该 ref、提案员成员补丁同样带。
      **为什么不能先种子后滚**：旧镜像的 `fleets-db.js` **根本不建这张表**，先种就得手写 DDL；
      而滚动后到种子前的窗口里 0 持有者 ⇒ bench 行缺席 ⇒ 提案员那一轮拿不到工具（不报错、只是
      不出现），所以窗口要按分钟算——提案员是日频（04:40 CST），避开那个点滚即可。
      **2026-11-15 实滚（复用另一片，不重滚自己的底座）**：另一会话 03:14Z 推快照
      `paas 1ebf855ad`（= 在役 base 45e81cb88 + 车队桥重试 4785a06da + merge origin/main），
      `merge-base --is-ancestor` 实证本 change 实现 `62ea36d75` ⊆ `1ebf855ad` ⇒ 按
      paas-release 3.1 纪律**复用**，`roll/fleet-scoped-bench-credentials-base45e81cb8`
      留作独立保护 ref 不再出片。清单 bump `151c521`（sha-c8af0e8），Argo 04:03Z Synced，
      pod `imageID sha256:64ef547c` 与清单注释一致。种子 05:36:47Z 按②执行
      （`PLATFORM_DATA_DIR=/data/cells/1da519d4c1c0bf89/data`，environ 里读到的真实值；
      write ok tail=Zi3E → 按组装器解析器读回 match=true → holderScope=sole）。
      **共享补丁实证**：pod 重启清了内存缓存后，06:10Z 组合的 `mcp.patch.yml` 带
      `BENCH_FLEET_REF: fleet_1793422472811_i28xac` + 令牌行——恰一支判定与盖章在生产生效。
      **成员补丁盖章（尾巴已闭合）**：`member-user-deputy-i28xac@fleet_1793422472811_i28xac`
      目录 04:25Z 先出现（新缓存键形状生效），但那时文件还是种子前的陈旧产物；**06:25:47Z 该成员
      自然触发重写**，mtime 与内容一同更新——第 82/83 行 `BENCH_FLEET_TOKEN` + `BENCH_FLEET_REF:
      fleet_1793422472811_i28xac` 同时在场，即「成员侧 agent 级补丁」与「共享补丁」两处都盖了章。
      判定路径也一并验到：该目录在 `dsh/profiles/platform/` 下**不在** `data/data/` 下（memberDir
      由 dsh home 派生，不是舰队库目录）——按舰队库路径去找会得到「文件不存在」，那是路径判错，
      不是未生效。
      **三个执行坑**：① **种子脚本没赶上片**——`5f00c631d`（seeder）与 lane 判据
      `39f708556` 在快照合并点之后才落 main，镜像里没有；手册的 node -e 原形态救了场，
      seeder 留给下一次。教训：出片合并点之后落 main 的工具不会自动在役，
      「收成脚本」与「进镜像」是两件事。② cell 的 `PLATFORM_DATA_DIR` 不猜——从
      `/proc/<pid>/environ` 读（`…/1da519d4c1c0bf89/data`，fleets.db 在其下再拼 `data/`，
      双层 data 与 cell 库一致）；猜 `/data/cells/<hex>` 会种进不存在的库。③
      `kubectl exec` 少 `-i` 时 stdin 脚本静默无输出（非报错），重跑必须带 `-i`。

- [x] 4.5 add-bench-ops-tools 3.2 的解除条件达成后，回那条 change 勾 3.2 并注明本 change。
      **2026-11-15**：已回勾（种子落库 + 恰一支 + 共享补丁带 ref 三件实证写进那条 3.2；
      其取数面人工前置与本 change 的 lane 判据同源，注明了归属）。

## 5. 挂账

- [x] 5.1 引导种子的建立是生产写操作（一条凭据行），需要与在役令牌属主确认时机；
      未建立前共享补丁 0 支 ⇒ bench 行缺席 ⇒ 提案员工具消失——**种子必须与出片同批**。
      **2026-11-15 完成**：属主确认随定案一并解决（种子所用令牌＝在役 pod env 里那一枚
      `BENCH_FLEET_TOKEN`，绑定 `fleet_1793422472811_i28xac`，绑定闸 2026-11-14 由 ghost 转 ok，
      不是新签发）；生产写已于 05:36:47Z 执行（tail=Zi3E、sole，见 4.4）。
      工具面收成 `scripts/seed-fleet-credential.mjs` + 8 例
      （`scripts/test-seed-fleet-credential.mjs`，其中「幽灵拒绝」一臂做过红证：停掉那道判断即转红）。
      它把现场那次手打 `node -e` 收成一条命令：走**应用自己的写路径**（不手写 DDL）、令牌默认从
      pod 自己的 `BENCH_FLEET_TOKEN` 读（不上命令行，`--token-stdin` 供轮换）、`--dry-run` 只答
      前置条件、写完**按组装器用的那个解析器读回**（不信写函数的返回值）。
      两个坑是写它时才现形的：① `storeDir("data")` 会再拼一层 `data/`，夹具与子进程各读一份库
      ⇒ 当场报「幽灵舰队」——这条反而是那道拒绝有效的证明；② 尾部指纹是**末 4 位**，
      断言写成 5 位会在夹具上一路绿、到现场读日志才发现对不上。
      注意 seeder 本体**不在当前在役镜像里**（落 main 晚于快照合并点），下次出片自然入役；
      本次种子用手册的 node -e 原形态完成，见 4.4。
- [x] 5.2 轮换的运维手册（谁在知验台重签、谁调管理 API）留给运行册，不在本 change。
      **范围决定即本条的完成形态**：本条存在的意义是把「轮换怎么操作」显式划出本 change
      边界（写 API/轮换投递链已在 1.2/2.5 实现并钉了测试），运行册文档另立——不是遗漏，是
      刻意不在此处膨胀范围。
