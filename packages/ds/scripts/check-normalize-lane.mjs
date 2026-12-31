#!/usr/bin/env node
// 第十五道闸门：normalize 车道（裸原子件 → 命名配方）的自证。
//
// 它防的是三种静默腐坏：
//  1. 引擎把「归不了因」的视觉类悄悄丢掉 —— 页面长相变了，没人察觉；
//  2. 表达式（cn(...)）被猜着改 —— 猜错就是无声的视觉改动；
//  3. 跑两次结果不同 —— 台账记的指纹第二次就对不上，归一变成不可重放的操作。
//
// 夹具在系统临时目录现造，不落在仓里：这条闸门验的是「分类规则」，不是某个页面的写法。
// 真几何的判定不在这里（那要真 Chrome），在 `dsm visual`。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  analyzeFile,
  applyEdits,
  countBare,
  loadRecipesModule,
  loadTs,
  resolveRecipe,
} from '../packs/ds-migrate/lib/normalize.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

let failures = 0
const check = (name, cond, detail = '') => {
  if (cond) console.log(`  ✓ ${name}`)
  else {
    failures++
    console.error(`  ✗ ${name}${detail ? ' —— ' + detail : ''}`)
  }
}

// 最小配方表：形状必须和产品仓里的 recipes.ts 一致（RECIPE / RECIPE_FROM / LAYOUT_TOKENS）
const RECIPES_TS = `
export const RECIPE = {
  "icon.sm": "inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted",
  "row.nav": "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted",
}
export const LAYOUT_TOKENS = ["shrink-0", "ml-auto", "min-w-0", "truncate", "flex-1"]
export const RECIPE_FROM = {
  "inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted": "icon.sm",
  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted": "row.nav",
}
`

const SRC = `import { Button } from "./button"

export function Demo({ onPick, showBadge }) {
  return (
    <div>
      {/* 1 字面量、可按 RECIPE_FROM 归 */}
      <Button variant="bare" className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted shrink-0">x</Button>

      {/* 2 表达式：不许猜 */}
      <Button variant="bare" className={onPick ? "a" : "b"}>y</Button>

      {/* 3 bare 但没有 className：无处可归 */}
      <Button variant="bare">z</Button>

      {/* 4 有归不了因的 token：整件不许动 */}
      <Button variant="bare" className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted legend-only">w</Button>

      {/* 5 没有映射：不动 */}
      <Button variant="bare" className="h-8 px-3 legend-nomap">v</Button>

      {/* 7 配方之外多一个状态类（disabled:）：不许当视觉类吸收，整件交给人 */}
      <Button variant="bare" className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted disabled:opacity-40">t</Button>

      {/* 8 状态类的值不同（hover 换了底色）：同样不许吸收 */}
      <Button variant="bare" className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent">s</Button>

      {/* 6 已经归一：不再计入 */}
      <Button recipe="row.nav" className="shrink-0">u</Button>
      {showBadge ? <span className="unstyled">not-a-control</span> : null}
    </div>
  )
}

type Props = { variant?: "bare" | "primary"; unstyled?: boolean }
const doc = "unstyled 只是文案，不是控件"
`

async function main() {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-normalize-'))
  fs.mkdirSync(path.join(sandbox, 'src/components/ui'), { recursive: true })
  fs.writeFileSync(path.join(sandbox, 'src/components/ui/recipes.ts'), RECIPES_TS)
  fs.writeFileSync(path.join(sandbox, 'package.json'), JSON.stringify({ name: 'normalize-fixture', type: 'module' }))
  // esbuild / typescript 从本仓解析
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(sandbox, 'node_modules'))
  const file = path.join(sandbox, 'src/demo.tsx')
  fs.writeFileSync(file, SRC)

  const mod = await loadRecipesModule(sandbox, 'src/components/ui/recipes.ts')
  const ts = await loadTs(sandbox)
  const { edits, skipped } = analyzeFile(ts, file, SRC, mod)

  console.log('分类：')
  check('字面量命中 RECIPE_FROM → 1 处可自动归', edits.length === 1, `实际 ${edits.length}`)
  check('可自动归的目标配方是 icon.sm', edits[0]?.recipe === 'icon.sm', String(edits[0]?.recipe))
  check('布局类留在 className（shrink-0）', JSON.stringify(edits[0]?.keep) === '["shrink-0"]', JSON.stringify(edits[0]?.keep))
  const reasons = skipped.map((s) => s.reason).join(' | ')
  check('表达式 className → 交给人', reasons.includes('表达式'), reasons)
  check('bare 无 className → 交给人', reasons.includes('无 className'), reasons)
  check('多出视觉类 → 阻塞并给出「离谁最近」', reasons.includes('near:row.nav') && reasons.includes('+legend-only'), reasons)
  check('没有映射 → 不动', reasons.includes('no-mapping'), reasons)
  check('裸控件计数只数真控件（7 处，span/类型声明/文案不算）', countBare(ts, file, SRC) === 7, String(countBare(ts, file, SRC)))

  check(
    '配方之外多出的 disabled: 状态类 → 阻塞（不许当视觉类吸收）',
    reasons.includes('state-token-mismatch:-∅+disabled:opacity-40'),
    reasons,
  )
  check(
    '状态类值不同（hover:bg-accent）→ 阻塞，不是「同一个配方换个 hover」',
    reasons.includes('state-token-mismatch:-hover:bg-muted+hover:bg-accent'),
    reasons,
  )

  // 一条规则一条反例：配方不存在时必须阻塞，而不是写出一个指向空气的 recipe
  const ghost = resolveRecipe('inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted', {
    ...mod,
    RECIPE: { ...mod.RECIPE, 'icon.sm': undefined },
  })
  check('配方在 RECIPE 表里缺失 → 阻塞', String(ghost.blocked).includes('不在 RECIPE 表里'), String(ghost.blocked))

  console.log('落笔：')
  const after = applyEdits(SRC, edits)
  check('bare → recipe，且 className 只留布局类', after.includes('recipe="icon.sm" className="shrink-0"'))
  check('被丢掉的视觉类真的消失（h-7 不再出现在该控件上）', !/recipe="icon\.sm"[^>]*h-7/.test(after))
  check('其余控件一字未动（表达式那件还在）', after.includes('className={onPick ? "a" : "b"}'))
  check('带 disabled: 的那件一字未动（仍裸着）', after.includes('hover:bg-muted disabled:opacity-40'))
  check('已归一的控件不重复改', (after.match(/recipe="row\.nav"/g) || []).length === 1)

  const second = analyzeFile(ts, file, after, mod)
  check('幂等：产物再跑一遍 0 编辑', second.edits.length === 0, `实际 ${second.edits.length}`)
  check('幂等：产物里裸控件少 1（7 → 6）', countBare(ts, file, after) === 6, String(countBare(ts, file, after)))

  fs.rmSync(sandbox, { recursive: true, force: true })

  if (failures) {
    console.error(`\n✗ normalize 车道闸门红：${failures} 项断言失败`)
    process.exit(1)
  }
  console.log('\n✓ normalize 车道闸门：分类规则、阻塞理由、幂等、计数 17 项断言全绿')
}

main().catch((e) => {
  console.error('✗ normalize 车道闸门异常：', e)
  process.exit(1)
})
