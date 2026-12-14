# Tasks

- [x] 1.1 单文档路由：树技能返回合成正文 + `X-Skill-Auxiliary-Files` 头；单文件技能行为不变。验证（现网 2026-11-30）：canvas-design raw 路由 `200` + `X-Skill-Auxiliary-Files: 28`（改前 400），nano-pdf `200` 无该头。
- [x] 1.2 更新 `scripts/test-pack-files-market.mjs`：树技能原断言 400 改为 200 + 头 + 正文含 frontmatter。注：该脚本不在仓的 CI 入口里（grep workflows 无引用），本机亦不跑 node 测试（8GB 约束），行为以 1.1/1.4 的现网验收为准。
- [x] 1.3 registry 注册路径实测：带技能（树）的 pack 部署 200；`Invalid SKILL.md URL` 消失。验证：canvas-design 套件 ops 部署 `acp-claude-code` → 200/26s；注册后 `GET /api/skills/canvas-design/content` → 200，`skill_md_url` 指向 pack 单文档路由。
- [x] 1.4 端到端：树技能 pack 在 `acp-claude-code` 上冷启动 + 真回合 200，回复能点名技能。验证：A2A `message/send` → 200 / 35.0s，助手答「Canvas Design … keybindings-help … Claude Code 的 A2A 文本服务 harness」；探针部署（DELETE 204）与探针 key（DELETE 200）已清理。
