# wecom 两条通道上产记录（2026-11-12）

一句话：**会话存档（8 条需求）+ 微信客服（15 条需求）已进线上这一片，但两条通道都还是关的**
——代码在位、路由真挂上、镜像里跑得起来；要开始收消息，还差客户侧凭据。

## 一、这一片是什么

| 项 | 值 |
|---|---|
| 镜像 | `ccr.ccs.tencentyun.com/law-bench/platform:sha-240c595` |
| digest | `sha256:12a166ff96247d984c86e5de2bb96f3412757523f3af45329fcaa47b15ad75c2`（hkccr 与 ccr 逐字相等） |
| 源真 sha | `fadc1934a`（`BUILD-INFO.json` 的 `baseCommit`，pod 内已核） |
| 快照 | `240c595a`；构建 run 43200331968，smoke=boot 通过 |
| 生产线 | `release/cell-session-persona`，`fadc1934a` → `2d2c14fea`（后者只补 7.1 收口文档） |
| 回滚 | `sha-c6cea3b`（清单两处：主容器 + `browser-lane`） |
| 未动 | `platform-demo` 仍 `sha-4091381` |

**冲击面只有交付本身**：线上源 `94c898b01` 是 `fadc1934a` 的祖先，
`git log 94c898b01..fadc1934a` 只有两笔（交付 + 一笔 docs）。今天 14:23 那次滚版
（`sha-4091381 → sha-c6cea3b`，「发布线追上 main，带上门 K 换票」）的内容原样在片里。

代码是按**文件面**落的（93 个文件），不是整分支快进：分支另带着主干当天 20 余笔别人的活
（agent-runner 的 acp-config-dir、小程序 invoice-audit 页、acp 凭据/input-request 的
openspec 归档），那些不是本次批准的范围。

## 二、线上实测：两条通道都在关着

```
deployment/platform 的 58 个 env 里，`KF_*` 与 `ARCHIVE_*` **零命中**
kf 启动日志： [kf-sync] 未启用（KF_SYNC_ENABLED!=1）。手动补拉：node server/archive/kf/cli.mjs sync
```

所以「上产」目前等于「能力在位、默认不动作」。这与设计一致：两条通道都会碰真实客户数据，
默认关是刻意的。

## 三、镜像里真的跑得起来（不只是文件在位）

在线上 pod `platform-57ccd48db-p9jb8` 里实跑：

```
node v25.9.0 / node:sqlite DatabaseSync OK / Python 3.11.2 / OpenSSL 3.0.22
archive activate --check（空库）→ 退出码 1，blockers = private_key_missing, seat_scope_unset, never_checked
  并建出 7 张表：archive_consent_event archive_conversation archive_cursor archive_loss
                archive_media archive_message archive_participant
archive MCP tools/list → archive_conversations / archive_messages / archive_search
kf cli doctor → 退出码 1（unconfigured），并报出「kf 只保留最近 3 天、首次同步前历史不可补」
kf 路由 → 挂载点 /api/archive/kf，7 条 GET：
  coverage inbox conversations messages search media sync-status
find / -name 'libWeWorkFinanceSdk*' | wc -l → 0
```

空库必须被判「未就绪」这条闸在真镜像里也是红的（不是先绿后补），这是这套通道最容易假绿的地方。

镜像层的 SDK 检查没走 `docker run`（本机无任何容器运行时），改用 `skopeo copy --all` +
逐层 `tar -tf` 全扫：**38 层 / 85,244 个条目，`libWeWorkFinanceSdk` 零命中**；正向对照是
同一批层里 `app/server/archive/{cli,ingest,mcp}.mjs` 三处都在（空扫与真扫长得一样，必须对照）。

## 四、要真正开闸，需要补什么

**先说一个已经查出来的硬事实：读面没进线上配置。** 线上 cell 的 `platform-mcp-config`
里 13 个 server，**没有 `archive`**——我们交付的只是 `mcp.example.json`（示例文件）。
所以光开凭据，`archive_conversations / messages / search` 这三个工具**在 cell 里不会出现**。
这是典型的「声明≠挂载」，第 ⑤ 条专门说它。

