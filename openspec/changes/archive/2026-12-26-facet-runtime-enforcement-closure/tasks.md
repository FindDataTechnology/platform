# Tasks — facet-runtime-enforcement-closure

- [x] 1.1 能力声明/atom 支持 ledgerId；runtime 装配强制账本 ready 绑定并自动记录复用事件
- [x] 1.2 新增 sandbox-enforcement/1 纯模块：macOS sandbox-exec 越界写拒绝 + env 凭证过滤 + cwd 逃逸 fail-closed；openAcpSession 真实包装
- [x] 2.1 PG 四表（executions/checkpoints/leases/turns）与 CRUD；overview/HTTP/CLI 读面
- [x] 2.2 work-session 自动审计、检查点注入、同会话租约 + 确定性 fork、完成回合幂等重放、失败回合不误记 completed
- [x] 2.3 ACP 降级恢复标记 resumeDegraded/resumeError 与持久检查点兜底
- [x] 3.1 纯/真 PG/HTTP/CLI/看板测试、真实 doubao ACP 沙箱探针、全量回归
- [x] 3.2 文档、蓝图 v15、OpenSpec 归档合并、能力种子、Tide 特殊流程收口
