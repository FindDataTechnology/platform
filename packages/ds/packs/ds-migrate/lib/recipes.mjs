// 配方测量：把 `RECIPE` 表里的每个口径、以及每个「旧写法 → 配方」的对照，
// 在真 Chrome 里量出几何与配色，然后判定：
//   exact        —— 逐字段相同（这是归一的目标：改了写法，没改长相）
//   declared     —— 差异恰好等于 recipes.ts 里 ACCEPTED_DELTAS 声明的值（有意收敛）
//   MISMATCH     —— 出现未声明的差异（这就是红）
//
// 基线 `--record` 把首轮的测量值存盘，之后任何配方改动只要动了长相就会被拦住。

import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import { openBrowser, startServer, measureBothThemes } from "./visual.mjs"

/** 用仓里已有的 esbuild 把 recipes.ts 打包出来读常量（不复制、不重新实现）。 */
export async function loadRecipes(repoRoot, rel = "src/components/ui/recipes.ts") {
  const require = createRequire(path.join(repoRoot, "package.json"))
  let esbuild
  for (const p of ["esbuild", "../node_modules/esbuild"]) {
    try {
      esbuild = require(p)
      break
    } catch {}
  }
  // 仓里没装解析器不该等于「这道闸跑不了」：工具自己带了一份 esbuild，读的只是仓里的
  // recipes.ts / 页面源码，跟仓的构建完全无关。少这一条，9 个仓的配方闸门全是废话。
  if (!esbuild) {
    try {
      esbuild = createRequire(import.meta.url)("esbuild")
    } catch {}
  }
  if (!esbuild) throw new Error("仓里没有 esbuild，无法读取 recipes.ts")
  const entry = path.join(repoRoot, rel)
  if (!fs.existsSync(entry)) throw new Error(`找不到 ${rel}`)
  const out = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    write: false,
    platform: "neutral",
    target: "es2022",
  })
  const code = out.outputFiles[0].text
  const mod = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"))
  return {
    RECIPE: mod.RECIPE,
    STATE: mod.STATE ?? {},
    RECIPE_FROM: mod.RECIPE_FROM ?? {},
    ACCEPTED_DELTAS: mod.ACCEPTED_DELTAS ?? {},
  }
}

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;")
const ICON16 = `<span data-fixture-inner style="display:block;width:16px;height:16px"></span>`

/** 每种配方喂什么孩子：图标钮喂 16px 图标，行/按钮喂文字，输入域不喂。 */
function childFor(name) {
  if (name.startsWith("icon.")) return ICON16
  if (name.startsWith("field.")) return ""
  if (name === "seg.item") return "最近"
  if (name === "row.tile") return `<span data-fixture-inner>标题</span><span data-fixture-inner>元信息</span>`
  return `<span data-fixture-inner>示例文本</span>`
}

const tagFor = (name) => (name.startsWith("field.") ? "input" : "button")

export function buildPage({ RECIPE, RECIPE_FROM }) {
  const cells = []
  for (const [name, cls] of Object.entries(RECIPE)) {
    const tag = tagFor(name)
    cells.push(
      `<div class="cell"><div class="lbl">r:${name}</div><${tag} data-fixture="r:${name}" class="${esc(cls)}" ${
        tag === "input" ? 'value="示例"' : ""
      }>${childFor(name)}</${tag}></div>`,
    )
  }
  const pairs = []
  let i = 0
  for (const [oldCls, recipe] of Object.entries(RECIPE_FROM)) {
    const id = `old:${i++}`
    pairs.push({ id, oldCls, recipe })
    const tag = tagFor(recipe)
    cells.push(
      `<div class="cell"><div class="lbl">${id} → ${recipe}</div><${tag} data-fixture="${id}" class="${esc(oldCls)}" ${
        tag === "input" ? 'value="示例"' : ""
      }>${childFor(recipe)}</${tag}></div>`,
    )
  }
  const html = `<!doctype html><html data-theme="light"><head><meta charset="utf-8">
<link rel="stylesheet" href="./style.css">
<style>
/* 测量不量动效：transition 会让主题切换瞬间取到插值中的颜色 */
*,*::before,*::after{transition:none!important;animation:none!important}
body{margin:0;padding:16px;background:var(--color-background);color:var(--color-foreground);font-family:ui-sans-serif,system-ui}
.cell{width:240px;margin:0 0 10px;display:inline-block;vertical-align:top}
.lbl{font:10px ui-monospace,monospace;opacity:.55;margin-bottom:2px}
</style></head><body>${cells.join("\n")}</body></html>`
  return { html, pairs }
}

const isColor = (v) => Array.isArray(v)

/** 逐字段相等判定：颜色按 sRGB 比（±1 允许，色彩空间换算会差一点），数值差 0.01 内算相等。 */
function eq(x, y) {
  if (isColor(x) && isColor(y)) return x.length === y.length && x.every((v, i) => Math.abs(v - y[i]) <= 1)
  if (typeof x === "number" && typeof y === "number") return Math.abs(x - y) < 0.01
  return x === y
}

