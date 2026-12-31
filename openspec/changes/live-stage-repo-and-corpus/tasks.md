# tasks — live-stage-repo-and-corpus

- [ ] 1. 收源：把 116 个源文件按 `server/ pages/ ability/ content/ scripts/ ops/` 分层落进 `live-stage/`；排除 `node_modules/`、`videos/`、运行态文件（`hall-sessions.json`、`hall-leads.jsonl`、`*.bak`、探针产物）
- [ ] 2. 脱敏：仓内不留内网 IP 字面值；`hall.mjs` 默认 base 改为「无配置即报错退出」；`intro.mjs` 的 `D:/live-stage/` 默认路径改为相对仓根
- [ ] 3. 语料版本化行为锁死：`content/active.json` 指向不存在版本时启动非零退出并列出可用版本（有则补测试，无则实现）
- [ ] 4. 三段式 lint 可跑且入 CI：`node live-stage/scripts/lint.mjs live`；新增一条缺 cta 的负例夹具证明它会红
- [ ] 5. 启动文档 `live-stage/README.md`：四个面各自的启动步骤与外部依赖清单
- [ ] 6. 单测：`live-stage/test/` 覆盖 active.json 版本解析、hall base 缺失时退出、lint 正负例
- [ ] 7. 验收脚本 `acceptance/live-stage-repo-and-corpus.mjs`：仓内无内网 IP、lint 正负例、坏版本名非零退出、hall 无配置非零退出
- [ ] 8. env-gated：在新机器按 README 起四个面（缺 OBS/Chrome 时标 BLOCKED 并写明缺什么）
