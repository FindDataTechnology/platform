# @ds/atoms —— 原子件的唯一实现

11 个仓曾经各持一份 `src/components/ui/*.tsx`。它们逐字节相同（除配方），也就是说
同一份代码被复制了 8 遍，改一次要改 8 个地方——这不是组件库，是 8 份副本。

这个目录把实现收成一份。**契约、判据、测量台都不动**，动的只是"代码从哪来"。

## 依赖方向

```
页面  →  仓的 src/components/ui/<name>.tsx（一行 re-export）
                ↓
           @ds/atoms/<name>.tsx   ← 唯一实现（本目录）
                ↓                    ↓
        ./cn ./observe           #ds-recipes（仓注入）
```

- `cn.ts` / `observe.ts` 进包：8 个仓逐字节相同，且 observe 必须**单实例**，
  页面配置的 sink 与组件发事件必须是同一个模块实例，所以只能有一份。
- `recipes.ts` **不进包**：它是各仓皮肤的唯一事实源（`rounded` 在 paas-tide 是 10px、
  在别的仓是 6px），跨仓复制就是错的。包内组件从 `#ds-recipes` 导入，由各仓在
  vite alias / tsconfig paths 里指向自己的 `src/components/ui/recipes.ts`。

## 在一个仓里接上（试点：fd-zhesi/web）

1. `src/components/ui/<name>.tsx` 改成一行 `export * from "@ds/atoms/<name>";`（页面零改动）
2. `vite.config.ts` 加
   ```ts
   resolve: { alias: {
     "@ds/atoms": "<ds>/atoms",
     "@ds/recipes": path.resolve(__dirname, "src/components/ui/recipes.ts"),
   } },
   server: { fs: { allow: ["..", "<ds>"] } },
   ```
3. `tsconfig.json` 加
   ```json
   "baseUrl": ".",
   "paths": {
     "@ds/atoms/*": ["<ds 相对路径>/atoms/*"],
     "@ds/recipes": ["src/components/ui/recipes.ts"]
   }
   ```
4. 判据不变：`tsc --noEmit` + `dsm verify` + `dsm visual`（配方逐字段相等）。
   视觉若变，说明 recipes 注入错了，不是"整体重设计"。
