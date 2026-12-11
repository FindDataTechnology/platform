---
name: tide-recon-github
description: GitHub 侦察口径：gh api / gh search code / gh search issues / git ls-remote 的选用矩阵与命令模板，以及「调用方与提供方都在远端 main」的双端核验纪律。
---

# GitHub 侦察口径

## 一、先分清你在问什么

| 问题 | 命令 | 备注 |
|---|---|---|
| 远端到底有没有这个分支/提交 | `git ls-remote --heads <remote-or-url> <pattern>` | 只读，不克隆，最快 |
| 某文件在某分支上是什么样 | `gh api repos/<o>/<r>/contents/<path>?ref=<branch> -q .content \| base64 -d` | 取原文，不看本地树 |
| 全 GitHub 哪个仓这样写 | `gh search code '<literal>' --limit 20` | 语法按 GitHub code search |
| 有没有人在报同一个缺口 | `gh search issues '<words>' --state open --limit 20` | 附 issue 地址作出处 |
| 仓库元信息/默认分支/最近提交 | `gh api repos/<o>/<r> -q '{default_branch, pushed_at}'` | 判断活跃度 |

自检：`command -v gh && gh auth status`。未登录时 gh 一律失败——此时只用 `git ls-remote`
（它不需要 token），其余问题标「未取证」。

## 二、「双端都在远端 main」核验纪律

立账若断言「调用方已经按新签名调用」或「提供方已经导出这个符号」，两句话都必须落在
**远端 main 的字节**上，不能落在自己的本地树（本地树落后是常态）：

```bash
# 1) 远端 main 的 sha —— 你后面所有断言的时间锚
git ls-remote <remote> refs/heads/main

# 2) 提供方：符号是否在远端 main 的这个文件里
gh api repos/<o>/<r>/contents/<path>?ref=main -q .content | base64 -d | grep -n '<symbol>'

# 3) 调用方：调用点是否在远端 main
gh api repos/<o>/<r>/contents/<call-path>?ref=main -q .content | base64 -d | grep -n '<call>'
```

三条都出结果，才能写「双端已在 main 对齐」；只测一侧就写「已对齐」= 断言失败。
sha 写进 proposal 的 Impact 段（`远端 main=<sha>`），方便审核岗复现。

## 三、写进 proposal 的形态

- 命令与关键输出（三到五行）抄进 proposal 的 Why 或 notes；地址写仓内相对路径。
- 引用 issue 用 `<o>/<r>#<n>` 形态；引用代码用 `<o>/<r>@<sha>:<path>:<line>`。
- 拿不到（私有仓无权限、限流）：写「未取证 + 原因」，不猜。

## 四、常见误用

- 用本地 `git log` 当远端事实——本地树可能落后几十个提交。
- `gh search code` 命中后引用搜索页地址——要引用命中的**文件地址**（带 sha）。
- 把 `gh api` 的 404 一律当「不存在」——也可能是 scope 不足；先看错误体的 message。
