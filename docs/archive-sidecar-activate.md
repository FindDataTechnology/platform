# 会话内容存档 sidecar · 部署与激活

面向：客户企业的管理后台管理员 + 一台内网服务器。
目标：让归档通道在**客户自己的环境里**跑起来，数据不出客户边界。

本文只写客户需要做的事。软件内部怎么判、怎么重试，见 `openspec/changes/add-archive-sidecar-delivery/`。

---

## 0. 先确认一件事：这条通道是不是你要的

会话内容存档（官方名：**会话内容存档**，接口 `msgaudit`）的能力与代价：

| | 事实 |
|---|---|
| 拿得到 | 员工与**外部客户**之间的全部消息（文本/图片/语音/视频/文件/链接…） |
| 拿不到 | 两个**未开通席位**的员工之间的聊天 |
| 前提 | 企业必须**已认证**；按**席位**付费；开通入口在企业微信管理后台 → 安全与管理 → 会话内容存档 |
| 员工 | 被存档的员工会在客户端看到提示，**不是静默** |
| 外部客户 | 首次会话需**逐会话同意**（`agree_status`）；不同意的会话**不入库** |
| 保留 | 腾讯只保留 **5 天**。拉取器停 5 天以上，那段就是**永久丢失**，不可补 |
| 法律 | 数据由客户持有，我方不承接数据处理者身份；SDK 与私钥都不经过我方 |

如果上面有任一条不符合你的预期，**先别部署**——尤其"保留 5 天"和"员工可见"这两条，
它们是这个产品形态的硬约束，不是配置项。

---

## 1. 五项激活清单

部署脚本用 `activate --check` 的**退出码**作为闸门：非 0 就不要启动拉取循环。

```bash
node server/archive/cli.mjs activate --check   # 退出 0 = 就绪
```

五项缺任一项都会以具体名字出现在 `blockers` 里：

| blocker | 含义 | 你要做的 |
|---|---|---|
| `archive_not_enabled` | 后台未开通会话存档 | 管理后台开通并购买席位 |
| `private_key_missing` | 未提供 RSA 私钥 | 见下方 §2，私钥只以只读方式挂载 |
| `secret_*` | `secret` 缺失或过短 | 填自建应用的 `Secret`（不是通讯录 Secret） |
| `seat_scope_unset` | 席位范围为空 | 填被存档成员的 `userid` 列表 |
| `sdk_unavailable` | SDK 文件加载失败 | 见 §2，确认 `ARCHIVE_SDK_PATH` 与架构匹配 |
| `sdk_sha256_mismatch` | SDK 文件与固定值不符 | **不要绕过**：重新下载官方文件，或确认你确实换了版本再更新 `ARCHIVE_SDK_SHA256` |
| `egress_ip_mismatch` | 出口 IP 不在后台白名单 | 把实测出口 IP 加进后台可信 IP 列表 |
| `never_checked` / `puller_stalled` | 从未成功拉取 / 拉取器停了 | 见 §4 |
| `history_unrecoverable` | 滞后超过 5 天 | 已不可补偿，只能从当下重新开始 |
| `lag_warning` | 滞后超过 3 天 | 还没丢，但快了 |

---

## 2. SDK 与私钥：两者都由你提供，都不随软件分发

**SDK 不由我们提供，也不允许被转发。** 官方获取路径：企业微信管理后台 → 安全与管理 →
会话内容存档 → 「使用说明 / 开发文档」页内的 SDK 下载；或企业微信开放平台对应文档页。
下载前需同意腾讯的使用约束，**不得随任何产品包分发**。

放在挂载点（示例）：

```
/opt/wecom-sdk/libWeWorkFinanceSdk_C.so
```

并固定其哈希，防止被替换：

```bash
sha256sum /opt/wecom-sdk/libWeWorkFinanceSdk_C.so
export ARCHIVE_SDK_SHA256=<粘贴 64 位十六进制>
```

不填哈希也能跑，但 `activate --check` 会把它标成**未固定**并给出实测值——
这是提示你回填，不是通过。

**私钥**：后台「会话内容存档」页生成 RSA 公私钥对，**公钥上传到后台，私钥留在你这里**。
私钥只以只读方式挂载进容器：

```bash
export ARCHIVE_PRIVATE_KEY=/run/secrets/archive_private_key.pem   # 只读挂载
```

