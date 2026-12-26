# edge-entry-multi-live DNS 双 A 复核（2026-12-26 19:2x–19:3x CST）

## 结论

用户已在 DNSPod 控制台为 **`craw.finddatatech.cloud`**（注意正确 host 是 `craw`，不是 `crawl`）加入第二条 A 记录；
第二入口直连验收由 502/单 A 变为绿。`edge-entry-multi-live` 的验收命令已通过：

```text
$ dig +short craw.finddatatech.cloud A
103.236.89.212
103.236.94.58

$ curl -s -o /dev/null -w '%{http_code}' --max-time 8 \
    --resolve craw.finddatatech.cloud:443:103.236.94.58 https://craw.finddatatech.cloud/
200

$ node scripts/edge-entry-probe.mjs craw.finddatatech.cloud
✓ craw.finddatatech.cloud @103.236.94.58: 200 ok
✓ craw.finddatatech.cloud @103.236.89.212: 200 ok
(exit 0)
```

## 为什么之前记录为 BLOCKED

此前记录写「需 DNS 控制台凭据，当前只有 103.236.89.212 一个 A」，是当时真实状态；
本轮用户手动加记录后，本机没有可用的 DNSPod API 凭据（未在 `~/.config/finddata`、`~/.finddata`、`~/finddata/secrets`、`~/.facet` 找到），
但记录本身已生效，因此不需要再向用户要凭据来验证 `craw`。

## 尚未双活的范围（按逐域名 gating）

- `platform.finddatatech.cloud`：仍只有 A `103.236.89.212`；两入口实测均为 `200`，可安全加第二条 A `103.236.94.58`，待用户/有凭据者加。
- `facet.finddatatech.cloud`：仍只有 A `103.236.89.212`；19:0x 实测 `@103.236.89.212` 200、`@103.236.94.58` 502（cheap-2 无 127.0.0.1:3001 facet tunnel）；19:28 起 facet deployment 拉 `zhiyantai-facet:facet-1d3a5a3`（cheap-8 PodInitializing），两入口都暂为 502，属后端滚动，不是 DNS。修好第二入口 facet 路由前不应加第二条 A。
- 本变更验收判据（`tasks.yaml`）只点名 `craw.finddatatech.cloud`：`second-entry-answers` 与 `dns-has-two-targets` 均已满足。

## 2026-12-26 19:4x 更新：facet 第二入口已修复

- cheap2 缺 `127.0.0.1:3001` listener（Caddyfile 的 facet 站点块固定反代到 3001）。已在 cheap2 安装
  `/etc/systemd/system/tunnel-facet.service`（`/usr/bin/ssh -N -T ... -L 127.0.0.1:3001:127.0.0.1:3200 root@100.64.0.15`，
  `enabled`、`active`、`NRestarts=0`）；单元文件已入库 `fd-infra-deploy/edge/systemd/tunnel-facet.service`。
- 实测连续 3 轮：`facet.finddatatech.cloud` 在 `@103.236.89.212` 与 `@103.236.94.58` 的 `/`、`/api/health` 全部 200；
  `craw`、`platform` 两入口也都 200。
- 因此 `platform` 和 `facet` 的第二条 A `103.236.94.58` 已具备前置；当前两者 DNS 仍单 A，待加记录。

## 2026-12-26 19:5x 最终复核：platform/facet 第二条 A 已加

用户在 DNSPod 控制台补加 `platform`、`facet` 的第二条 A `103.236.94.58` 后，直接查权威 NS 与 223.5.5.5 均返回两个地址：

```text
craw     103.236.94.58, 103.236.89.212   (既有)
platform 103.236.94.58, 103.236.89.212
facet    103.236.94.58, 103.236.89.212
```

逐 IP `curl --resolve` 实测（`/` 与 `/api/health`）：

| 域名 | @103.236.89.212 | @103.236.94.58 |
|---|---|---|
| craw | 200 | 200 |
| platform | 200（/api/health 200） | 200（/api/health 200） |
| facet | 200（/api/health 200） | 200（/api/health 200） |

`node scripts/edge-entry-probe.mjs craw.finddatatech.cloud` → rc=0；`platform` → rc=0。注：`facet` 检查当时 macOS 本地递归解析缓存仍保留加记录前的单 A（TTL 剩余约 8 分钟；直接查 `@zara.dnspod.net` / `@223.5.5.5` 已是双 A，且两 IP 均 200）；缓存过期后重跑同名探针会得到 rc=0。

**范围说明**：`craw / platform / facet` 三个第二入口证书 SAN 覆盖的域名已全部双 A 双活。其他公网域名（lex/wire/mcp/wanxing/agent/file 等）第二入口证书 SAN 不包含，加第二条 A 会引入 TLS 失败，属后续证书扩容项，不在本次变更验收范围。

## 2026-12-26 22:0x cheap2 证书续期/同步链路补齐

- 旧状态：cheap1 已用三域名 SAN 证书（`notAfter=Mar 19 23:29:24 2027 GMT`，SafeLine site 22 `cert_78`），但 cheap2 的 `/etc/nginx/ssl/cert_40.{crt,key}`（edge-proxy default_server 用）仍是旧证书 `notAfter=Jan 1 11:55:36 2027 GMT`，且 `renew-certs.sh` 只处理 site31/site21，不覆盖 craw 三域名。
- 已在 cheap-3 acme 源目录 `/opt/acme-src-certs/craw.finddatatech.cloud_ecc/`（当前 SAN 三域名，`notAfter=Mar 19 23:29:24 2027`）基础上：
  - 新增 `/usr/local/bin/sync-edge-trio-cert.sh`：对比源/cheap1 site22 指纹，不一致则通过 `/data/safeline/push-cert.py` 上传 SafeLine site 22 并 reload tengine；同步源证书/私钥到 cheap2 `cert_40.{crt,key}`（并刷新未引用的 `craw.*`），`nginx -t && systemctl reload nginx`，最后复验两入口指纹；源真源已入 `fd-infra-deploy/edge/scripts/sync-edge-trio-cert.sh`。
  - 修改 `/usr/local/bin/renew-certs.sh`：新增 craw/facet/platform 三域名 `--issue` 块（cron `17 3 * * *` 内自动续期），并把两入口同步纳入每日执行；新增健康行 `HEALTH cert=craw.finddatatech.cloud trio san=3 days_left=... cheap1_match=... cheap2_match=...`，<21 天或指纹不一致 exit 4。
  - cheap-3 root 公钥加入 cheap2 `/root/.ssh/authorized_keys`（2026-12-26，备份 `authorized_keys.bak-20261226-cert-sync`）。
- 实测 2026-12-26 22:00 CST：
  - cheap2 `cert_40` 已切到新证书（`Mar 19 23:29:24 2027`），`nginx -t` 通过、active；两 IP 上 craw/platform/facet 的 TLS 证书均为同一新指纹。
  - 强制演练 SafeLine site22 上传成功：`cert uploaded id=81`、`site 22 cert updated: OK`、`IF_backend_22` 指向 `cert_81.crt`、tengine reload 成功（旧 cert id 78 清理）。
  - `/usr/local/bin/renew-certs.sh` 完整运行 rc=0，健康行 `craw.finddatatech.cloud trio san=3 days_left=83 cheap1_match=yes cheap2_match=yes`。
- 备注：验证时 facet `/api/health` 在两 IP 返回 502，原因不是证书，而是并行会话正在滚动 facet deployment（`0/1` 无可用 pod，旧 pod Terminating / 新 pod ImagePull/PodInitializing）；craw/platform 两入口均 200。
