# 卡片 file_whitelist 收录本机绝对路径（b7 巡检发现，12-12，协调岗事实输入）

## 现象

gate-command-shell-dialect 的审核（S2 finding）实测：该 change 的卡片
file_whitelist 判据里出现 `Users/chengsishi/finddata/` 前缀的绝对路径条目。
白名单本应是 change 相对的仓内路径；本机绝对路径进入白名单后：
- 换机/CI 上判据恒不命中（路径不存在）；
- 白名单判据的可信度被污染（含了「本机才能满足」的条目）。

## 来源判断（待核）

两个候选：
1. 提卡脚本（tide-run-backlog 的 built card 生成 / tasks.yaml files 归一）在
   files 声明含绝对路径时原样透传；
2. 某轮人工/协调岗在 tasks.yaml 里直接写了绝对路径。

## 建议

- 提卡侧归一：tasks.yaml files / acceptance target 的绝对路径 → 提卡时报错
  或截成仓内相对路径（以 repoRoot 为基准），fail-loud。
- 审计面：gate 的 file-whitelist check 对绝对路径条目报 `whitelist_absolute_path`
  醒目告警（不阻断但点名）。
- 判据：造一条含 `/Users/…` 的 files 声明 → 提卡被拒并命名该字段；负例：相对
  路径照常过。

## 同族实证 #2（12-12 18:05）：测试文件硬编码本机绝对路径

我写的 scripts/test-tide-drive.mjs 首版用 `import("/Users/chengsishi/finddata/paas-tide/scripts/tide-drive.mjs")`
——本地 8/8 绿，快照 91acfac85 CI shard 6 秒挂（ERR_MODULE_NOT_FOUND 指向
/home/runner 不存在的本机路径）。已改相对导入。与提卡白名单绝对路径同族：
**任何进入 CI 面的文件都不许出现本机绝对路径**。候选闸：仓内 scripts/test-*.mjs
与 tasks.yaml 的 `/Users/` 前缀扫描（scan 面已有 forbidden patterns 机制，加一条
即可）。
