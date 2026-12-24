# 边缘反代（cheap1 Caddy）纳入版本控制

`/etc/caddy/Caddyfile` on **cheap1** 是约 42 个公网域名的唯一入口。2026-11-23
之前它**不在任何仓库里**，CI 也从不比较它 —— 这就是那天 `paas.finddatatech.cloud`
登录故障能发生并存活的原因：

> 它被反代到 `:31500`（lawcraw）而不是 `:31870`（真 Platform）。
> **两个服务都返回 `<title>Platform</title>`**（lawcraw 是旧 Platform 的 fork），
> 所以看首页判断会得出「一切正常」；只有 `curl /api/config` 能区分
> （真 Platform 回完整 JSON，lawcraw 回 `{"error":"unauthorized"}`）。

## 用法

```bash
tools/edge_caddyfile.sh check   # 线上 vs edge/Caddyfile 比对；漂移 exit 1
tools/edge_caddyfile.sh pull    # 把线上拉进仓（改完审阅再提交）
tools/edge_caddyfile.sh apply   # 校验 → 备份 → 安装 → 重启 → 再比对
```

`check` 是**以前缺的那道闸**：它让「线上跑的和仓库里写的不是同一份」变成一个
会响的信号，而不是等某天用户登不进去。

## 第二个实例：auth 入口（:8444）

边缘机上有**两个** caddy，职责不同：

| 实例 | 配置 | 监听 | systemd |
|---|---|---|---|
| 主入口 | `edge/Caddyfile` → `/etc/caddy/Caddyfile` | `:8080`（40+ 站点） | `caddy.service` |
| auth 入口 | `edge/auth-caddyfile` → `/etc/caddy/auth-caddyfile` | `127.0.0.1:8444` | `caddy-auth.service` |

拆开的原因只有一个：这一跳必须**固定**带 `X-Forwarded-Proto: https`。Logto 生成
discovery 时只认这个头（即使已经设了 `ENDPOINT=https://auth.finddatatech.cloud`
也不管用），缺了它 discovery 里全是 `http://` 端点，浏览器按混合内容把登录直接
拦掉。主 Caddy 上没有这个头，所以 auth 的两个站点块只做 ACME + `reverse_proxy
127.0.0.1:8444`，真正的反代和 header 在 8444 实例里。

2026-12-21 的登录不可用是**三层叠加**，每一层单独看都能解释 502/404：

1. 雷池（WAF）里 auth 两个域名从来没建成站点，tengine 只剩一条孤儿
   `IF_backend_99` 指到 detector → 公网 502。
2. 把域名塞进 31 号站（`mgt_website` id=31）后仍 404 —— 31 号站除了
   `server_name`，还有一条 host 白名单正则（`if ($host !~* ^(...)$)` →
   `rewrite /.safeline/not_found_page`）。只加 `server_name` 不改正则，请求照样
   被改写到 WAF 的 404 页。
3. 过了 WAF，主 Caddy 只代理 `/.well-known/*` 和 `/oidc/*` 两个前缀
   （`/sign-in` 直接落到兜底 `respond 404`），且回源写死成不可达的
   `100.64.0.3:3001`。这一层的活配置和文件已经漂移了 4 天：文件里是
   `respond 404`，内存里还是旧的能用的路由（`admin localhost:20198`，没人对着
   `check` 跑过）。

现在的形态：ACME webroot 仍由主实例服务（`/var/www/acme`，cheap-3 通过 sshfs
写），其余整站交给 8444；8444 回源 `100.64.0.8:31922` / `100.64.0.15:31922`
（管理台 `32386`），两台节点互为备份。

`check` 比对 `edge/auth-caddyfile`；`apply` 安装它并 **restart** `caddy-auth`
（该实例故意 `admin off`，不给运行期改活配置的口子；重启只影响 auth）。
systemd 单元在 `edge/systemd/caddy-auth.service`，缺失时 `apply` 会自动装。

雷池（WAF）侧仍不在本仓，但已确认 **DB 才是真源**：auth 两个域名写进
`mgt_website.id=31.server_names`（和主入口同一个 upstream `172.222.222.1:8080`，
语义上就该同站，不必另开站点），再用 `mgt-cli gen-tengine-website` 从 DB 重新
生成 `IF_backend_31` —— 与手改后的线上文件**逐字节一致**（`server_name` 与
host 白名单正则都对上了），孤儿 `IF_backend_99` 也没有被重建。所以容器里的手改
不是临时补丁，它就是生成器的产物；DB 里留住这两行，重建不会丢。
2026-12-21 的配置备份：宿主 `/tmp/edge-conf-backup-20261221/sites-enabled/`。