/** 只比与「长什么样」有关的字段；宽度交给布局（w-full / flex-1），不由配方决定。 */
function fieldsFor(a, b) {
  const f = ["h", "padTop", "padRight", "padBottom", "padLeft", "fontSize", "lineHeight", "fontWeight", "radius", "color", "background"]
  // 边框颜色只在真的有边框时才有意义
  if (parseFloat(a.borderWidth) > 0 || parseFloat(b.borderWidth) > 0) f.push("borderWidth", "borderColor")
  // 只有一个孩子时 gap 不产生任何像素
  if (a.children > 1 && b.children > 1) f.push("gap")
  return f
}

function diff(a, b) {
  const out = {}
  for (const f of fieldsFor(a, b)) if (!eq(a[f], b[f])) out[f] = { old: a[f], new: b[f] }
  return out
}

const num = (v) => {
  const n = parseFloat(v)
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null
}

/** 把差异归一成可比对「声明」的形状：数值 → 差值（新−旧）；颜色 → `旧 → 新`。 */
function normalizeDiff(d) {
  const out = {}
  for (const [k, v] of Object.entries(d)) {
    if (isColor(v.old) || isColor(v.new)) {
      const fmt = (c) => (isColor(c) ? `rgb(${c.slice(0, 3).join(",")}${c[3] < 1 ? `/${c[3]}` : ""})` : String(c))
      out[k] = `${fmt(v.old)} → ${fmt(v.new)}`
      continue
    }
    const a = num(v.old)
    const b = num(v.new)
    out[k] = a !== null && b !== null ? Math.round((b - a) * 100) / 100 : `${v.old} → ${v.new}`
  }
  return out
}

export async function verifyRecipes({
  repoRoot,
  cssOut = ".dsm/.cache/measure.css",
  recipesFile = "src/components/ui/recipes.ts",
  chromePath,
  record = false,
  themes = ["light", "dark"],
}) {
  const cssPath = path.isAbsolute(cssOut) ? cssOut : path.join(repoRoot, cssOut)
  if (!fs.existsSync(cssPath)) throw new Error(`测量需要编译后的 CSS：${cssOut} 不存在（先跑 profile.gates.cssBuild）`)
  const { RECIPE, RECIPE_FROM, ACCEPTED_DELTAS } = await loadRecipes(repoRoot, recipesFile)
  const { html, pairs } = buildPage({ RECIPE, RECIPE_FROM })

  const dir = fs.mkdtempSync(path.join(repoRoot, ".dsm/.cache/serve-"))
  fs.writeFileSync(path.join(dir, "index.html"), html)
  fs.copyFileSync(cssPath, path.join(dir, "style.css"))

  const server = await startServer(dir)
  const browser = await openBrowser(server.url, { chromePath })
  let measured
  try {
    measured = await measureBothThemes(browser, themes)
  } finally {
    await browser.close()
    await server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }

  const baselinePath = path.join(repoRoot, ".dsm/recipes.baseline.json")
  if (record) {
    const snap = { at: new Date().toISOString(), recipes: {} }
    for (const name of Object.keys(RECIPE)) snap.recipes[name] = { class: RECIPE[name], themes: measured }
    fs.writeFileSync(baselinePath, JSON.stringify(snap, null, 1))
  }

  const rows = []
  let mismatch = 0
  let exact = 0
  let declared = 0
  for (const p of pairs) {
    const perTheme = {}
    let bad = false
    let anyDeclared = false
    const declAll = ACCEPTED_DELTAS[p.oldCls] ?? {}
    for (const theme of themes) {
      const decl = declAll[theme] ?? {}
      const a = measured[theme][p.id]
      const b = measured[theme][`r:${p.recipe}`]
      const norm = normalizeDiff(diff(a, b))
      perTheme[theme] = norm
      const keys = Object.keys(norm)
      if (!keys.length) continue
      // 声明里没提到的字段必须是 0 / 未出现；声明里的必须精确等于声明值
      // 声明里没提到的差异 = 未声明改动；声明了却没发生的差异 = 过期声明。两者都红。
      const undeclared = keys.filter((k) => decl[k] === undefined || decl[k] !== norm[k])
      const stale = Object.keys(decl).filter((k) => norm[k] === undefined || norm[k] !== decl[k])
      if (undeclared.length || stale.length) bad = true
      anyDeclared = true
    }
    const verdict = bad ? "MISMATCH" : anyDeclared ? "declared" : "exact"
    const reason = ACCEPTED_DELTAS[p.oldCls]?.reason
    if (bad) mismatch++
    else if (anyDeclared) declared++
    else exact++
    rows.push({ pair: `${p.oldCls}  →  ${p.recipe}`, verdict, reason, diffs: perTheme })
  }

  // 配方自身的基线漂移（改了表没改声明）
  const drift = []
  if (!record && fs.existsSync(baselinePath)) {
    const base = JSON.parse(fs.readFileSync(baselinePath, "utf8"))
    for (const name of Object.keys(RECIPE)) {
      const b = base.recipes?.[name]
      if (!b) {
        drift.push({ recipe: name, why: "基线里没有这个配方（新增配方请先 --record）" })
        continue
      }
      for (const theme of themes) {
        const d = diff(b.themes[theme][`r:${name}`], measured[theme][`r:${name}`])
        if (Object.keys(d).length) drift.push({ recipe: name, theme, diff: normalizeDiff(d) })
      }
    }
  }

  return {
    rows,
    exact,
    declared,
    mismatch,
    drift,
    baseline: record ? baselinePath : undefined,
    recipes: Object.keys(RECIPE).length,
    pairs: pairs.length,
  }
}
