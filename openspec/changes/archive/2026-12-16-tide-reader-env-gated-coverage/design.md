# Design: tide-reader-env-gated-coverage

## D1 为什么在 reader 而不是 indep 的定时拍

reader 已是「CI 判词的唯一读者」（用户 22:45 裁决），它的批量 regate 是既有通道。
扩它的取数谓词 = 一处改动；另立一拍 = 第二个读者，判词源分裂。

## D2 安全性

regate 对 env_gated_pending 卡重判时：四检全过 → pass；仍缺尾巴 → 如实保持
env_gated_pending 并点名。不存在「被重判洗成绿」——gate 四态闭集本身保证。

## D3 成本

每轮多 N 张（当前 7 张）卡的 regate，每张一次 gate 求值（含 gh 查询）。可接受。