两条通道在**平台 cell 内**的形态与 `docs/wecom-kf-activate.md` / `docs/archive-sidecar-activate.md`
描述的「客户自己机器上的 sidecar」不同：那边是 env-file + systemd/docker-compose，这边是
Deployment env + Secret。键名同一套（代码读的就是这些）：

**kf（最小可用只要三个）**

| 键 | 必填 | 说明 |
|---|---|---|
| `KF_SYNC_ENABLED` | 是 | 只认字面 `1`。不填则静默不启动、不建库 |
| `KF_CORPID` | 是 | 企业 ID |
| `KF_SECRET` | 是 | **自建应用**的 Secret（不是通讯录 Secret）→ 走 Secret，不进清单明文 |
| `KF_OPEN_KFID` | 建议 | 客服账号 open_kfid；留空自动解析，多账号会明确报错 |
| `KF_DB` / `KF_MEDIA_DIR` | 否 | 库与附件目录；不填附件只记 `media_id` |
| `KF_CORP_VERIFIED` | 否 | 已认证填 `1`，容量上限随之变 2000/5000 |

**archive（除凭据外还需要 SDK 与私钥）**

`ARCHIVE_ENABLED=1`、`ARCHIVE_CORPID`、`ARCHIVE_SECRET`（会话内容存档的 Secret）、
`ARCHIVE_PRIVATE_KEY`（RSA 私钥**只读挂载**）、`ARCHIVE_SEAT_SCOPE`（本企业成员 userid 列表，
决定哪些人参与的会话算「自家」）、`ARCHIVE_EGRESS_IP`（可信出口 IP，与后台配置比对）、
`ARCHIVE_SDK_PATH`（官方 `libWeWorkFinanceSdk_*.so`，客户自己下载，绝不进镜像）、
可选 `ARCHIVE_SDK_SHA`、`ARCHIVE_DB`、`ARCHIVE_PATROL_STATE`、`ARCHIVE_ALERT_CMD`、
`ARCHIVE_SEATS_PURCHASED` / `ARCHIVE_SEATS_EFFECTIVE`（验收要算席位差）。

顺序建议：**kf 先开**（只要三个键，验证的是 token 与解析），archive 后开（多一道私钥 + 出口 IP +
员工同意，任一处不对 `activate --check` 会点名）。两者都先在单个 cell 上开、跑够一天再放大。

### 4.0 第 ⑤ 件：把 archive 读面加进线上 mcp.json

实测线上 `platform-mcp-config` 的 13 个 server 里没有 `archive`（有 connector / facet-market /
paper-trading / wire-ops / lex-ops / wanxing-ops / fd-erp-ledger-mcp / actions / fleet …）。
`mcp.example.json` 只是**示例**，不会自动进 cell。要读面生效，得往那个 configmap 的
`mcp.json` 里加一条（与现有 stdio 型条目同形，例如 `actions` 就是
`{"command":"node","args":["server/actions-mcp.js"]}`）：

```json
"archive": {
  "command": "node",
  "args": ["server/archive/mcp.js"],
  "envRefs": ["ARCHIVE_DB"]
}
```

注意两点：

- **`envRefs` 里的 `ARCHIVE_DB` 必须在 platform deployment 上也有值**（第 ③ 条加的
  `/data/data/archive.db`）。dsh 子进程会擦除形似凭据的环境名，`ARCHIVE_DB` 不属于那类，
  但仍要显式转发才拿得到。
- 这条可以在开凭据之前就加：库里没有数据时三个工具返回空列表（同意边界做在工具层，
  没同意的会话列不出），不会报错、不会写库。而 `ARCHIVE_CORPID/SECRET` **不需要**给读面
  ——读面只读本地库。

kf 的读面不需要这一步：它的 7 条 GET 路由是 `createKfRoutes` 直接挂在 `server.js` 上的
`/api/archive/kf`（已在线上 pod 里数出来 7 条），不走 mcp.json。

### 4.1 一个必须提前知道的差别：kf 自己会跑，archive 不会

两条通道的驱动方式**不一样**，照同样的方式开会出现「开着但一动不动」：

