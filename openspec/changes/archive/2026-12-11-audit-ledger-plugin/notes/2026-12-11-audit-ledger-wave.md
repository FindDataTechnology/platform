
## 主理人裁决（2026-12-11 晚，合并前）

1. **插件 id = `audit`**（选项：接受 worker 的命名空间修法）。`facetPlugin.id` 是路由/surface
   命名空间（结构判据 `/<id>/`），pack 名 `audit-ledger` 另算。spec/proposal 已按此 amend。
2. **ac-pad-2 的卸载 404 = 宿主墓碑**（选项 a）。实现与证据：
   - `facet/plugin-host.js`：`TOMBSTONES_BASENAME = "tombstones.json"`；`remove()` 在同一
     store lock 内追加 `{id, removedAt}`；`install()` 同 id 重装时清除；`syncNow` 把墓碑并入
     `knownGraveIds`，dispatch 的 ownership 判据 = `knownIds ∪ knownGraveIds`，无记录命中时答
     `404 {error:"plugin '<id>' is not installed"}`。
   - 理由：保住「核心不认识任何插件」判据（选项 b 需核心持有插件清单，被否）；墓碑是宿主台账，
     不是插件清单，ac-oct-2 词面判据不受影响（29/29 仍绿）。
   - 测试：`ac-pad-2 卸载 → 404（墓碑保住命名空间；不下沉到 SPA 兜底）` —— 卸载 404（含 body 名
     plugin/not installed）→ SPA 收尾棒面前仍 404 → 重装回 200。