未挂载私钥时通道进入"未配置"，不会崩溃，也不会尝试任何兜底解密。

---

## 3. 环境变量一览

| 变量 | 必填 | 说明 |
|---|---|---|
| `ARCHIVE_ENABLED` | 是 | 设 `1` 表示后台已开通 |
| `ARCHIVE_CORPID` | 是 | 企业 ID |
| `ARCHIVE_SECRET` | 是 | 自建应用 Secret（≥32 字符） |
| `ARCHIVE_PRIVATE_KEY` | 是 | 私钥文件路径（只读挂载） |
| `ARCHIVE_SEAT_SCOPE` | 是 | 被存档成员 `userid`，逗号分隔 |
| `ARCHIVE_SDK_PATH` | 是 | SDK 文件路径 |
| `ARCHIVE_SDK_SHA256` | 建议 | SDK 文件哈希 |
| `ARCHIVE_EGRESS_IP` | 建议 | 你声明的出口 IP，用于与实测值比对 |
| `ARCHIVE_DB` | 否 | 默认 `data/archive.db` |
| `ARCHIVE_PATROL_STATE` | 否 | 巡检差量状态，默认 `data/archive-patrol.json` |
| `ARCHIVE_ALERT_CMD` | 否 | 告警投递命令；不配则只判定不投递（见 §4.2） |

> `secret`、私钥路径都不走命令行参数：参数会留在 `ps` 输出与 shell history 里。

---

## 4. 首次启动与验收

```bash
node server/archive/cli.mjs activate --check     # 五项全绿、退出码 0
```

然后启动拉取循环。拉取入口就是下面这条，**建议每 5 分钟一次**（cron / systemd timer
均可；它跑一轮就退出，不常驻）：

```bash
node server/archive/cli.mjs pull
```

`pull` 先挂 SDK、再向官方逐个问会话的同意状态，然后才决定消息能不能入库。两个前置
条件缺任一项时它**拒绝运行**（退出码 2）而不是降级：

- 缺 `ARCHIVE_CORPID` / `ARCHIVE_SECRET`：同意状态问不出来。此时若照常跑，每条消息都会
  因"未同意"被丢弃，而报告看起来只是"本轮 0 条入库"——把"凭据没配"伪装成"客户不同意"，
  这比不跑危险。
- 缺 `ARCHIVE_SDK_PATH`：拉不了。

单聊的同意必须分清"哪个是企业成员、哪个是外部客户"，靠 `ARCHIVE_SEAT_SCOPE` 反查。
两端都不在席位范围内（或两端都是）时系统**不发请求、不猜方向**，该会话按未同意处理，
并计入输出的 `consent.indeterminate`；这个数长期偏大说明席位范围没配全。

**验收不看接口通不通，只看四组实数**：

1. 生效席位数（后台购买数 vs 实际返回的会话覆盖面）
2. 有消息的会话数
3. 同意会话占比（分子=同意，分母=全部被咨询过的外部客户）
4. 滞后曲线（最后一条消息时间 vs 当前时间）

接口返回 200 但 24 小时内入库为零条，**判为未通过**；此时用 `activate --check` 区分
是"确实没人发消息"还是"通道未就绪"。

### 4.1 读面：命令行与 MCP 工具

存档有两条读路径，都是**只读**的：

```bash
node server/archive/cli.mjs export --dir <目录>     # 导出 JSONL，客户随时能拿走
node server/archive/cli.mjs integrity               # 库自检
```

如果希望 agent 自己按需取用而不是把整库塞进上下文，把 `server/archive/mcp.js` 挂成
MCP server（`mcp.example.json` 里已有 `archive` 条目），它暴露三个工具：

| 工具 | 作用 |
|---|---|
| `archive_conversations` | 列出可读会话（**只含已同意存档的**） |
| `archive_messages` | 取某会话的消息 |
| `archive_search` | 全库检索，默认只搜对方发言（`scope='all'` 才含本方） |

同意边界做在工具层：未同意存档的会话**列不出、取不到、搜不到**，且取消息时会明确
返回「该会话未同意存档，内容不可读」。这不是多余的重复——空数组会让 agent 换个角度
再试，明说它才会停手。

### 4.2 巡检与告警

```bash
# 建议每 5-15 分钟跑一次（cron / systemd timer 均可）
node server/archive/cli.mjs patrol --deliver
```

**退出码就是判定**，监视器不必解析 JSON：

