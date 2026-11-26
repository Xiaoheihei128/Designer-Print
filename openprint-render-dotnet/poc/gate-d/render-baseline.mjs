/**
 * Gate D Node 基线（WSL + Noto + node-canvas/Pango）：
 * 只做绘制——读取 C# Jint 输出的 LayoutResult JSON，逐页出 PNG。
 *
 * 运行（WSL）：
 *   NODE_PATH=/home/lenovo/gate-b/node_modules \
 *   GATE_D_FONTS="/mnt/d/.../runtime/fonts" \
 *   node render-baseline.mjs --out out/node-png
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

function argValue(flag, fallback) {
  const i = process.argv.indexOf(flag)
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback
}

const casesDir = path.resolve(argValue('--cases', path.join(here, '../gate-c/out/csharp-cases')))
const outDir = path.resolve(argValue('--out', path.join(here, 'out/node-png')))
const select = argValue('--select', '02,03,07,08,11,31,33,34')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
const dpis = argValue('--dpi', '96,192')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isFinite(n) && n > 0)

const require = createRequire(import.meta.url)
const bundle = require(path.join(here, 'dist/baseline.cjs'))
const canvasMod = require('canvas')

const fontCheck = await bundle.fontCheck(canvasMod.createCanvas)
bundle.assertFontsAvailable()
const fontCapabilities = bundle.fontCapabilities()

fs.mkdirSync(outDir, { recursive: true })
const summary = []

for (const seq of select) {
  const file = path.join(casesDir, `${seq}.json`)
  if (!fs.existsSync(file)) {
    console.error(`[gate-d-node] missing case ${file}`)
    process.exitCode = 1
    continue
  }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (data.error || !data.layout) {
    console.error(`[gate-d-node] case ${seq} has no layout: ${data.error ?? 'unknown'}`)
    process.exitCode = 1
    continue
  }
  const layout = data.layout
  const caseDir = path.join(outDir, `case-${seq}`)
  for (const dpi of dpis) {
    const started = Date.now()
    const pages = await bundle.renderLayout(layout, { dpi })
    const dpiDir = path.join(caseDir, `dpi-${dpi}`)
    fs.mkdirSync(dpiDir, { recursive: true })
    for (const p of pages) {
      const png = bundle.encodePage(p, 'png')
      fs.writeFileSync(path.join(dpiDir, `page-${String(p.index).padStart(3, '0')}.png`), png)
      summary.push({
        case: seq,
        name: data.name,
        dpi,
        index: p.index,
        pageNo: p.pageNo,
        widthPx: p.widthPx,
        heightPx: p.heightPx,
        bytes: png.length,
      })
    }
    console.log(`[gate-d-node] case ${seq} ${data.name} dpi=${dpi}: ${pages.length} page(s), ${Date.now() - started}ms`)
  }
}

fs.writeFileSync(path.join(outDir, '_summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
fs.writeFileSync(
  path.join(outDir, '_meta.json'),
  `${JSON.stringify(
    {
      label: 'node-canvas-pango-noto-wsl',
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      canvasVersion: require('canvas/package.json').version,
      fontCheck,
      fontCapabilities,
      casesDir,
      select,
      dpis,
      bundle: { path: path.join(here, 'dist/baseline.cjs'), bytes: fs.statSync(path.join(here, 'dist/baseline.cjs')).size },
    },
    null,
    2,
  )}\n`,
  'utf8',
)
console.log(`[gate-d-node] done: ${summary.length} page(s) -> ${outDir}`)
