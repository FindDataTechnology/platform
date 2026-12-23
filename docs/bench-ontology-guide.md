# 知验台本体说明（Builder 建队链默认引用）

> 单一真源。人读就是本文；机读契约是 `lib/bench-ontology-event-contract.js` 的
> `BENCH_EVENT_CONTRACT` 与 `validateOntologyEventContract`。两者由
> `scripts/test-bench-ontology-guide.mjs` 对拍钉住——改一边不改另一边，测试红。
>
> Builder 建队链（团队架构师 / 蓝图构造师）默认读这一份：造 bench 产物时，bench
> 声明块的本体说明必须带事件层；只写实体与关系的本体说明会被建队校验拒绝。

## 本体分三层

| 层 | 落在哪 | 说明 |
|---|---|---|
| 实体（entity） | knowledge unit，`kind=entity` | 域里的人 / 物 / 机构 / 文书，按域模板的 `entity_types` 归类 |
| 关系（relation） | 知识单元之间的边 | 关系有方向与种类（`relation_kinds`），实体之间、实体与事件之间都能连 |
| 事件（event） | knowledge unit，`event_kind = "event"` | 在某个时间点发生、有参与者的事；与实体同一张检索面，不是旁路日志 |

三层同域：事件和实体一样被检索、被引用、被计数。事件层缺失时，时间语义只能挂在
实体属性上，随时间推移无法回溯“当时发生了什么”。

## 事件层契约（四要素）

| # | 要素 | 取值 | 规则 |
|---|---|---|---|
| 1 | `event_kind` | `"event"` | 事件的 knowledge unit kind；与实体同域，不另开存储 |
| 2 | `event_types` | 非空字符串数组，**闭集** | 取值来自该域的域模板（域模板上的 `event_types` 是闭集词表）；声明里只列本域已有类型，不能自造新词 |
| 3 | `write_gate` | 非空字符串，值 `"validate_event"` | 事件进入本体的唯一写入口；规则见下节，四条缺一不可 |
| 4 | `participant_relation_kinds` | 数组，必须同时含 `"actor_of"` 与 `"affects"` | `actor_of`：entity → event，谁参与了这件事；`affects`：event → entity，这件事影响了谁 |

`event_types` 的成员资格在写闸里对着域模板判定：声明只能给出本域写事件时用到的
子集，写闸拒绝词表外的 `event_type`。

## 写闸 `validate_event`

事件写入（不论走哪个写入口）都过同一道闸，四条规则：

| 字段 | 规则 |
|---|---|
| `event_type` | 必填，且必须 ∈ `event_types`（域模板闭集词表） |
| `occurred_at` | 必填，ISO-8601 时间戳（事件没有发生时间就不是事件） |
| `ends_at` | 可选；有值时不得早于 `occurred_at`（持续型事件的区间不许倒挂） |
| `external_key` | 必填前缀 `event:<event_type>:`（外部系统的事件 id 必须能推出类型，回填才不会写错类型） |

参与者不写成事件字段，写成关系边：`actor_of`（entity → event）与 `affects`
（event → entity）。两条边都不许省：少了 `affects`，“这件事影响了谁”丢失；少了
`actor_of`，“谁做的事”丢失。

## bench 声明块怎么写

bench 声明块（`lib/pack-bench.js::validateBench` 校验的那个块）里，本体说明放在
`ontology` 子块：

```json
{
  "bench": {
    "mode": "use",
    "assets": ["ontology"],
    "source": { "tier": "official", "name": "law-bench", "version": 3, "digest": "sha256:…" },
    "store": { "home": "platform" },
    "ontology": {
      "event_types": ["hearing", "verdict"],
      "write_gate": "validate_event",
      "participant_relation_kinds": ["actor_of", "affects"]
    }
  }
}
```

四点写法纪律：

1. `ontology` 一旦声明，三个事件契约字段就是必填——没有“后续再补”的静默通道。
2. 只列 `entity_types` / `relation_kinds`（只写实体与关系）的 `ontology` 子块会被
   拒：缺事件层不是可选风格，是契约缺失。
3. `event_types` 列本域要写的类型子集，不抄别域词表；扩词先改域模板，再改声明。
4. 样例受测试约束：样例里的 `write_gate` 必须就是 `validate_event`，
   `participant_relation_kinds` 必须同时含 `actor_of` 与 `affects`；只让样例
   “能解析”不算通过。

## 校验与报错

- 错误码：`bench_ontology_event_layer_missing`。
- `path` 指到缺失字段：`bench.ontology.event_types` /
  `bench.ontology.write_gate` / `bench.ontology.participant_relation_kinds`。
- 文本点名「缺事件层」并写出缺失字段，读者不用翻代码就知道补什么。
- 单一校验真源：`lib/pack-bench.js::validateBench` 调
  `validateOntologyEventContract(block)`；团队规格校验（`server/fleet-template.js`）
  与蓝图构造师的 `blueprint_validate`（`server/blueprint-author.js`）复用同一
  `validateBench`，不得另立第二套。
- 未声明 `ontology` 子块的 bench 块不新增必填：既有声明逐字段不回归。

## Builder 怎么用这份说明

- 团队架构师造常驻团队、蓝图构造师造可上架模板时，先读本文件，再写 bench 声明块。
- 声明块本体说明必须带事件层四要素；缺任一项，建队校验拒绝并指名缺失字段。
- 事件层真源在知验台本体（law-bench-internal，change `add-ontology-event-units`）：
  本文是建队链的认知面副本，不复制后端实现细节。