## 重启后的启动顺序（edge-caddy-boot-order，2026-12-14 事故）

主 Caddy 监听 `100.64.0.11:9000`（reverse-tunnel 的 9101-9103 上游）。边缘机重启
时，`tailscaled.service` 变 active **不代表** tailscale0 已拿到 100.64.0.11；
Caddy 在那个窗口里启动就会 `bind: cannot assign requested address` 然后停摆
（2026-12-14 实测 18 分钟全站 500，`Restart=always` 也没触发）。

修复是 drop-in `edge/systemd/caddy.service.d/10-tailscale-bind-readiness.conf`
（装在 `/etc/systemd/system/caddy.service.d/`）：

- `ExecStartPre` 轮询 `ip -4 addr show tailscale0` 里出现 `100.64.0.11/`（尾斜杠
  锚定地址边界，不会误配 `100.64.0.110`），最多等 120s（超时仍启动——起在旧地址
  被探针报红，好过永久停在 activating）；
- `TimeoutStartSec=150`：cheap1 的 `/etc/systemd/system/caddy.service` 是手写单元
  （`Type=simple`、没设启动超时），`systemctl show` 实测吃默认 `TimeoutStartUSec=1min 30s`——
  不抬到 150s 的话 `ExecStartPre` 在第 90s 就被 systemd 杀掉，120s 就绪等待永远走不完；
- `Restart=always` + `RestartSec=5`；
- `StartLimitIntervalSec=0` 解除启动频率限制（默认重试几次就 failed，不再尝试）；
- `After=tailscaled.service` + `Wants=tailscaled.service` 在 drop-in 里再钉一遍：那个
  手写单元不在本仓，重写/换包时不能把启动顺序依赖一起弄丢（现网单元两行都在，drop-in
  合并幂等）。

装/验：

```bash
# 0) 判真源：仓里这份对不对，不由「文件里有没有 ExecStartPre 字样」决定
python3 -I tools/edge_caddy_boot_probe.py --lint-git-ref \
    origin/main:edge/systemd/caddy.service.d/10-tailscale-bind-readiness.conf
# ↑ 0=真会等地址 / 1=装上等于没装 / 2=判不出；不带值时 = gitee/main:<同一路径>
#   2026-12-24 实测：gitee/main tip 20eea9b2 上仍载 0481cca5 那份 → rc=1，RED 六条
#   （尾斜杠 / exit 0 / After= / Wants= / TimeoutStartSec /「只调用 ip 0 次」），
#   说明见下一节。2026-12-25 复测 gitee/main tip d1d8b5ee（+origin/main 同一 sha）仍是
#   0481cca5 那份 → 同样六条 RED：本仓工作树里的加固版**尚未落到真源**。真源不变绿之前
#   装它等于没装；「文件里有 ExecStartPre 字样」这条判据对 0481cca5 是绿的（它只 grep
#   字样，看不出内层脚本被 systemd 解析链切碎），判真源请认 `--lint-git-ref` 的退出码。

# 1) 装机前跑本地这份
python3 -I tools/edge_caddy_boot_probe.py --lint-dropin \
    edge/systemd/caddy.service.d/10-tailscale-bind-readiness.conf
# ↑ 0=这段 ExecStartPre 真会等地址 / 1=装上去等于没装 / 2=判不出（读不到文件）
#   在 paas 工作树根跑时不必手写前缀：不给值时探针先试 `edge/…`，再落到仓里的
#   `fd-infra-deploy/edge/…`（Tide 提交的正是这份 vendored 副本）；两处都没有才 rc=2。

# 1b) 前置件：drop-in 的兜底是 `|| … ; exit 0`，`timeout`/`ip` 缺失会被它静默吞掉 →
#     退化成「不等地址直接起」（与事故同形，且不报红）。2026-12-24 实测 cheap1：
#     /usr/bin/timeout、/usr/sbin/ip。
ssh cheap1 'command -v timeout; command -v ip; sh -c "timeout 1 true" && echo timeout-ok'

# 2) 先对账实机已有的手写 drop-in。cheap1 上 2026-12-23 手写过一份
#    /etc/systemd/system/caddy.service.d/10-wait-tailscale.conf（文件名不同、干的也是等地址）。
#    systemd 会把**所有** drop-in 的 ExecStartPre 串起来逐个跑，直接 cp 下去就是两条并联，
#    其中一条还是坏的。同义就删旧的，留仓里这份做唯一真源：
ssh cheap1 'ls -l /etc/systemd/system/caddy.service.d/'
ssh cheap1 'cat /etc/systemd/system/caddy.service.d/10-wait-tailscale.conf'   # 确认它只是等地址
ssh cheap1 'sudo rm /etc/systemd/system/caddy.service.d/10-wait-tailscale.conf'
sudo install -d /etc/systemd/system/caddy.service.d
sudo cp edge/systemd/caddy.service.d/10-tailscale-bind-readiness.conf /etc/systemd/system/caddy.service.d/
sudo systemctl daemon-reload && sudo systemctl restart caddy

# 3) 装完必须只剩一条 ExecStartPre —— 并联是本 change 最容易的误装形态
ssh cheap1 'systemctl cat caddy | grep -c "^ExecStartPre="'                     # 期望 1
ssh cheap1 'systemctl show caddy -p TimeoutStartUSec -p RestartUSec -p StartLimitIntervalUSec'
#   期望 TimeoutStartUSec=2min 30s（=150s）/ RestartUSec=5s / StartLimitIntervalUSec=0

python3 -I tools/edge_caddy_boot_probe.py --selftest    # 5 判据 + 6 传输 + 6 退出码 + 6 解析 + 3 实跑
                                                       # + 4 实跑判据 + 2 超时放行 + 7 ref 解析 + 2 lint 入口
                                                       # + 4 默认路径解析 + 6 lint-git-ref 端到端（真 git 仓：
                                                       #   坏夹具 rc=1 / 好夹具 rc=0 / 缺 ref·缺文件·坏 spec·
                                                       #   选项注入 rc=2），无需 ssh
python3 tools/edge_caddy_boot_probe.py --host cheap1    # 0=绿 1=红 2=判不出
```

