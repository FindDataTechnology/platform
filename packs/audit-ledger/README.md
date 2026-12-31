# audit-ledger —— 第一个真插件

一个 facet 插件包：装上去多一面 `/audit/*`，卸掉这一面就没了，核心不改一行。

```bash
facet plugin add audit-ledger                 # 装（packs/audit-ledger 按 pack id 解析）
curl -s localhost:3100/audit/events           # 看：宿主装/卸/启停事件的 JSON 数组
facet plugin remove audit                     # 卸（默认先 disable 再摘面；--force 跳过 disable）
```

三点要注意：

- **`add` 用的是 pack id（`audit-ledger`），`remove`/`enable`/`disable` 用的是插件 id（`audit`）。**
  包名叫 audit-ledger，插件 id 必须叫 `audit`——路由只能挂在 `/<插件 id>/` 下，而蓝图
  ac-pad-1/2 判据点名的是 `/audit/events`；surface `audit-events` 也以 `audit-` 开头。
  这是本 change 相对 spec 逐字稿的唯一偏离，见 `openspec/changes/audit-ledger-plugin/notes/`。
- **台账落在插件自己的 state dir**（`<插件仓根>/state/audit/events.jsonl`），不写核心树、不写核心库。
  行形状：`{at, action, pluginId, declarationHash, operator}`；`action ∈ add|enable|disable|remove`。
- **停用（`disable`）后**该路径由宿主直接答 404（不掉进 SPA 的软 200）；**卸载（`remove`）后**
  命名空间释放回核心，此时 `GET /audit/events` 会落到 SPA 兜底——ac-pad-2 的这一半见 notes 的 BLOCKED。

事件史也在宿主那边：`facet plugin events`（`/api/plugins/events`），两者应当逐条对得上。
