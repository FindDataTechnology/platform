# Design

## 缺口

`/api/roles/self` 的 legacy 分支：

```js
const legacy = !cellId && legacyMasterMatches(provided, SECRET);
if (!cellId && !legacy) return 401;
let email;
if (cellId) email = <凭据所指的 cell 的 owner>;
else email = String(req.body?.email || "").trim().toLowerCase();
```

`legacyMasterMatches` 只回答「这是共享 master」，不回答「这是谁」。`email` 又来自请求体，于是：

- 共享 master 被发给**每一个** cell（`CELL_GATEWAY_SECRET`），租户可控的进程都能读到；
- 任何持有者提交 `{"email":"victim@…","roles":[...]}` 就能以受害者身份写入，审计里也是受害者。

## 选项与取舍（择 c，留据）

| 选项 | 结论 | 理由 |
|---|---|---|
| a) legacy 也要求网关签名或 loopback 来源 | 否 | 共享 master 本身就是「网关签名」；cell 与网关同宿主，loopback 不是隔离边界（harden-cell-isolation 已论证）。两项都拦不住持 master 的租户 cell。 |
| b) 仅在受信 loopback + 共享 secret 时允许 body actor | 否 | 同上：所有 cell 都在 loopback 且都持有共享 secret，等价于现状。 |
| c) legacy 分支显式拒绝 actor 字段，迁移期 fail-closed | **选它** | 共享 secret 无法绑定身份，安全支持不存在；唯一正确姿态是拒绝，直到部署改为 per-cell 凭据。 |

## 实现选择

- 网关：只接受 `verifyCellCredential` 命中的 per-cell 凭据；若提供的是共享 master，返回 401 并说明「legacy shared credential cannot write roles」，与「完全没凭据」区分，便于迁移排障。
- cell 侧：`writeSelfAssignment` 从不把 `email` 放进请求体；缺 `CELL_ID` 时本地直接报错，不发请求。
- 不改 `cellDoorAuthorized` / `legacyMasterMatches`：广播、智语等门仍按原语义接受共享 master，本次只收紧角色写入（缺口所在的那条路）。
