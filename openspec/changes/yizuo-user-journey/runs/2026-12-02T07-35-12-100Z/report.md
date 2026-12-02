# 壹座用户旅程探针报告

- 环境：https://platform.finddatatech.cloud
- 身份：expected=aloadtree@gmail.com actual=aloadtree@gmail.com
- 开始：2026-12-02T07:35:12.292Z  结束：2026-12-02T07:35:26.299Z

| 步骤 | 操作数 | 等待(ms) | 可见错误 | 需人工解释 | 断点 | 证据 |
|---|---|---|---|---|---|---|
| 0-entry+identity | 2 | 559 | — | — | — | /private/tmp/paas-yizuo-33/openspec/changes/yizuo-user-journey/runs/2026-12-02T07-35-12-100Z/evidence/step-0-entry.png |
| 1-install-pack | 3 | 12880 | installing this pack would leave the cell carrying 31 MCP servers (limit 30, adding vaas-wanxing). dsh initialises them serially inside a 60s budget — past this point the whole cell fails to start and EVERY fleet on it stops running, reporting only "initialize timed out". Uninstall unused packs first (each uninstall frees its references). | 订阅/安装 萬星 · 视频制作套件 没有返回成功报告，用户看不到失败原因。 | pack-install-error | /private/tmp/paas-yizuo-33/openspec/changes/yizuo-user-journey/runs/2026-12-02T07-35-12-100Z/evidence/step-1-install-pack.png |

## 首个断点

- 步骤：1-install-pack
- 原因：pack-install-error
- 需人工解释：订阅/安装 萬星 · 视频制作套件 没有返回成功报告，用户看不到失败原因。
- 错误：installing this pack would leave the cell carrying 31 MCP servers (limit 30, adding vaas-wanxing). dsh initialises them serially inside a 60s budget — past this point the whole cell fails to start and EVERY fleet on it stops running, reporting only "initialize timed out". Uninstall unused packs first (each uninstall frees its references).
- 证据：/private/tmp/paas-yizuo-33/openspec/changes/yizuo-user-journey/runs/2026-12-02T07-35-12-100Z/evidence/step-1-install-pack.png
