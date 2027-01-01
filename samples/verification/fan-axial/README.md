# 长尾轴流风扇 · 验证脚手架样板

十分钟内把一个「行业有基准、但仿真引擎没覆盖」的长尾对象变成可校验的工作面。这是样板工程，可以整目录拷走。

## 四条命令

```bash
# 1. 生成样板到任意目录
node scripts/ability-init.mjs --template fan-axial --out ~/fan-axial

# 2. 直接自检（判据跑在样例数据上）
cd ~/fan-axial && node check.mjs

# 3. 改判据：编辑 metrics.yaml 的 tolerance / owner（owner 必须由判据签字人填）
# 4. 换数据：编辑 sample.csv，把实测/仿真值填进 value 与 bound（bound 是误差界，不是容差）
```

## 这个样板在做什么

| 文件 | 作用 |
|---|---|
| `manifest.yaml` | ability 描述（六槽：requires / grades / contract / ontology_ext / paradigm / provider_prefs），**不含实现** |
| `metrics.yaml` | 指标契约：metric / unit / tolerance / owner，owner 为空表示未签字 |
| `sample.csv` | 样本与误差界（value ± bound） |
| `check.mjs` | 自包含判定：区间不相交→`fail`、完全包含→`pass`、跨越→`undetermined`、缺证据→`undetermined` |

## 两条硬规矩

1. **不确定必须显式**：证据缺失、误差界跨越容差边界，都返回 `undetermined`，不会被算成通过。
2. **判据要能被推翻**：把 `value` 改成越界值应当得到 `fail`；把 `value` 清空应当得到 `undetermined`。只会在一种输入下输出 `pass` 的自检不算判据。

`check.mjs` 是判定核 `lib/verification-kernel.js` 的内联同语义版本，为了让样板能被单独拷走；接平台内核在 v2。