| 通道 | 谁在周期性调它 | 依据 |
|---|---|---|
| kf | **进程内调度器**，`server.js` 里 `maybeStartKfSyncJob` 挂的；`KF_SYNC_ENABLED=1` 即自跑 | `server/archive/kf/scheduler.js`（串联定时器而非 `setInterval`，慢一轮不会叠加） |
| archive | **没有任何进程内调度**。`cli.mjs pull` 的注释原文：「这是 sidecar 的定时入口（cron / systemd timer）」 | `server/archive/cli.mjs:231` |

所以 archive 在 cell 里开闸，必须**同时**给一个 CronJob（仓里已有同型先例：
`all-services/prod/registry-credential-renewal.yaml` 就是用平台镜像跑 `node /app/scripts/…`）：

```yaml
# 与 Secret/env 同一次提交里落地；单独提前建会让它每 5 分钟失败一次
apiVersion: batch/v1
kind: CronJob
metadata: { name: wecom-archive-pull, namespace: fd-prod }
spec:
  schedule: "*/5 * * * *"          # 官方保留 5 天，5 分钟一轮的余量足够
  concurrencyPolicy: Forbid        # 一轮没跑完不许叠下一轮
  successfulJobsHistoryLimit: 3
  failedJobsHistoryLimit: 3
  jobTemplate:
    spec:
      backoffLimit: 0
      template:
        spec:
          restartPolicy: Never
          containers:
            - name: pull
              image: ccr.ccs.tencentyun.com/law-bench/platform:sha-240c595
              command: ["node", "/app/server/archive/cli.mjs", "pull"]
              # env 与 platform 那两处同源（Secret + configmap），私钥与 SDK 用只读挂载
```

配套还建议一个 `patrol`（同样每 5 分钟，`--deliver` 才投告警）：**没有它，「没人拉」这件事没人说**
——`patrol` 会判 `puller_stalled` / `history_unrecoverable`，但它自己也得有人调。
两者都退出码非零时 Job 会红，正好当监视信号。

**这两个 Job 已经写好了**，放在 infra 仓的 `all-services/prod-pending/wecom-archive-pull.yaml`
（`ddc08c2`）。放 pending 是因为 Argo 只盯 `all-services/prod` 等四处，所以现在建上去不会生效；
开闸时 `git mv` 进 `all-services/prod/` 即可。文件头写着开闸四件事和两个坑：

- **hostPath 是节点本地的**：platform 的 `/data` 是 `/opt/platform`，pod 在 cheap-7。
  Job 落到别的节点 → 那边 `/opt/platform` 是另一个目录，pull 写进一个谁也读不到的
  「幻影库」，而每一轮都报成功。所以 Job 里写死 `nodeSelector: kubernetes.io/hostname: cheap-7`。
- **读面只要路径、不要凭据**：platform deployment 只加 `ARCHIVE_DB=/data/archive/archive.db`
  （MCP 的 `archive_*` 工具跑在平台 pod 里，只需知道库在哪）；`ARCHIVE_CORPID` / `ARCHIVE_SECRET` /
  私钥只有 Job 需要。

> **为什么不给 archive 也加进程内调度**（这条结论我改过一次）：kf 有进程内调度是因为它
> **不需要任何二进制**；archive 需要客户的 SDK `.so` 与 RSA 私钥，进程内调度会把这两样
> **常驻**在一直跑的平台 pod 里，而 Job 形态只让它们出现在几分钟的短命 pod 里。所以
> 「kf 一个开关自洽、archive 天生两个开关」不是偷懒，是凭据形态决定的。

### 4.2 第 ⑥ 件：撤回同意的通知怎么进来（2026-11-13 补，原清单漏了这一件）

开闸只配上面五项，会得到一个**开着但不合规**的通道：客户随时可以在微信里把「同意存档」
改成不同意，企微会推一条 `MsgType=event, Event=msg_audit_approved` 到应用的「接收消息 URL」。
这条通知此前在 cell 里**无处可达**——

- 解码逻辑在位：`server/archive/consent-event.js` 的 `applyApprovalEvent`（失效缓存、写跨进程
  水位、必要时落 `agree_state`）；
