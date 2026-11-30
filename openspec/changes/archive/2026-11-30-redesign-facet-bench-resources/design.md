# Design

## Context

见 proposal.md。现状：谦面资源数据只来自 law-bench `/api/public/overview`（仅已发布本体）+ 机器面 `/api/v1/distribution/{domain}/ontology`（仅 entities/relationships）。`standards` 未发布故缺席；对齐/覆盖率不在投影里；`CatalogView/BenchAssetDetail/OntologyGraph` 单薄。

## Goals / Non-Goals

**Goals**：已发布本体在谦面可见、含对齐与覆盖率的主信息；可见性按域可配（默认公开）；页面用 impeccable 重设计且守 DESIGN.md。
**Non-Goals**：不改本体数据内容；不新建第二套视觉；不把敏感未发布域公开。

## Decisions

**D1 可见性 = 上游域属性（law-bench），默认 `public`。** 在域配置加 `visibility ∈ {public,login,private}`，由 `/api/public/overview` 与机器 `/ontology` 按此裁剪；谦面只是消费+呈现。放在上游而非仅前端，因为「一处公开一处封锁」是安全漏洞，必须在数据源就一致。

**D2 投影扩字段向后兼容。** `/ontology` 机器面新增 `standards[]`（标准 id/edition，来自已登记 standard 且被该域对齐过）与 `coverage`（aligned/deliberate/gap/denominator/as_of）。旧读者忽略新键不受影响；字段缺失显示「未取得」。

**D3 只读既有对齐读面。** 谦面的对齐/覆盖率取 law-bench 既有 `standard-alignment` 投影（与 DB/CLI 同源），不重算、不另存。

**D4 impeccable 在 DESIGN.md 约束内重设计。** 先读 `facet/web/DESIGN.md` + `globals.css` token，按字号/间距/微标白名单/单 h1/五语重做 CatalogView（卡片：域+实体数+标准徽章+覆盖率环+as_of）、BenchAssetDetail（台账+按标准分组对齐+类型分布+实例分页/搜索+导出）、OntologyGraph。不引入新视觉档。

**D5 缓存与新鲜度明示。** 沿用 facet 300s TTL；UI 显示 `as_of`，陈旧显陈旧；发布后最多 5 分钟生效，UI 文案不承诺即时。

**D6 匿名摘要 / 登录明细（对 `login` 域）。** 匿名拿摘要，明细请求由 facet 服务端持域绑定 consumer token 取，未登录返回「需登录」入口，不 401 裸奔。

## Risks / Trade-offs

- **[默认公开可能误公开]** → 默认 public 符合「内部成果公开」，但提供撤销：任一域可改 login/private；上线前核对无敏感域。
- **[投影新增字段]** → 向后兼容，旧读者忽略；契约测试钉住。
- **[TTL 延迟]** → UI 标 as_of，不承诺即时。
- **[跨仓耦合]** → 上游(law-bench)未就绪时，谦面按"未取得/未发布"诚实降级，不假造。

## Migration Plan

先上游（发布 + 投影 + 可见性）→ 再谦面消费与重设计。均增量、幂等；可见性默认 public 不改变现有匿名可见度（除被显式设 login/private 的域）。回滚：撤回投影字段/把域改回原可见性；UI 兼容旧投影。

## Open Questions

- 判定「标准徽章」集合：取该域被对齐过的全部标准，还是仅前 N 个知名标准（schema.org/FIBO/UBL/GB…）？建议取全部已对齐标准并按对齐数排序，卡片最多显示 4 个 + “+N”。
- `login` 域匿名摘要的字段边界（域+实体数即可，还是也含覆盖率数字）？建议只到「域+实体数」，覆盖率属明细。
