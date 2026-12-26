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
