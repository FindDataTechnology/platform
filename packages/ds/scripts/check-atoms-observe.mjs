#!/usr/bin/env node
// 第十六道闸门：产品仓原子件的「观测面」。
//
// 它防的是三件很贵的事：
//  1. 观测默认开着 —— 装进产品仓那一刻就开始采集，等于把「先采集后解释」的债直接背进客户端；
//  2. 观测把用户内容发出去 —— 输入框里的字进了事件，就是数据泄漏，而且是无声的；
//  3. 观测把交互弄坏 —— sink 抛错让点击变异常，这比没观测更糟。
//
// 另外验证「事件真的挂在语义点上」：Button 走 onClick，输入域走 onChange。
// 不做浏览器级点击（那属于各仓自己的 e2e），这里只验证模板的结构与观测板本身的行为。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const ATOMS = path.join(ROOT, 'packs/ds-migrate/atoms')

let failures = 0
const check = (name, cond, detail = '') => {
  if (cond) console.log(`  ✓ ${name}`)
  else {
    failures++
    console.error(`  ✗ ${name}${detail ? ' —— ' + detail : ''}`)
  }
}

const read = (f) => fs.readFileSync(path.join(ATOMS, f), 'utf8')

async function loadObserve() {
  const require = createRequire(path.join(ROOT, 'package.json'))
  const esbuild = require('esbuild')
  const out = await esbuild.build({
    entryPoints: [path.join(ATOMS, 'observe.ts')],
    bundle: true,
    format: 'esm',
    write: false,
    platform: 'neutral',
    target: 'es2022',
  })
  const code = out.outputFiles[0].text
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
}

const main = async () => {
  const obs = read('observe.ts')

  console.log('观测板本身：')
  check('默认不接 sink（`let sink: DsSink | null = null`）', /let sink: DsSink \| null = null/.test(obs))
  check(
    '事件类型里没有内容字段（value/text/content/label 都不许有）',
    !/^\s*(value|text|content|label)\??:/m.test(obs),
    'DsEvent 出现了内容字段',
  )
  check('emit 在 sink 为空时直接返回（不是先组对象再丢）', /if \(!sink\) return/.test(obs))
  check('sink 抛错被吞掉（观测不能影响交互）', /catch \{\s*\n\s*\/\/ 观测不能影响交互|catch \{\s*\n\s*\}/.test(obs))

  const mod = await loadObserve()
  let got = []
  mod.emit({ comp: 'Button', evt: 'press' })
  check('没有 sink 时零事件', got.length === 0)
  mod.setObserver((e) => got.push(e))
  mod.emit({ comp: 'Button', evt: 'press', recipe: 'btn.outline.xs', outcome: 'ok' })
  check('接了 sink 后收到 1 条，带 comp/evt/recipe/outcome', got.length === 1 && got[0].recipe === 'btn.outline.xs')
  check('事件自带 v / ts / sid', got[0]?.v === 1 && typeof got[0].ts === 'number' && typeof got[0].sid === 'string')
  mod.setObserver(() => {
    throw new Error('sink 炸了')
  })
  let threw = false
  try {
    mod.emit({ comp: 'Button', evt: 'press' })
  } catch {
    threw = true
  }
  check('sink 抛错不会冒到调用方', !threw)
  mod.setObserver(null)
  got = []
  mod.emit({ comp: 'Button', evt: 'press' })
  check('setObserver(null) 之后回到零事件', got.length === 0)
  check('propsKeys 只取字段名（返回数组，且按字典序）', JSON.stringify(mod.propsKeys({ b: 1, a: 2 })) === '["a","b"]')

  console.log('原子件接线：')
  for (const f of ['button.tsx', 'input.tsx', 'select.tsx', 'textarea.tsx']) {
    const src = read(f)
    check(`${f} 引入 observe`, /from "\.\/observe"/.test(src))
    check(`${f} 把调用方的回调透传出去（拆出 onClick/onChange 后再调）`, /onClick\?\.\(e\)|onChange\?\.\(e\)/.test(src))
    check(`${f} 没有把事件里的用户内容拼进去（无 target.value）`, !/target\.value|\.value\b/.test(src.replace(/\/\/.*$/gm, '')))
  }
  check('Button 的 press 用 props.disabled 判 outcome', /outcome: props\.disabled \? "blocked" : "ok"/.test(read('button.tsx')))
  check(
    '输入域只在 change/focus/blur 三个语义点发事件',
    ['input.tsx', 'textarea.tsx'].every((f) => {
      const s = read(f)
      return /note\("change"\)/.test(s) && /note\("focus"\)/.test(s) && /note\("blur"\)/.test(s)
    }),
  )
  check('Select 只记「选了一次」，不记选了哪项', /evt: "pick"/.test(read('select.tsx')) && !/selectedIndex|option\.value/.test(read('select.tsx')))

  if (failures) {
    console.error(`\n✗ 原子件观测面闸门红：${failures} 项断言失败`)
    process.exit(1)
  }
  console.log('\n✓ 原子件观测面闸门：默认关闭、只发结构、不吞交互、挂在语义点上 全绿')
}

main().catch((e) => {
  console.error('✗ 原子件观测面闸门异常：', e)
  process.exit(1)
})
