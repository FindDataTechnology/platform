# Proposal

收窄 `harness-library-modules` 规格：把「条目落到订阅者 cell 的对应模块集合」收窄为「落到声明了该 kinds 落点的宿主；未声明落点时如实标 unsupported 并给原因」。

背景：`dsh`（cell 默认宿主）无四类模块落点，安装报告已如实标注（report-declarative-module-host-support §2.1，paas 4a76e7763）。规格若仍宣称「落到订阅者 cell」，与数据不一致——本 delta 收口这一处表述。不改任何代码。

## ADDED Requirements

无（收窄既有表述）。