| 退出码 | 含义 | 该做什么 |
|---|---|---|
| 0 | ok | 无 |
| 1 | warn（滞后超 3 天、拉取停滞等） | 看 `active` 里的码 |
| 2 | lost（缺口不可补偿） | 只能从当下重新开始 |
| 3 | degraded（观测不完整，不敢下结论） | **不是正常**：先查拉取器为何没检查 |

两条行为要知道，否则会误判成"告警坏了"：

1. **只在问题新出现时投递**。同一个问题连续多轮只报一次（`opened` 为空即不投递），
   这是刻意的——每轮重发会让人第一天就关掉告警。
2. **数据不全时不宣布恢复**。游标超过 15 分钟没更新、或本轮读取失败，上一轮的告警
   会继续挂着。宁可多报一会儿，也不能把"拉取器挂了"记成"恢复了"。

投递命令从 `ARCHIVE_ALERT_CMD` 读，stdin 收到一段 JSON（`level` / `opened` /
`openedText` / `verdict`）。不配这个变量时巡检照跑、判定照出，只是不投递。

### 4.3 同意变更回调（`msg_audit_approved`）

客户随时可以在微信里改"是否同意存档"。官方把这个变化推成事件到你的接收消息 URL。
**这条路径必须接上**：同意状态有 5 分钟缓存，没有回调时，客户点了"不同意"我们还会
继续往库里写最多 5 分钟——那是合规问题，不是延迟问题。

sidecar 不自己开对公网端口、也不自己实现验签：回调 URL 打在你原有的网关上，由它
完成验签与解密，再把**明文 XML** 交给这条命令：

```bash
curl -s ... | node server/archive/cli.mjs consent-event
```

退出码给网关用：

| 退出码 | 含义 | 处置 |
|---|---|---|
| 0 | 已处理，或明确不是本通道的事件 | 正常（回调 URL 全企业共用，`enter_agent` 之类很常见） |
| 1 | 是同意事件但读不懂（缺字段/状态未知） | 记一条可观测的失败；缓存已失效，下一轮会重新问官方接口 |
| 2 | 配置/读取失败 | 查 `ARCHIVE_DB` 与 stdin |

三条行为要知道：

1. **状态读不懂只失效、不落库。** 既不当成同意（越权存档），也不当成不同意（静默丢弃
   客户会话）——正确做法是让下一次拉取重新问一次官方接口。
2. **认不出是哪个会话就全清缓存。** 缓存 5 分钟就过期，全清代价近乎零；"认不出就什么
   都不做"才会漏掉一次同意变更。
3. **失效是跨进程的。** 回调落在网关进程，清不到拉取进程的内存缓存，所以回调会往库里
   写一条水位（`archive_consent_event`），拉取侧命中缓存前先比这个水位。这也是为什么
   两条命令必须指向同一个 `ARCHIVE_DB`——不同库的回调等于没接。

---

## 5. 停用与取走数据

停用**不会删除任何数据**：

```bash
node server/archive/cli.mjs deactivate           # 打印收据，deletesAnything: false
```

收据里带库路径、字节数、完整性检查结果与各类条数——这是你手里的凭据。

取走数据（开放格式，不需要我们的任何工具）：

```bash
node server/archive/cli.mjs export --dir ./archive-export
```

产出：

```
manifest.json         清单：条数、每个文件的 sha256、覆盖口径
conversations.jsonl
participants.jsonl
messages.jsonl
media.jsonl           （含 sdkFileId，凭它可以重新取回附件）
losses.jsonl          不可补偿的缺口区间
```

每行一个 JSON 对象，`sqlite3`、`jq`、Python、Excel 都能读。也可以直接用标准 SQLite
客户端打开 `data/archive.db`（`node server/archive/cli.mjs integrity` 可先自检）。

**注意**：导出的内容里不含"客户不同意存档"的会话——它们在设计上就没入库，
不是遗漏。清单里的 `coverageNote` 写明了这一点。

---

## 6. 三条不要做的事

1. **不要把 SDK 或私钥打进镜像**。交付前跑一次源仓库审计：
   `node scripts/audit-archive-packaging.mjs`（非 0 即违规），
   镜像层再跑 `find / -name 'libWeWorkFinanceSdk*'` 确认结果为空。
2. **不要用别处的 `secret` 顶替**。通讯录、打卡等应用的 Secret 与此处不通用，
   现象是"能取到 token 但拉不到数据"。
