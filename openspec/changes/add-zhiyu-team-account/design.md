## Context

见 proposal「Why」。设计只需知道三件事：

1. 令牌表今天把目标钉死在一行：`zy_widget_tokens(id, room_id NOT NULL, sec_hash, fingerprint,
   allowlist, site_secret_hash, kind, revoked_at, created_at)`（`gateway/zhiyu/store.js:154`）。
   令牌形状 `wtr_<id>.<sec>`，只存 `sha256(sec)`（`gateway/zhiyu/guest-auth.js:18`）。
2. 访客牌是 `{v, roomId, ref, exp, nonce}` 的 HMAC（`guest-auth.js:63`），cookie + URL `tty` 双轨；
   identify 以房行的 `site_secret_hash` 校验（`guest-auth.js:87`）。
3. 迁移惯例是「`CREATE TABLE IF NOT EXISTS` + `pragma_table_info` 探列 + `ALTER TABLE ADD COLUMN`」
   （`store.js:43-52`），无迁移框架。serving 面解析已有实现（`fix-zhiyu-summon-serving-face`，
   `server/routes/fleets.js:202-210`）。

## Goals / Non-Goals

Goals：加一层地址，不动既有三个门的行为；旧行零迁移风险；号的引入不产生第二个账本。

Non-Goals：不做跨门连续身份；不做号的公开目录；不合并 room/fleet/pack 表；不改 `zy_rooms`。

## Decisions

### D1 · 令牌加一列 `account_id` 而非三列，也不加一张表

> **实施后订正**：本节原写「加 target_kind / target_id / target_pick 三列」，落地时改为
> **一列 `account_id`**。target 只有两种（房 / 号），房间那一侧的键（`room_id`）本来就存在，
> 再加一个 kind 列等于把二值状态编码成字符串再做判断。一列的语义是「有号就是号的，没有就是房的」。
> `target_pick:"serving"` 也没成为列：团队内谁可接待由 serving 面在解析时问 cell，不是令牌属性。
> 下面保留原始论证，其中「为什么不加一张表」的推理仍然成立。


`zy_widget_tokens` 增 `target_kind TEXT NOT NULL DEFAULT 'room'`、`target_id TEXT`、
`target_pick TEXT`，回填 `target_id = room_id`。

选它而不是新开 `zy_account_doors` 一张表的理由：令牌的**签发、哈希、白名单、吊销、指纹**五件事
与目标类型完全正交，拆表会让五件事写两遍、也会让「一个号多个门」变成两次哈希校验。
`room_id` 列保留原样（SQLite 不能改列约束），新代码只读写三列，旧行 `room_id` 继续被写入
room 目标——**保留是为了回滚，不是为了读取**。

替代方案（否决）：加一个 `target` JSON 列。否决理由：SQLite 上每次解析要 `json_extract`，
且无法用索引约束 `target_kind` 的值域；三列在迁移与索引上都更省。

### D2 · 迁移必须双写，且读取以三列为准

新签发同时写 `room_id`（room 目标时）与三列；`fleet` 目标时 `room_id` 写空串。
读取 SHALL 只走三列；`target_kind='room'` 且 `target_id` 为空的行按 `room_id` 兜底
（覆盖「迁移窗口内另一进程写入旧形状」的情形）。

理由：这是 SQLite 单文件的滚动升级，进程可能以新旧两版交替重启。双写让旧进程仍能读到它认识的
`room_id`，回滚只需忽略三列。

### D3 · 访客牌加 `accountId`，但只在号开出动态房时使用

`zy_guest` 载荷加可选 `accountId`。绑房路径下不颁发该字段——**牌形状保持逐字节等价**，
这样既有 cookie 与 `tty` 链接全部继续有效（签名载荷变了会全班失效，这是不可接受的）。
只有 `fleet` 目标（房由号按需开出）才发带 `accountId` 的牌，续访时按「号 + 该访客在此号下的
上一间房」解析。

替代方案（否决）：给所有牌都加号字段。否决理由：会作废全部在途访客牌，且房间目标根本不需要它。

### D4 · `fleet` 目标复用 serving 面解析，不新写一套

`target_pick:"serving"` 直接复用 `server/routes/fleets.js:202-210` 的 serving 路径提取
（它已经区分「可召的 pack 部署」与「agents.json 外部 a2a url」，非法一律 `null`）。
解析不出任何 serving 席位 → 可读拒绝，**不回落**。

### D5 · 计费与披露主语

计费不动：仍按实际应答席位的部署键。披露台账的 `principal` = 号的所有者（spec 里已写死）。
不新增台账、不新增账本。

### D6 · 号的吊销与挂载吊销是两级

号行（`zy_team_accounts`）吊销 → 全部门失效。挂载行（同表的一个 `doors` 子结构或
`zy_account_doors`）吊销 → 只失效那一门。**单门的吊销沿用今天 widget 令牌的吊销语义**，
所以最省的实现是：**每一门 = 一行 `zy_widget_tokens`，`target_kind='fleet'`**，
号本身只是一组归属信息 + 一个总闸。这样「一码多门/单门吊销」无需新机制。

## Risks / Trade-offs

- [同一团队被多间房同时接待，用户分不清是哪一间] → 房标题固定带号名，且号页签显示"最近一间"。
- [`fleet` 目标每次访问都可能开新房 → 房数量膨胀] → 沿用既有 `idle_minutes` 空闲回收；
  连续访问优先复用「该访客在此号下未结束的房」。
- [旧进程读到 `fleet` 令牌的 row 会误判为 room 目标] → `target_kind != 'room'` 的行对旧进程
  表现为 `room_id` 空串，其解析必然失败（拒绝而非误开房）——**失败是安全方向**。
- [披露台账主语变化可能与既有房间台账混淆] → 房间目标下 `principal` 仍是房间主办；只有号路径
  才是号所有者。两者互不覆盖。

## Migration Plan

1. 加表 `zy_team_accounts` + 令牌表三列（`pragma_table_info` 探列），回填
   `target_id = room_id, target_kind = 'room'`。
2. 部署 gateway，widget 读取切三列；旧形状仍可读。
3. 管理面露出「团队号」入口；未创建号时全站零变化。
4. 回滚：gateway 回上一版即忽略三列；已签发的 `fleet` 令牌因 `room_id` 空串而全部拒绝
   （安全方向），需要时由运营吊销并重签。

## Open Questions

- 号被吊销后，它曾开出的房间是否要一并结束？倾向「不结束」（房有自己的生命周期），
  但要不要在房内落一条系统事件告知，留到实现时定。
