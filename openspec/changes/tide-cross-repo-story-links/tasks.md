# 任务：tide-cross-repo-story-links

- [ ] 1.1 提案岗定形（links.repos vs --repos）并写 design — **verify**: design.md 落定
- [ ] 2.1 规则层+校验器层：links.repos 校验（D2 码表）+ loadRepoChanges 联邦加载（D3 远端 commit 口径） — **verify**: blueprint --strict 全绿；--repo id=path 生效
- [ ] 3.1 看板层：board change 行带 repo、gate 键 repoId::changeId、story-verdict 解析 links.repos — **verify**: board JSON 出现 career-wave1-compat-entry:pass@fd-recruitment-mcp
- [ ] 4.1 迁移 career.yaml v6（**只填 3 条真交付**：us-a-seeker-search/us-a-fetch-truth/us-h-seeker-choose-path → changes=[career-wave1-compat-entry] + repos=[fd-recruitment-mcp]；其余 20 条保持空——填了不存在的 change 会 RELATION_CHANGE_UNKNOWN 红）+ 双 strict 绿 — **verify**: check-product-blueprint changes --strict --repo 绿；board 三故事带 repo 关联

- [ ] 5.1 审核岗：跨仓 links 全链审查（联邦读取/board 双面/真数据对拍） — **verify**: blueprint trace 测试绿 + 审核结论落台账
- [ ] 6.1 验证岗：board 真数据三故事带跨仓关联 — **verify**: career 三故事 gate/review/pass@fd-recruitment-mcp

- [ ] 7.1 5.1 审核打回八条重做（spec delta 落 story-change-relation spec 去 skip_specs；V1-V16 落成真 git 夹具≥8 条；5.1 卡验收换真判 F18 的命令；nightly 或 gate 接线；越界 files 申报；双报错只报最上游；career.yaml:410 注释同步；两段 frontmatter 清理） — **verify**: 四测试文件全绿且含 F18 覆盖；check-product-blueprint changes --strict 联邦 rc=0；审核重审 pass
