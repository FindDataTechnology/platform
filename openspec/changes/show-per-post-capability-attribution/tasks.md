# Tasks

- [x] 1. team 视图物化改用累计的 `memberRefs`（lib/capability-layer.js）——修复第二个及之后贡献者归属静默丢失
- [x] 2. 成员未解析项从 `seen` 物化进团队 `unresolved`（原来恒为空数组）
- [x] 3. 红绿单测（test/capability-member-refs.test.mjs）：共享技能双标识/单岗单标识/按岗收窄/pack 无归属，改前第 1 例即红
- [x] 4. biome check 两文件 0 error
- [ ] 5. 上线 ego：一支多岗团队，两岗共享技能 → 面板/接口两岗都归到它（需集群，交主窗口）