# Tasks

- [x] 1.1 单文档路由：树技能返回合成正文 + `X-Skill-Auxiliary-Files` 头；单文件技能行为不变。（`gateway/packs.js` 单文档路由已实现，提交 8fa710bdf）
- [x] 1.2 更新 `scripts/test-pack-files-market.mjs`：树技能原断言 400 改为 200 + 头 + 正文含 frontmatter。（测试第 3.4 段已断言 200 与 `x-skill-auxiliary-files: 6`）
- [ ] 1.3 registry 注册路径实测：带技能（树）的 pack 部署 200；`Invalid SKILL.md URL` 消失。
- [ ] 1.4 端到端：树技能 pack 在 `acp-claude-code` 上冷启动 + 真回合 200，回复能点名技能。
