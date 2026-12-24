// 产出测量台要用的 CSS：从当前源码重新跑一遍 Tailwind，落成固定路径的单文件。
// 为什么不用 dist/：dist 是上次 release 的产物，可能落后于源码，量它会张冠李戴。
import { build } from "vite"
import fs from "node:fs"
import path from "node:path"

const here = path.dirname(new URL(import.meta.url).pathname)
const web = path.resolve(here, "../..")
const outDir = path.join(web, ".dsm/.cache/css")

await build({
  configFile: path.join(web, "vite.config.ts"),
  root: web,
  logLevel: "warn",
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: { input: path.join(here, "entry.html") },
    cssMinify: false,
  },
})

const css = fs.readdirSync(path.join(outDir, "assets")).filter((f) => f.endsWith(".css"))
if (css.length !== 1) throw new Error(`期望 1 个 CSS，实际 ${css.length} 个`)
fs.mkdirSync(path.join(web, ".dsm/.cache"), { recursive: true })
fs.copyFileSync(path.join(outDir, "assets", css[0]), path.join(web, ".dsm/.cache/measure.css"))
console.log("measure.css", fs.statSync(path.join(web, ".dsm/.cache/measure.css")).size, "bytes")