### 为什么「文件里有 ExecStartPre」不等于「它会等」

systemd 解析 `ExecStartPre` 是三步（systemd.service(5) / `extract_first_word`）：

1. 对值做 **C 反转义**（`\"` → `"`，`\\` → `\`）；
2. 按它**自己的**引号规则切 argv（单/双引号只成组、引号自身去掉）；
3. `execve(argv)` —— **不会把切出来的字符串再交给 shell 解析**。

所以 `/bin/sh -c '<脚本>'` 里若用 `\"` 包内层模式串，就死在①：内层引号被吃成裸 `"`，
第②步切出来的 inner 脚本破损，`sh -c` 报 `syntax error: unexpected end of file`，
`||` 分支打印告警后照常启动——**等待循环一次都不跑**。它 rc=0、日志只有一行 warn，
看起来一切正常，实际等于没装。`sh -n` 也抓不到：坏的是内层，外层语法成立。

现役 `0481cca5`（gitee/main）那份正是这个形态。不用 checkout，一条命令就能把真源判红：

```bash
$ python3 -I tools/edge_caddy_boot_probe.py --lint-git-ref      # 默认 = gitee/main:<drop-in 路径>
lint-git-ref: RED — 就绪脚本里没有 100.64.0.11/（尾斜杠锚地址边界），会把 100.64.0.110 误配成 100.64.0.11 而放行
lint-git-ref: RED — 超时后没有 exit 0 放行路径：…
lint-git-ref: RED — Unit 的 After= 没钉 tailscaled.service：…
lint-git-ref: RED — Service 缺 TimeoutStartSec：手写单元实测吃默认 TimeoutStartUSec=90s，…
lint-git-ref: RED — 等待循环没跑起来：只调用 ip 0 次（要 ≥3）——内层脚本在 ExecStartPre 的解析链上被切碎
lint-git-ref: 说明 — 这段脚本 sh -n 是绿的（外层语法成立），坏在内层 `sh -c`，只能靠实跑抓；
              实跑 stderr: '100.64.0.11; do sleep 1; done: -c: line 1: syntax error: unexpected end of file'
