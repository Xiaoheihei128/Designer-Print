/** Gate D 字体垂直度量探针：node-canvas 的 fontBoundingBox* vs C# SKFontMetrics。 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const { createCanvas, registerFont } = require('canvas')

const dir = process.env.GATE_D_FONTS || path.resolve(here, '../../runtime/fonts')
const entries = [
  ['NotoSansCJKsc-Regular.otf', 'Noto Sans CJK SC', 'normal'],
  ['NotoSansCJKsc-Bold.otf', 'Noto Sans CJK SC', 'bold'],
  ['NotoSerifCJKsc-Regular.otf', 'Noto Serif CJK SC', 'normal'],
  ['NotoSerifCJKsc-Bold.otf', 'Noto Serif CJK SC', 'bold'],
]
for (const [file, family, weight] of entries) {
  registerFont(path.join(dir, file), { family, weight })
}

const ctx = createCanvas(10, 10).getContext('2d')
const out = []
for (const [family, weight] of [
  ['Noto Sans CJK SC', 'normal'],
  ['Noto Sans CJK SC', 'bold'],
  ['Noto Serif CJK SC', 'normal'],
  ['Noto Serif CJK SC', 'bold'],
]) {
  for (const size of [12, 16, 12 * 96 / 72, 9 * 96 / 72, 24, 32, 48]) {
    ctx.font = `${weight === 'bold' ? 'bold ' : ''}${size}px "${family}"`
    const m = ctx.measureText('中Ag')
    out.push({
      family,
      weight,
      size,
      fontBoundingBoxAscent: m.fontBoundingBoxAscent,
      fontBoundingBoxDescent: m.fontBoundingBoxDescent,
      actualBoundingBoxAscent: m.actualBoundingBoxAscent,
      actualBoundingBoxDescent: m.actualBoundingBoxDescent,
      width: m.width,
    })
  }
}
const file = path.join(here, 'out/node-font-metrics.json')
fs.mkdirSync(path.dirname(file), { recursive: true })
fs.writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`, 'utf8')
console.log(JSON.stringify(out, null, 2))
