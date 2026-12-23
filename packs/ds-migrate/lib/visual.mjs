// 零依赖浏览器测量：真 Chrome + CDP（Node ≥22 自带 WebSocket），不引入 playwright/puppeteer。
//
// 为什么必须真浏览器：Tailwind 的 class 组合最终是浏览器算出来的。`p-2` + 16px 图标
// = 32px 这件事，只有 computedStyle 能证明；靠读 class 名字推断「等价」是自欺。

import { spawn } from "node:child_process"
import { createServer } from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const DEFAULT_CHROME = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/local/bin/chromium",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
]

export function findChrome(explicit) {
  const cands = explicit ? [explicit, ...DEFAULT_CHROME] : DEFAULT_CHROME
  for (const p of cands) if (p && fs.existsSync(p)) return p
  throw new Error("找不到 Chrome/Chromium：用 --chrome 指定，或装一个")
}

/** 极简静态服务器：只服务一个目录，避免 file:// 的各种手势限制。 */
export async function startServer(root) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://x")
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "") || "index.html"
    const file = path.join(root, rel)
    if (!file.startsWith(root)) {
      res.writeHead(403).end()
      return
    }
    fs.readFile(file, (err, buf) => {
      if (err) {
        res.writeHead(404).end()
        return
      }
      const ext = path.extname(file)
      const type =
        ext === ".html" ? "text/html; charset=utf-8" : ext === ".css" ? "text/css; charset=utf-8" : "application/octet-stream"
      res.writeHead(200, { "content-type": type }).end(buf)
    })
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const port = server.address().port
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((r) => server.close(r)),
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 启动无头 Chrome，连到它的 page target，返回一个 `evaluate`。 */
export async function openBrowser(url, { chromePath, timeoutMs = 30000 } = {}) {
  const chrome = findChrome(chromePath)
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "dsm-chrome-"))
  const port = 9200 + Math.floor(Math.random() * 500)
  const child = spawn(
    chrome,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--force-device-scale-factor=1",
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${port}`,
      "--window-size=1440,900",
      url,
    ],
    { stdio: "ignore" },
  )

  const deadline = Date.now() + timeoutMs
  let pageWs = null
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`)
      const list = await res.json()
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl)
      if (page) {
        pageWs = page.webSocketDebuggerUrl
        break
      }
    } catch {
      /* chrome 还没起来 */
    }
    await sleep(150)
  }
  if (!pageWs) {
    child.kill("SIGKILL")
    throw new Error("Chrome 没能在超时内暴露 CDP 端口")
  }

  const ws = new WebSocket(pageWs)
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true })
    ws.addEventListener("error", reject, { once: true })
  })

  let seq = 0
  const pending = new Map()
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message))
      else resolve(msg.result)
    }
  })
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })

  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw new Error("页面内异常: " + JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails))
    return r.result.value
  }

  // 等字体与样式就位：document.fonts.ready 之后再量，否则行高会抖动
  for (let i = 0; i < 100; i++) {
    const ready = await evaluate("document.readyState === 'complete' && !!document.body && document.body.children.length > 0")
    if (ready) break
    await sleep(100)
  }
  await evaluate("document.fonts.ready.then(() => true)").catch(() => {})

  return {
    evaluate,
    close: async () => {
      try {
        ws.close()
      } catch {}
      child.kill("SIGKILL")
      // Chrome 被杀后还会异步写回 profile 目录，立刻 rm 会 ENOTEMPTY；重试即可
      try {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
      } catch {
        /* 临时目录，留给系统清理 */
      }
    },
  }
}

/** 页面内取一个元素的几何 + 计算样式（只取与「长什么样」有关的字段）。 */
export const MEASURE_SNIPPET = String.raw`
(() => {
  // 颜色统一折算成 sRGB 四元组：oklch / oklab / rgb 三种序列化方式不能直接比字符串
  const cv = document.createElement("canvas")
  cv.width = cv.height = 1
  const cx = cv.getContext("2d", { willReadFrequently: true })
  const toRgb = (c) => {
    cx.clearRect(0, 0, 1, 1)
    cx.fillStyle = "#000"
    cx.fillStyle = c
    cx.fillRect(0, 0, 1, 1)
    const d = cx.getImageData(0, 0, 1, 1).data
    return [d[0], d[1], d[2], Math.round((d[3] / 255) * 100) / 100]
  }
  const style = (el) => {
    const cs = getComputedStyle(el)
    const r = el.getBoundingClientRect()
    return {
      w: Math.round(r.width * 100) / 100,
      h: Math.round(r.height * 100) / 100,
      padTop: cs.paddingTop, padRight: cs.paddingRight, padBottom: cs.paddingBottom, padLeft: cs.paddingLeft,
      fontSize: cs.fontSize, lineHeight: cs.lineHeight, fontWeight: cs.fontWeight,
      radius: cs.borderTopLeftRadius, borderWidth: cs.borderTopWidth,
      borderColor: toRgb(cs.borderTopColor), background: toRgb(cs.backgroundColor), color: toRgb(cs.color),
      gap: cs.columnGap,
      children: el.querySelectorAll("[data-fixture-inner]").length,
    }
  }
  const out = {}
  for (const el of document.querySelectorAll("[data-fixture]")) out[el.dataset.fixture] = style(el)
  return out
})()
`

/** 对同一页，在浅色/暗色下各量一遍。 */
export async function measureBothThemes(browser, themes = ["light", "dark"]) {
  const result = {}
  for (const theme of themes) {
    await browser.evaluate(`document.documentElement.setAttribute("data-theme", ${JSON.stringify(theme)}); true`)
    await new Promise((r) => setTimeout(r, 120))
    result[theme] = await browser.evaluate(MEASURE_SNIPPET)
  }
  return result
}