$ echo $?   # 1
```

判法因此分两段：先静态查结构与取值（`100.64.0.11/` 尾斜杠锚地址边界、`timeout` 上限、
超时后 `exit 0` 放行、`After=`/`Wants=` 钉 `tailscaled.service`、`StartLimitIntervalSec=0`、
`Restart=always` + `RestartSec`、`TimeoutStartSec` ≥ 就绪上限 + 30s），再用桩 `ip` **实跑**
「地址已在」与「第 3 次调用才就绪」两态，要求分别 ≥1 / ≥3 次 `ip` 调用且退出 0——`calls`
才是「等没等」的唯一读数。实跑同时桩掉 `timeout`：宿主有没有 coreutils 不该改变判定，
上限本身由上一条静态判据管。第二段实跑专门证「撞上限也放行」：桩 `timeout` 直接返回
124，脚本必须仍以 0 退出（`|| …` 那一跳的实测；去掉兜底的那份会红）。

探针 `tools/edge_caddy_boot_probe.py` 判三件事：`is-active caddy`、admin 端点
`localhost:20198/config/` 出 200、tailscale0 真的带着 `100.64.0.11/`（按 CIDR
前缀匹配，`100.64.0.110` 不算）。只看 `is-active` 判不出 12-14 的失败形态（服务
active、监听没起来）。ssh 传输失败或远端命令缺失（含探针中途掉线）退出码 2 =
判不出，不冒充通过也不谎报服务红。

判 drop-in 本身也走同一条判据，不用 checkout 就能判真源：`--lint-dropin <本地文件>`
判工作树里那份，`--lint-git-ref <ref>:<path>` 直接从仓里取 ref 上那份内容，两者都
进同一个 `lint_text`（静态取值 + 桩 `ip` 实跑），不会出现「判本地一套逻辑、判真源
另一套」；`lint_from_git` 这一跳（真 git 仓取内容）也在 `--selftest` 里有端到端夹具
（坏夹具 rc=1 / 好夹具 rc=0 / 取不到判不出 rc=2），免得判真源的链自己断了还全绿。

探针目前只有手跑入口，尚未登记进 `tools/chain-probes.json` 的定时读者（
`state: probe_only` 口径）：只按「探针 + 夹具自证」引用，不按定时巡检闭环宣称；
登记读者并成功跑过一轮后再升级口径。安装 drop-in 与重启边缘机后 5 分钟内复验
（`caddy active` + 全域名 200）属于环境门，不在本机代验。

## 纪律

- **改端口前先对 `PORTS.md`**；改完立刻 `curl /api/config` 验一次（不是看首页）。
- 主 `caddy.service` 的 admin API 只监听 `localhost:20198`（`edge/Caddyfile` 里
  `admin localhost:20198`，探针的 `/config/` 判据就靠这条），但**没有 config watch**：
  `reload` 静默无效，改活配置必须 `systemctl restart caddy`（脚本已这么做）。
  auth 实例（`caddy-auth.service`）是 `admin off` —— 那边连 localhost 的 admin 都不给，
  探针的 admin 判据只对主实例成立。
- `apply` 会先 `caddy validate`，再把旧文件备份成 `Caddyfile.bak-<时间戳>`
  留在主机上；验证失败就什么都不装。
- **凭据不进这个文件**。它可以点名环境变量（如注释里的 `MCP_HTTP_TOKEN`），
  但绝不写值；`pull` 会用正则拦下疑似真实凭据。

## 第二道闸：上游端口 ↔ 台账对账

`check` 只保证「线上文件 == 仓内副本」；它**说不出这份文件对不对**。今晚那次
事故正是后者：文件是"对"的（线上跑的就是它），但把 `paas` 指到了 lawcraw。

```bash
python3 tools/check_edge_upstreams.py           # 全量报告
python3 tools/check_edge_upstreams.py --quiet   # 只打问题
```

它做两件事：

1. **每个上游端口都得在 `PORTS.md` 里有行**（那是 cheap 集群端口归属的唯一台账）。
   例外按**主机 IP** 豁免并写明理由 —— 例如 `100.64.0.4`（广州 zihan）托管
   `fd-find-data-business-mcp`，它不在本集群，端口自然不在本台账。
2. **域名语义要和背后的服务一致**。`SEMANTICS` 把域名首词映射到它允许的服务名子串；
   `paas` 只允许 `platform`。今晚的故障在这里的形状是：
   `paas -> 100.64.0.8:31500 is 'law-craw-web/lawcraw', which shares nothing with 'paas'`。

**已实测反证**：把 Caddyfile 里 paas 的上游改回 `:31500`，脚本退出 1 并打印上面那句；
改回 `:31870` 即退出 0。这就是「这道闸能不能抓住那次事故」的答案。

`SEMANTICS` 是新条目出现时会报 `no SEMANTICS entry` 的**故意设计**：
新域上线时你必须写下它该指向哪类服务，而不是让一个空白默认值默默放行。

两道闸都挂在 launchd `cloud.finddata.edge-caddy-drift` 上，每天一次。

## 已知边界

- 这份副本是**人工审阅后提交**的，不是自动化生成 —— 所以 `check` 每天跑一次
  （launchd `cloud.finddata.edge-caddy-drift`），红了由人决定 `pull` 还是 `apply`。
- 42 个站点里有一部分是历史遗留；收敛它们不在本文件职责内。
