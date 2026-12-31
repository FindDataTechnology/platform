// 视觉归一：把「已接入但还裸着」的控件搬到配方上。
//
// 输入：文件里 `<Button variant="bare" className="…">` / `<Input unstyled className="…">`
// 输出：`<Button recipe="icon.sm">`（布局类作为 className 保留）
//
// 三条安全线：
//  1. 只处理 **字面量** className。表达式（cn(...)）一律不猜，报 needs-hands 交给人。
//  2. 被丢掉的 token 必须能归因：要么配方里已经有，要么是可被配方吸收的视觉类。
//     归不了因的 token 不丢，整个控件报 needs-hands —— 宁可不动，不能悄悄改长相。
//  3. 同一份输入跑两次结果相同（幂等），且改完必须由测量台复核几何。

import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"

/** 会被配方吸收的视觉类：高度/内距/字号/字重/圆角/边框/颜色/hover/focus/disabled。 */
const VISUAL_PREFIX = [
  "h-", "min-h-", "w-", "min-w-", "max-w-", "p-", "px-", "py-", "pt-", "pb-", "pl-", "pr-",
  "text-", "font-", "rounded", "border", "bg-", "shadow", "ring", "outline", "gap-", "space-",
  "inline-flex", "flex", "items-", "justify-", "place-", "grid", "text-left", "text-center",
  "transition", "duration-", "active:", "hover:", "focus:", "focus-visible:", "disabled:",
  "cursor-", "select-", "opacity-", "leading-", "tracking-", "whitespace-", "truncate", "overflow-",
  "appearance-", "file:", "placeholder:", "divide-", "backdrop-",
]

const isVisual = (t) => VISUAL_PREFIX.some((p) => t === p || t.startsWith(p) || t.startsWith(p.replace(/-$/, ":")))

export async function loadRecipesModule(repoRoot, rel = "src/components/ui/recipes.ts") {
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
  if (!esbuild) throw new Error("仓里没有 esbuild")
  const out = await esbuild.build({
    entryPoints: [path.join(repoRoot, rel)],
    bundle: true,
    format: "esm",
    write: false,
    platform: "neutral",
    target: "es2022",
  })
  return import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"))
}

export async function loadTs(repoRoot) {
  const require = createRequire(path.join(repoRoot, "package.json"))
  for (const p of ["typescript", "../node_modules/typescript"]) {
    try {
      return require(p)
    } catch {}
  }
  throw new Error("仓里没有 typescript")
}

const tokens = (s) => s.split(/\s+/).filter(Boolean)

/**
 * 解析一个控件的目标配方。
 * 返回 { recipe, keep[], dropped[] } 或 { blocked: "原因" }。
 *
 * 查表分两级，都只允许「纯布局类」的差别：
 *  1. 逐字命中 RECIPE_FROM；
 *  2. 去掉 LAYOUT_TOKENS、忽略顺序后命中 —— 同一个配方多写了个 `shrink-0` 或把类顺序换了，仍然是它。
 * 两级都不中时给诊断（near:<配方>:-缺少的类 +多出来的类），让 571 处未归属写法能按「离谁最近」排队，
 * 而不是只得到一句 no-mapping。
 */
export function resolveRecipe(cls, mod) {
  const { RECIPE, RECIPE_FROM, LAYOUT_TOKENS } = mod
  const layout = new Set(LAYOUT_TOKENS || [])
  const list = tokens(cls)
  let recipeName = RECIPE_FROM[list.join(" ")]
  if (!recipeName) {
    const key = list.filter((t) => !layout.has(t)).sort().join(" ")
    for (const [k, v] of Object.entries(RECIPE_FROM)) {
      if (tokens(k).filter((t) => !layout.has(t)).sort().join(" ") === key) {
        recipeName = v
        break
      }
    }
  }
  if (!recipeName) {
    const set = new Set(list)
    let best = null
    for (const [k, v] of Object.entries(RECIPE_FROM)) {
      const kt = tokens(k)
      const hit = kt.filter((t) => set.has(t)).length
      const score = hit / Math.max(kt.length, list.length)
      if (!best || score > best.score) best = { score, v, kt }
    }
    if (best && best.score >= 0.6) {
      const miss = best.kt.filter((t) => !set.has(t))
      const extra = list.filter((t) => !best.kt.includes(t))
      // 差在**状态类**上（hover:/disabled:/focus: …）时不报 near：那会让人以为是「同一个配方多写了个类」，
      // 实际上是「按下/悬停/禁用时的长相不同」，只能人来决定要不要改状态口径。
      const stateMiss = miss.filter((t) => t.includes(":"))
      const stateExtra = extra.filter((t) => t.includes(":"))
      if (stateMiss.length || stateExtra.length) {
        return {
          blocked: `state-token-mismatch:-${stateMiss.join(",") || "∅"}+${stateExtra.join(",") || "∅"}`,
        }
      }
      return { blocked: `near:${best.v}:-${miss.join(",") || "∅"}+${extra.join(",") || "∅"}` }
    }
    return { blocked: "no-mapping" }
  }
  const recipeCls = RECIPE[recipeName]
  if (!recipeCls) return { blocked: `配方 ${recipeName} 不在 RECIPE 表里` }
  const inRecipe = new Set(tokens(recipeCls))
  const keep = []
  const dropped = []
  const unexplained = []
  for (const t of tokens(cls)) {
    if (inRecipe.has(t)) {
      dropped.push(t)
      continue
    }
    if (LAYOUT_TOKENS.includes(t)) {
      keep.push(t)
      continue
    }
    // 带状态前缀的类（hover:/focus:/disabled:/active:/placeholder:/file: …）**只有逐字在配方里**才算被吸收。
    // 理由：配方替换会丢掉调用点的 className，而测量台只量静息态 —— 丢了 `disabled:opacity-40`，
    // 页面静止时一模一样，按下禁用的那一刻才少一层变暗，任何闸门都看不见。
    // 所以这类 token 不允许「被视觉吸收」，宁可报 needs-hands。
    if (isVisual(t)) {
      if (t.includes(':')) {
        return { blocked: `state-token-not-in-recipe:${t}` }
      }
      dropped.push(t)
      continue
    }
    unexplained.push(t)
  }
  if (unexplained.length) return { blocked: "unexplained-token:" + unexplained.join(",") }
  return { recipe: recipeName, keep, dropped }
}