3. **不要让拉取器停超过 3 天**。5 天是硬窗口，超过之后那段永远补不回来，
   而且事后无法区分"没人说话"与"我们没拉到"。

---

## 7. 交付后必须做的三项验收

代码侧能做的验证已经做完（从零部署、断流、并行三套演练都在 `scripts/rehearse-archive-*.mjs`，
随时可重跑）。**下面第 1 项已于 2026-11-12 在真实上产镜像上验过**，第 2、3 项只能在你的环境里做：

| # | 验收项 | 怎么做 | 通过判据 |
|---|---|---|---|
| 1 | 镜像里没有 SDK ✅ **已验（2026-11-12）** | 对构建出的镜像跑 `docker run --rm <img> find / -name 'libWeWorkFinanceSdk*'`（无容器运行时时：`skopeo copy --all` 到 OCI 目录后逐层 `tar -tf` 全扫，更严） | 输出为空。源码层与 git 历史由 `scripts/audit-archive-packaging.mjs` 覆盖。本轮读数见下方 §7.1 |
| 2 | 连续 7 天的四张实数 | 拉取器连跑 7 天后：`node server/archive/cli.mjs acceptance --out <文件>` | 生效席位可算、同意占比分母含"不同意"会话（不是恒 100%）、曲线逐日之和等于总消息数、`verdict.ok=true`。**注意**：报告里"零入库 24h"会判未通过，这是刻意的 |
| 3 | 真 SDK + 真凭据复跑 | 用官方 SDK 与企业自持私钥跑 `activate --check` 与 `pull` | 退出码 0；`pull` 的 `consent.indeterminate` 为 0（非 0 说明席位范围没配全） |

### 7.1 第 1 项的实际读数（2026-11-12，片 `sha-240c595`）

不是为这一项专门出的片，而是这条通道自己的上产片，所以验的就是线上真在跑的那个镜像：

```
镜像      ccr.ccs.tencentyun.com/law-bench/platform:sha-240c595
digest    sha256:12a166ff96247d984c86e5de2bb96f3412757523f3af45329fcaa47b15ad75c2
          hkccr 与 ccr 逐字相等（relay 已回灌）
源真 sha  fadc1934a（BUILD-INFO.json 的 baseCommit，pod 内已核）
层扫      38 层 / 85,244 个条目全扫 → libWeWorkFinanceSdk 零命中
正向对照  app/server/archive/{cli,ingest,mcp}.mjs 三处都在（证明不是空扫）
.pem/key  只出现在 etc/ssl/certs/ 系统 CA 与 pip 自带 certifi/cacert.pem
私钥字样  BEGIN … PRIVATE KEY 命中 4 个文件，全是检测用正则
          （audit-archive-packaging.mjs / test-archive-{rsa,export-and-audit}.mjs /
           既有 server/blueprint-validate.js 的 SECRET_LITERAL_RE），无真钥
线上复核  pod platform-57ccd48db-p9jb8：find / -name 'libWeWorkFinanceSdk*' | wc -l = 0
```

为什么用层扫而不是 `find /`：本机没有任何容器运行时（docker/podman/colima/lima/nerdctl/orb/
finch/buildah 全无）。层扫比 `find /` 更严——合并文件系统里已删除、但仍留在中间层的文件
它也能看见。**空扫与真扫长得一样，所以必须做正向对照**：同一批层里目标代码文件在位、
条目计数非零，上面的零才是真零。

这三项在 `openspec/changes/archive/2026-11-12-add-wecom-archive-ingest/tasks.md` 里记着
（7.1 / 8.1 / 7.2），完成一项就把那一行勾掉。**7.1 已勾**；8.1 与 7.2 仍未勾，因为
"连跑 7 天"和"真 SDK + 真凭据"只能在客户环境里成立。

另外两个数字值得一起记下来，出问题时能省一轮排查：

- `pull` 输出的 `lagBeforePull`：这一轮**之前**就已经断了多久。它和 `lag` 不一样——`lag`
  按拉取后的水位算，刚恢复时会是 ok，而 `lagBeforePull` 才是"我们究竟漏了多久"。
- `pull` 输出的 `keyVersions`：本批消息用到的私钥版本。出现多个版本时，`10007
  （找不到该消息加密版本的私钥）`迟早会来——提前补齐对应版本的私钥。