- 但它只被 `server/archive/cli.mjs consent-event`（读 stdin 明文 XML）调用，cell 里没人喂它；
- 平台确实有一条真验签入口 `/api/bots/webhook/<botId>/<secret>`，可当时适配器
  `server/bots/wecom.js` 是 `if (MsgType !== "text") return null`，事件被当「非文本」丢掉，
  路由只回 200 并打一行 `non-text payload ignored`。

后果不是延迟，是**合规**：同意缓存 TTL 5 分钟，撤回之后最多还会继续入库 5 分钟。
已由 `fix-archive-consent-callback-ingress` 修掉（事件经同一验签入口交给存档侧，只写库与水位；
存档侧故障不外溢成 5xx）。**开闸时因此多一件必做的事**：

| # | 做什么 | 判据（做不到会怎样） |
|---|---|---|
| ⑥ | 把企微自建应用的「接收消息 URL」配成 `https://<平台域名>/api/bots/webhook/<botId>/<secret>`（与 bot 车道同一条），Token / EncodingAESKey 与该 bot 的凭据一致 | 客户撤回同意后库里 `agree_state` 仍是 `agree`，日志里出现 `inbound event msg_audit_approved → {...persisted:false...}` 或干脆出现 `non-text payload ignored` |

**绑定的适配器必须是"认得事件"的那一个。** 平台侧 bot 的类型决定事件会不会被交出来：

| bot 类型 | 事件回调 | 说明 |
|---|---|---|
| `wecom`（自建应用） | 交出明文 XML | **推荐**：`msg_audit_approved` 能精确落到会话与状态 |
| `wecom-bot`（智能机器人） | 交出事件名；XML 世代带明文，JSON 世代不带 | 兜底可用：JSON 世代认不出字段，只落一次**全局**水位（下一轮对所有会话重查官方接口）——方向安全，代价是一次全量重查 |
| 其他（`feishu` / `wechat-oa` …） | 无 | 事件仍按非文本丢弃 |

所以开闸时那条「接收消息 URL」要配在**自建应用**上（第 ① 件拿的也是自建应用的 Token/AESKey）。

验收这一件的最小动作（不需要真客户）：

1. 让运维在客户后台把 URL 配好并点「保存」（企微会先打一次 GET 握手，日志应有
   `handshake verified and echoed`）；
2. 用一个测试会话走一次「同意 → 不同意」，然后
   `SELECT agree_state, updated_at FROM archive_conversation WHERE conversation_id='<群 id>'`
   并 `SELECT * FROM archive_consent_event`——两处都要跟着变，**不是**等 5 分钟才变；
3. 反向对照：把应用的 Token 改错一个字符再发一次事件，日志应是
   `rejected an unverified event`（403），而不是静默 200。

> 这条与第 ⑤ 件是同一类：**代码在位 ≠ 配置在位**。「存档能拉数据」证明不了「撤回能被接住」，
> 两者的失败长得很不一样——前者是空表，后者是表里有不该有的数据。



## 五、开闸后按什么判「真的在工作」

| 面 | 判据 |
|---|---|
| kf | `GET /api/archive/kf/sync-status` 报 `running:true`；`kf cli doctor` 退出码 0；首轮 `sync` 后 `admitted > 0`（等于 0 要区分「没人聊」与「解析全丢」，看 `verify-shape`） |
| archive | `archive activate --check` 退出码 0；`pull` 的 `consent.indeterminate = 0`；`lagBeforePull` 才是「究竟漏了多久」；`keyVersions` 出现多版本时要提前补私钥，否则 `10007` 迟早来 |
| 7 天验收 | `cli.mjs acceptance --out <文件>` 四张实数；同意占比**分母必须含不同意的会话**（恒 100% 是分母被做小了）；「零入库 24h」故意判未通过 |
| 读面 | MCP `archive_conversations / archive_messages / archive_search` 能列出并有内容；未同意的会话**列不出、取不到、搜不到**，且取不到时明说原因（空数组会让 agent 换个角度重试） |

## 六、两件不能等的事

1. **kf 只保留最近 3 天**。开闸晚一天，那天的消息永久缺失，补不回来。所以 kf 要开就尽早，
   且开之前不要指望「以后能回补」。
