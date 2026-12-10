---
name: facet-harness
description: 配置 facet 用哪个 AI harness：全局默认 / 按 pack / 按 agent 三层。当用户说配 harness、默认用豆包/qwen、按 agent 指定 harness、facet harness 时使用。
allowed-tools: Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.2.0"
---

# 配 harness（facet-harness）

facet 用哪个 AI harness（dsh / claude / doubao / qwen…）可分层配置，解析序：**显式 --harness > agent 级 > pack 级 > 全局默认 > 内建 dsh**。

## 第一站：先体检

```bash
facet doctor          # 只读：node / 已装 harness / provider / 两把键 / tide 台账
facet harness list    # 本文件的主角：三层有效值 + 每层来源
```

doctor 说「未发现 harness」时，先装 harness 再回来配默认；它只读，不改配置。

```bash
facet harness set-default doubao              # 全局默认
facet harness set --pack <packId> qwen        # 某 pack 用谁
facet harness set --pack <id> --agent <aid> opencode   # 某 agent 用谁（最具体）
facet harness list                            # 看三层有效值 + 来源
facet harness unset --default                 # 清除某层
```

- 名字须在 catalog 已知集内（未知会拒绝并列可选）。
- 这一层配的是**agent 名**；`facet chat --harness` 收的是运行线 `dsh|acp`——两者同名不同义，别把 `--harness doubao` 写进 chat（见 facet-chat）。
- chat / tide 派发都走这条解析——设了 default=doubao，不带 `--harness` 就用豆包。
- 配置落 `~/.facet/harness.json`（0600）。