/**
 * 在一个文件里找可归一的控件，生成编辑指令（不动文件）。
 */
export function analyzeFile(ts, file, src, mod) {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const edits = []
  const skipped = []
  const ATOMS = new Set(["Button", "Input", "Select", "Textarea"])
  const visit = (n) => {
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const name = n.tagName.getText(sf)
      if (ATOMS.has(name)) {
        const attrs = n.attributes.properties.filter(ts.isJsxAttribute)
        const get = (k) => attrs.find((a) => a.name.getText(sf) === k)
        const bare = get("variant")
        const unstyled = get("unstyled")
        const isBare = (bare && bare.initializer && bare.initializer.getText(sf).includes("bare")) || !!unstyled
        const cn = get("className")
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
        if (!isBare) {
          /* 已归一或不归本车道管 */
        } else if (!cn) {
          skipped.push({ line, reason: "bare 但无 className（无处可归）" })
        } else if (!ts.isStringLiteral(cn.initializer)) {
          skipped.push({ line, reason: "className 是表达式（cn(...)），交给人" })
        } else {
          const r = resolveRecipe(cn.initializer.text, mod)
          if (r.blocked) skipped.push({ line, reason: r.blocked, cls: cn.initializer.text })
          else
            edits.push({
              line,
              atom: name,
              recipe: r.recipe,
              keep: r.keep,
              dropped: r.dropped,
              bareStart: bare ? bare.getStart(sf) : unstyled.getStart(sf),
              bareEnd: bare ? bare.getEnd() : unstyled.getEnd(),
              bareAttr: bare ? "variant" : "unstyled",
              bareRaw: bare ? bare.getText(sf) : "unstyled",
              cnStart: cn.getStart(sf),
              cnEnd: cn.getEnd(),
              cnRaw: cn.getText(sf),
            })
        }
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return { edits, skipped }
}

/** 把编辑指令落到文本上（从后往前替换，避免偏移错位）。 */
export function applyEdits(src, edits, { atomProp = "recipe" } = {}) {
  let out = src
  const sorted = [...edits].sort((a, b) => b.bareStart - a.bareStart)
  for (const e of sorted) {
    const replacement = `${atomProp}="${e.recipe}"`
    out = out.slice(0, e.bareStart) + replacement + out.slice(e.bareEnd)
    // className：没有布局残留就整个删掉，否则换成布局类字面量
    const offset = replacement.length - (e.bareEnd - e.bareStart)
    const cnStart = e.cnStart + offset
    const cnEnd = e.cnEnd + offset
    if (e.keep.length) {
      const keepText = e.keep.join(" ")
      // 保留原有引号风格
      const quote = e.cnRaw.includes('"') ? '"' : "'"
      out = out.slice(0, cnStart) + `className=${quote}${keepText}${quote}` + out.slice(cnEnd)
    } else {
      // 连带删掉前面的空白，避免留下双空格
      let s = cnStart
      while (s > 0 && /\s/.test(out[s - 1])) s--
      out = out.slice(0, s) + out.slice(cnEnd)
    }
  }
  return out
}

export async function normalizeFile(repoRoot, relPath, mod, ts) {
  const file = path.join(repoRoot, relPath)
  const src = fs.readFileSync(file, "utf8")
  const { edits, skipped } = analyzeFile(ts, file, src, mod)
  if (!edits.length) return { file: relPath, edits: [], skipped, changed: false }
  const next = applyEdits(src, edits)
  return { file: relPath, edits, skipped, changed: next !== src, before: src, after: next }
}

/** AST 版裸控件计数：正则会被类型声明、报错文案里的 `unstyled` 骗到。 */
export function countBare(ts, file, src) {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const ATOMS = new Set(["Button", "Input", "Select", "Textarea"])
  let n = 0
  const visit = (node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (ATOMS.has(node.tagName.getText(sf))) {
        const attrs = node.attributes.properties.filter(ts.isJsxAttribute)
        const bare = attrs.some((a) => a.name.getText(sf) === "variant" && a.initializer && a.initializer.getText(sf).includes("bare"))
        if (bare || attrs.some((a) => a.name.getText(sf) === "unstyled")) n++
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return n
}
