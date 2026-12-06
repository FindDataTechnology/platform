# Carry member harness through templates

舰队模板成员声明的 `harness` 在导出/铸版往返不丢（解析与导出链已由
`fleet-template.js` 落实），本 delta 把该能力写进 `agent-fleet-templates` 规格，
并补实例化期宿主能力闸：声明的 harness 在宿主执行面缺失时逐岗置空并点名降级，
不静默落默认、不整体失败。