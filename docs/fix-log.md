# 快修台账（fix 车道）

> 依据 `docs/development-lanes.md` §三 / §十。fix 车道不建 change、不开波次：一行一条，
> 写清「症状 / 根因 / 验证 / 提交」。碰架构、公共接口、安全边界的不进这里——按 §三 升 deep。

| 日期 | 区域 | 症状（用户可见面） | 根因 | 验证 | 提交 |
|---|---|---|---|---|---|
| 2026-12-21 | packs / 团队包启动自举 | 线上 `platform` 前端帮助页能看到「主理人团队」，但 `facet search facet-steward-team` 无匹配；镜像内无任何 `*.seed.json`；`POST /api/fleets/from-template` 建不出队（岗位全空） | 团队包只以 `docs/fleet-templates/*.seed.json` 存在，未进镜像 `packs/`；启动自举沿用显示态包口径只 upsert 安装行，而五岗是真人设，必须在 catalog 实化才被 `pack-preset` 解析到 | 干净 worktree 起服务 → 日志 `installed=facet-steward-team`；`/api/mypacks` 该包 `source=builtin`、`fleet=true`、`agents=5`；`POST /api/fleets/from-template` 201，5 岗落地、`degraded 0`、8 条 dispatch/report 边；本地 `facet chat/run --pack` 三种调用实测出答案 | `6b29b4bb8b` |
| 2026-12-21 | 流程文档 | 「特殊处置」没有落进车道文档与 `tide-flow` 技能，导致同类判断反复在对话里重来 | 三车道只写了深做/演示/快修，没写「发布 × 快修联用」与「完成判定、tag 挂载语义、线上只认实证」 | 本节 + `docs/development-lanes.md` §十 + `packs/tide-guide/skills/tide-flow/SKILL.md` 特殊处置段 | 见本次文档提交 |
| 2026-12-21 | 团队 a2a 门 / 跨机器派发 | 别台机器上的 facet 调本机主理人团队一律失败，且第一批调用直接把本地平台进程打死（连接被断，`ready` 变 000） | 三重：①门只接受 `targetKind==="a2a"` 的接收岗，本队五岗是 persona → `409 no_reception`；②没有调用方身份，`401 Caller identity could not be resolved`（红线禁止回落主人/匿名）；③`message/send` 的 `await Promise.race` 在任何 try 之外，派发器一拒绝就成了 unhandled rejection | 单测 5 条共享密钥 + 6 条 persona 接收（`node --test`：全绿）；实测 `curl http://192.168.1.2:4899/api/teams/steward-team/a2a` + `Bearer` → 200 且返回主理人真文本；`facet run --pack … --role steward --endpoint http://192.168.1.2:4899/api/teams/steward-team/a2a --a2a-token …` 走「路径 a2a」并拿到真答案；拒绝场景回 500 JSON-RPC 且进程存活 | 见本次提交 |
