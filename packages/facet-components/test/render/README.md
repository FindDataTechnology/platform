# 图表适配器渲染台

`entry.tsx` 是给 `<Chart>` / `<Sparkline>` 用的真实宿主页面：五类图一次出、四态一次出、
console.warn/error 被捕获进页面里的日志面板。它存在的理由很直接——样式与主题的形状错误
（`light-dark()` 令牌、根级 axis 样式、调色板同色、骨架透明）只有真渲染才暴露，单测和
类型检查都看不见。

本包不带依赖（这是 kernel boundary 的一部分），所以渲染台借外部 `node_modules`：

```bash
# 需要一份带 react@19、react-dom@19、echarts@6、esbuild 的 node_modules
node packages/facet-components/scripts/render-chart-demo.mjs --deps /path/to/node_modules --out /tmp/fc-render
cd /tmp/fc-render && python3 -m http.server 4399
# 截图 http://127.0.0.1:4399/index.html ；暗色加 ?scheme=dark
```

预期：五类图各自有色、双序列图例可辨、堆叠柱两段不同色、heatmap 图例在右侧不压坐标轴、
sparkline 无引擎、四态（loading 骨架可见 / empty / error / 未注册类型）各就各位、
右侧日志面板显示「（暂无）」——即渲染期零 warn。

证据图在 `../../docs/evidence/chart-adapter-light.png` 与 `chart-adapter-dark.png`。
