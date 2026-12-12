# G14/G13 端到端活体验收（jobseeker-pack-blueprint 真实运行）

> 协调者取证，2026-12-12 01:42。判据来源：task `bl-tide-redispatch-safety` 1.4 verify 行。

## 运行

一条 dispatch 命令（无整波重派、无手动干预）：

```
node scripts/tide-run-backlog.mjs --changes jobseeker-pack-blueprint \
  --repo ~/finddata/jobseeker-tide-a --cwd ~/finddata/jobseeker-tide-a \
  --harness doubao --limit 1 --max-rounds 10 --fleet tide-js-g14
```

## 证据（runner 日志原文，/tmp/js-g14b-lane.log）

G13（done 卡不复位）：
```
[tide-run-backlog] jobseeker-pack-blueprint: bl-jobseeker-pack-blueprint--1.1 已 done——跳过重派（重跑要显式 --force-redo …）
[tide-run-backlog] 跳过 1 张已 done 的卡（done 是事实，不重跑）
```

G14（needs 链自动推进）：
```
[tide-run-backlog] round 1: needs 链推进 1 张卡转 offered: bl-jobseeker-pack-blueprint--1.3
```
1.2 settle 后，runner 在同一 run 的下一轮把 1.3（needs=[1.1,1.2]）自动转 offered 并派发——
这正是修复前「1.2/1.3 永远 queued 关波」的形态反例。

## 判据对照

- 1.1 done 保持 done（未被 reclaim 重置）✓
- 同一条命令内 1.2 派发 → settle → 1.3 自动 offered → 派发（多轮循环 alive）✓
- ci=not_applicable 判定正常（无 remote 仓）✓

## 局限

1.2/1.3 的**内容交付质量**归本 change 自己的 gate（jobseeker gate 记录），本笔记只证 runner 机制。
