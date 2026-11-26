/**
 * Gate B 字体探针（临时诊断用）。
 *
 * 目的：确认 node-canvas 3.2.3 + Pango 在 Windows 上
 *   1) 能否用 registerFont 注册任意字体（用系统 arial.ttf 作阳性对照）
 *   2) 中文路径下的 Noto OTF 是否可注册
 *   3) 复制到纯 ASCII 路径后是否可注册
 * 判定方式：Pango 对无法解析的字体族会打印
 *   "couldn't load font ... falling back to ..." 到 stderr；探针同时打印宽度。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../../..')
const requireFromNative = createRequire(path.resolve(repoRoot, 'native-renderer/package.json'))
const { createCanvas, registerFont } = requireFromNative('canvas')

const fontDir = path.resolve(repoRoot, 'openprint-render-dotnet/runtime/fonts')
const asciiDir = path.join(os.tmpdir(), 'op-gate-b-fonts')
fs.mkdirSync(asciiDir, { recursive: true })

const copies = [
  ['NotoSansCJKsc-Regular.otf', 'Sans-CJK'],
  ['NotoSerifCJKsc-Regular.otf', 'Serif-CJK'],
]
for (const [file, tag] of copies) {
  const src = path.join(fontDir, file)
  if (!fs.existsSync(src)) {
    console.log(`[probe] missing ${file}`)
    continue
  }
  const dst = path.join(asciiDir, `${tag}.otf`)
  fs.copyFileSync(src, dst)
}

const WINDIR = process.env.WINDIR ?? 'C:\\Windows'
const arialPath = path.join(WINDIR, 'Fonts', 'arial.ttf')

const registrations = []
function reg(file, family, weight, label) {
  if (!fs.existsSync(file)) {
    console.log(`[probe] skip ${label}: file not found ${file}`)
    return
  }
  registerFont(file, weight ? { family, weight } : { family })
  registrations.push({ label, family, weight: weight ?? 'normal', file })
}

// 全部注册必须在创建 Canvas 之前完成
reg(arialPath, 'GateArial', undefined, 'system-arial')
reg(arialPath, 'GateArialBold', 'bold', 'system-arial-bold')
reg(path.join(fontDir, 'NotoSansCJKsc-Regular.otf'), 'GateNotoCnPath', undefined, 'noto-cn-path')
reg(path.join(asciiDir, 'Sans-CJK.otf'), 'GateNotoAsciiPath', undefined, 'noto-ascii-path')
reg(path.join(asciiDir, 'Serif-CJK.otf'), 'GateNotoSerifAsciiPath', undefined, 'noto-serif-ascii-path')

console.log('[probe] registrations:', JSON.stringify(registrations, null, 2))

const canvas = createCanvas(300, 120)
const ctx = canvas.getContext('2d')
ctx.fillStyle = '#fff'
ctx.fillRect(0, 0, 300, 120)
ctx.fillStyle = '#000'

const probes = [
  ['__no_such_family__', 'control: expect fallback warning'],
  ['Arial', 'system family'],
  ['Microsoft YaHei', 'system CJK family'],
  ['GateArial', 'registered alias of arial.ttf'],
  ['GateArialBold', 'registered alias of arial.ttf as bold'],
  ['GateNotoCnPath', 'Noto OTF from 中文 path'],
  ['GateNotoAsciiPath', 'Noto OTF from ASCII temp path'],
  ['GateNotoSerifAsciiPath', 'Noto Serif OTF from ASCII temp path'],
  ['Noto Sans CJK SC', 'Noto family name from 中文 path registration'],
]

for (const [family, label] of probes) {
  ctx.font = `48px "${family}"`
  const m = ctx.measureText('中A')
  console.log(
    `[probe] family=${JSON.stringify(family)} label=${label} width=${m.width.toFixed(3)} ` +
      `ascent=${m.actualBoundingBoxAscent?.toFixed(3)} descent=${m.actualBoundingBoxDescent?.toFixed(3)}`,
  )
}

// 视觉区分：同一注册字形在 serif/sans 下像素应不同
function raster(family) {
  const c = createCanvas(64, 64)
  const g = c.getContext('2d')
  g.fillStyle = '#fff'
  g.fillRect(0, 0, 64, 64)
  g.fillStyle = '#000'
  g.font = `48px "${family}"`
  g.fillText('中', 4, 52)
  return c.toBuffer('raw')
}
const sansBuf = raster('GateNotoAsciiPath')
const serifBuf = raster('GateNotoSerifAsciiPath')
let diff = 0
for (let i = 0; i < sansBuf.length; i++) if (sansBuf[i] !== serifBuf[i]) diff++
console.log(`[probe] sans vs serif pixel-diff bytes=${diff} (0 => both hit same fallback face)`)

const a = raster('GateArial')
const n = raster('GateNotoAsciiPath')
let diff2 = 0
for (let i = 0; i < a.length; i++) if (a[i] !== n[i]) diff2++
console.log(`[probe] arial vs noto pixel-diff bytes=${diff2}`)