2. **archive 需要客户在企微后台开启「会话内容存档」且员工同意**。没同意就没有数据，
   这不是代码能绕的；同意状态变化要走回调（`consent-event`），撤回后新消息不得再入库
   （从零演练第 ⑥ 关专门验这条）。

## 七、仍未勾的两项

`openspec/changes/archive/2026-11-12-add-wecom-archive-ingest/tasks.md`：

- **7.1 已勾**（镜像层实测，见上）
- **8.1 不勾**：连跑 7 天的四张真数，只能在客户环境里成立
- **7.2 不勾**：真 SDK + 真凭据复跑 `activate --check` / `pull`

造出来的数据与压缩的时间轴都不能冒充这三项，所以宁可挂着。

## 八、验收环境：我们自己的企微跑不了这两条（2026-11-12 实测）

试图用自家企业做验收，结果是**这个 org 两个通道都没有权限面**，所以验收必须换企业：

```
企业        寻数科技  ww3a6ce5d3c100bf94
形态        2026-10-13 创建 / 3 名成员 / 2 部门 / **未认证**（3/1000）
自建应用    只有「消息推送」与「Zhiyu」（AgentId 1000002）
后台路由    全量 13 条，无任何 kf 项：
            #/index #/aiAssistant/index #/aiHelper/list #/dataZone/home #/aiCredits/index
            #/apps #/log/appTab #/app/workbenchEditor/index #/corpChain/index
            #/business/mall/index #/securityManage/general #/manageTools #/profile
历史路由探测 #/kf/index #/kfmanage/index #/wxkf/index #/appswitch/kf
            #/customer/index #/kfsetting/index —— 六个全部无 kf 字样
高级功能页  只有邮件等付费项，无「微信客服」、无「会话存档」
```

结论：

- **kf 起不来**不是因为缺 Secret，而是**这个 org 没有开通微信客服**（没有 `open_kfid`，
  `listAccounts` 只会回空）。开通入口在它的控制台里根本不存在。
- **archive 起不来**是因为会话存档是付费产品，未购买。

### 8.1 另一个必须知道的事实：Secret 在网页里读不出来

自建应用 Secret 那一行的结构是：

```html
<a class="js_sendSecret" href="javascript:;">View</a>
```

`js_sendSecret` 表示点「View」是把 Secret **发送到管理员的企业微信客户端**，不在浏览器里展开。
所以"点一下再读页面"这条路走不通，Secret 只能由管理员从企业微信 App 的消息里转达。
（这也意味着：抓页面/读 DOM 那类做法在企微这里天然无效，别再试。）

### 8.2 已经用真接口验过的那部分（不需要凭据）

用真 corpId + 故意错的 secret 打了一次线上接口，验的是"我们的客户端在真上游上怎么表现"：

```
请求    GET/POST qyapi.weixin.qq.com/cgi-bin/gettoken (corpid=ww3a6ce5d3c100bf94, secret=故意错)
上游    errcode=40001 invalid credential, hint: [...], from ip: 163.125.207.18
我们的   退出码 1，并打印「优先核对 corpid/secret 是否属于同一个自建应用」
输出     不含 access_token、不含 secret（已 grep 确认 0 命中）
```

这条覆盖了"本地桩全绿、真接口形状不同"那类风险的一半：**端点可达、错误码映射对、失败姿态对**。
另一半（成功路径的字段形状 `next_cursor` / `msg_list` / `send_time` 秒级）仍然只能在有 kf 权限的
企业里跑 `kf-verify-real.mjs` 才能证。

⇒ 要验收 kf/archive，请给一个有「微信客服」的企业（客户的，或你另一个已开通的企微）；
archive 还需该企业已购买会话存档并有员工同意。自家这个 org 不具备条件。

## 九、出片时以哪条线为准（2026-11-13 差点踩中的地雷）

**结论先说：出片源不是「哪条分支叫 release」，而是"线上正在跑的那个镜像的源提交"**，而且必须
**在你准备出片的树上逐字存在**——否则出片就是把别人已上线的修复静默回退。

### 9.1 当晚的实际形状

| 参照 | sha | 说明 |
|---|---|---|
| 线上镜像 | `sha-6cef9fc` | 源提交 `6cef9fc60` |
| 本仓 `feat/wecom-archive-ingest` | `e7c05f0fd` | 含 wecom 全部工作 |
| 本仓 `release/cell-session-persona` | `70f7a9896` | 名字叫"生产线"，但**不是**线上来源 |
| 出片线 `fix/fleet-attribution-admission` | `e35a0e84c`（当晚被 rebase 过两次） | 线上真正来源 |

`git merge-base --is-ancestor 6cef9fc60 <我的任一条线>` 两条都是 **false**。若按名字判断（"release 就是生产线"）
直接出片，会把别人两笔 fleet 修复整体回退——而本地测试全绿、静态闸全绿，**只有线上会出现回归**。

### 9.2 三步判据（照做，别靠分支名）

```bash
# ① 线上真值：生产 deploy 实际跑的 tag
kubectl --context cheap-ts -n fd-prod get deploy platform \
  -o jsonpath='{.spec.template.spec.containers[*].image}{"\n"}'

# ② 该 tag 的源提交：镜像仓那次出片的快照里写着（BUILD-INFO.json 的 baseCommit）
#    或 gh run view <run> --json headSha / 清单注释里的"源真 sha"

# ③ 源提交是否在你的出片树里（不在地判"没分叉"）
git merge-base --is-ancestor <源sha> <候选tip> && echo 可出片 || echo 会回退，停手

# ③' 若 ③ 为 false：别只看 sha（远端会被 rebase），**比树**——删除数必须为 0
git diff --name-status <源sha> <候选tip> | awk '{print $1}' | sort | uniq -c
```

2026-11-13 实测：`6cef9fc60 → e35a0e84c` 是 **14 增 / 25 改 / 0 删** ⇒ 新 tip 严格包含线上内容，
且 live 线已把 wecom 两笔 rebase 进去，于是从那棵树出片，两个方向的修复都在。

> 反过来讲：`D` 计数非 0 就**不是**"远端更新"，而是"这棵树里少东西"。此时不要找理由说服自己
> （"那些是旧文件"），要在独立 worktree 里把缺的内容补上再出片。

### 9.3 公开快照的两道闸（本片已修，其他人下次不必再撞）

2026-11-13 出片时快照闸停机两次，都按既有模式修在 live 线（`a6a9afcd2`）：

- **forbidden-pattern 10 处**：`docs/wecom-two-channels-golive-2026-11-12.md`（本文件，含 cheap-7
  与内网 registry）、`docs/archive-sidecar-activate.md`、`docs/personal-staff-runbook.md`、
  `scripts/test-kf-api.mjs`、`scripts/test-kf-doctor.mjs`（真实出口公网 IP）⇒ 已进
  `make-public-snapshot.mjs` 的 `EXCLUDE_PATHS`（按类排除，不改字符串——改了会让
  "拿这个 IP 去加白名单"这条断言失去意义）。
- **gitleaks 3 处**：`scripts/test-archive-credential-redaction.mjs`（故意做成凭据形状的 canary）、
  `scripts/test-archive-rsa.mjs`（固定 2048 位**测试**密钥对 + 用它加密的已知密文）⇒ 已进
  `.gitleaks.toml` 的 paths allowlist。

两处都**真跑过一遍快照**验证（exit 0、2349 个文本文件零命中、gitleaks clean），不是只改文本。

### 9.4 `platform-demo` 仍在更早的片上（待裁决）

匿名评审沙箱 `demo.finddatatech.cloud` 的镜像是 `sha-4091381`，而 `platform` 已到 `sha-6bd83e7`。
它历史上一直跟随（`5c310de → 83fd47a → f34ed77 → 9aa0325 → 4091381`），最近两片没跟。
要不要现在跟上，取决于**微信评审窗口是否在飞**——改对外评审面不该由出片顺手做，需明确决定。
注意：`platform-demo` 是 `AUTH_MODE=none` + `emptyDir` + 无 archive 凭据 ⇒ 本片改动在它上面是
no-op，跟上与否都不会因本片出错。
