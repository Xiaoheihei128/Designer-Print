/**
 * Gate C Node oracle：真实字体度量（Pango + Noto，WSL）下的**完整布局**。
 *
 * 与 Gate A oracle 用同一个同步边界 bundle，只把 __op_measure 从 dummy 换成
 * 与生产 CanvasMeasurer 等价的真实实现：
 *   text '' → ' '；fontPx = pt×96/72；widthPx = widthMm/MM_PER_PX；
 *   lineHeight 默认 1.35；letterSpacing 0；family 走新开源字体映射。
 *
 * C# 侧（poc/GateC）必须逐项一致。
 *
 * 用法（WSL）：
 *   GATE_C_CANVAS_ROOT=/home/lenovo/gate-b node node-oracle.mjs \
 *     [--cases ../gate-a/out/cases] [--out out/node-cases] \
 *     [--fonts ../../runtime/fonts] [--text-layout ../gate-b/dist/text-layout.mjs] \
 *     [--canvas-root /home/lenovo/gate-b] [--bundle dist/layout.bundle.js]
 */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../../..')

function argValue(flag, fallback) {
  const i = process.argv.indexOf(flag)
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback
}

const casesDir = path.resolve(argValue('--cases', path.join(here, '../gate-a/out/cases')))
const outDir = path.resolve(argValue('--out', path.join(here, 'out/node-cases')))
const fontDir = path.resolve(argValue('--fonts', path.join(repoRoot, 'openprint-render-dotnet/runtime/fonts')))
const canvasRoot = path.resolve(
  argValue('--canvas-root', process.env.GATE_C_CANVAS_ROOT ?? process.env.GATE_B_CANVAS_ROOT ?? path.join(repoRoot, 'native-renderer')),
)
const textLayoutPath = path.resolve(argValue('--text-layout', path.join(here, '../gate-b/dist/text-layout.mjs')))
const bundlePath = path.resolve(argValue('--bundle', path.join(here, 'dist/layout.bundle.js')))

const requireFromCanvasRoot = createRequire(path.join(canvasRoot, 'package.json'))
const { createCanvas, registerFont } = requireFromCanvasRoot('canvas')
const { layoutText } = await import(pathToFileURL(textLayoutPath).href)

const MM_PER_PX = 25.4 / 96
const DEFAULT_LINE_HEIGHT = 1.35

/* ------------------------- 开源字体基线（与 C# 一致） ------------------------- */

const FONTS = [
  ['NotoSansCJKsc-Regular.otf', 'Noto Sans CJK SC', 'normal'],
  ['NotoSansCJKsc-Bold.otf', 'Noto Sans CJK SC', 'bold'],
  ['NotoSerifCJKsc-Regular.otf', 'Noto Serif CJK SC', 'normal'],
  ['NotoSerifCJKsc-Bold.otf', 'Noto Serif CJK SC', 'bold'],
]
const registered = []
for (const [file, family, weight] of FONTS) {
  const p = path.join(fontDir, file)
  if (!fs.existsSync(p)) {
    console.error(`[gate-c] REQUIRED font missing: ${p}`)
    process.exit(2)
  }
  registerFont(p, { family, weight })
  registered.push({
    file,
    family,
    weight,
    bytes: fs.statSync(p).size,
    sha256: createHash('sha256').update(fs.readFileSync(p)).digest('hex'),
  })
}

const SANS = 'Noto Sans CJK SC'
const SERIF = 'Noto Serif CJK SC'

const SANS_TOKENS = new Set([
  'microsoft yahei', '微软雅黑', 'source han sans cn', 'source han sans sc', 'source han sans',
  '思源黑体', 'pingfang sc', '苹方', 'simhei', '黑体', 'sans-serif', 'system-ui',
])
const SERIF_TOKENS = new Set([
  'source han serif cn', 'source han serif sc', 'source han serif', '思源宋体',
  'simsun', '宋体', 'serif',
])

/** 与 C# GateC.ResolveFamilyKey 一致：只看族名 token，落到 sans / serif。 */
function resolveFamilyKey(requested) {
  const declared = String(requested ?? '').trim()
  if (!declared) return 'sans'
  for (const token of declared.split(',').map((t) => t.trim().replace(/^["']|["']$/g, '').toLowerCase()).filter(Boolean)) {
    if (SERIF_TOKENS.has(token)) return 'serif'
    if (SANS_TOKENS.has(token)) return 'sans'
  }
  return /serif|宋|song|simsun/i.test(declared) ? 'serif' : 'sans'
}

function familyName(key) {
  return key === 'serif' ? SERIF : SANS
}

/* ------------------------------- 宽度测量 ------------------------------- */

const canvas = createCanvas(1, 1)
const ctx = canvas.getContext('2d')
let lastFont = ''
const widthCache = new Map()

function rawMeasure(text, fontPx, weight, family) {
  if (!text) return 0
  // 度量契约：制表符按 CSS white-space 折叠语义等价于单空格。
  if (text.includes('\t')) text = text.replace(/\t/g, ' ')
  const font = `${weight === 'bold' ? 'bold ' : ''}${fontPx}px "${family}"`
  if (font !== lastFont) {
    ctx.font = font
    lastFont = font
  }
  const key = `${font} ${text}`
  const hit = widthCache.get(key)
  if (hit !== undefined) return hit
  const w = ctx.measureText(text).width
  if (widthCache.size > 20000) widthCache.clear()
  widthCache.set(key, w)
  return w
}

function assertFontsEffective() {
  const raster = (family) => {
    const c = createCanvas(64, 64)
    const g = c.getContext('2d')
    g.fillStyle = '#fff'
    g.fillRect(0, 0, 64, 64)
    g.fillStyle = '#000'
    g.font = `48px "${family}"`
    g.fillText('中', 4, 52)
    return c.toBuffer('raw')
  }
  const a = raster(SANS)
  const b = raster(SERIF)
  let diff = 0
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++
  if (diff === 0) {
    throw new Error('FONT_SETUP_FAILED: registered fonts are not effective (sans and serif raster identical)')
  }
  return { checked: true, sansSerifPixelDiffBytes: diff }
}

const fontCheck = assertFontsEffective()

/* ------------------------------- 宿主度量 ------------------------------- */

/** 与 C# GateC/Program.cs Measure 逐项一致。 */
function measure(text, fontSize, fontWeight, widthMm, wrap) {
  const fontPx = Number(fontSize) * 96 / 72
  const widthPx = wrap === false || !(Number(widthMm) > 0) ? Infinity : Number(widthMm) / MM_PER_PX
  const weight = fontWeight === 'bold' ? 'bold' : 'normal'
  const family = familyName(resolveFamilyKey(undefined))
  const source = text === '' ? ' ' : String(text)
  const layout = layoutText(
    source,
    {
      fontPx,
      fontFamily: family,
      fontWeight: weight,
      lineHeight: DEFAULT_LINE_HEIGHT,
      letterSpacingPx: 0,
      widthPx,
      wrap: wrap !== false,
    },
    rawMeasure,
  )
  const heightMm = layout.heightPx * MM_PER_PX
  const lines = Math.max(1, layout.lines.length)
  return `${heightMm}|${lines}`
}

globalThis.__op_measure = measure

/* --------------------------------- 执行 --------------------------------- */

if (!fs.existsSync(bundlePath)) {
  console.error(`[gate-c] bundle not found: ${bundlePath}; run node build.mjs first`)
  process.exit(2)
}
if (!fs.existsSync(casesDir)) {
  console.error(`[gate-c] cases dir not found: ${casesDir}`)
  process.exit(2)
}

const nativePromise = globalThis.Promise
try {
  const code = fs.readFileSync(bundlePath, 'utf8')
  vm.runInThisContext(code, { filename: 'layout.bundle.js' })
  const layoutFn = globalThis.__op_layout
  if (typeof layoutFn !== 'function') throw new Error('bundle did not expose __op_layout')

  const files = fs.readdirSync(casesDir).filter((f) => f.endsWith('.json')).sort()
  if (files.length === 0) throw new Error(`no case files in ${casesDir}`)
  const jobs = files.map((f) => JSON.parse(fs.readFileSync(path.join(casesDir, f), 'utf8')))

  fs.mkdirSync(outDir, { recursive: true })
  const summary = []
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i]
    const started = Date.now()
    try {
      const layoutJson = layoutFn(
        JSON.stringify(job.template),
        JSON.stringify(job.data ?? {}),
        JSON.stringify(job.options ?? { maxPages: 50, rowSpanHeight: 'expand' }),
      )
      const ms = Date.now() - started
      fs.writeFileSync(
        path.join(outDir, `${String(i + 1).padStart(2, '0')}.json`),
        `{"name":${JSON.stringify(job.name)},"ms":${ms},"layout":${layoutJson}}\n`,
        'utf8',
      )
      summary.push({ index: i + 1, name: job.name, ok: true, ms, bytes: layoutJson.length })
      console.log(`[gate-c] ${i + 1}/${jobs.length} ${job.name}: ${ms}ms, ${layoutJson.length} bytes`)
    } catch (err) {
      const ms = Date.now() - started
      const message = String(err && err.stack ? err.stack : err)
      fs.writeFileSync(
        path.join(outDir, `${String(i + 1).padStart(2, '0')}.json`),
        `{"name":${JSON.stringify(job.name)},"error":${JSON.stringify(message)}}\n`,
        'utf8',
      )
      summary.push({ index: i + 1, name: job.name, ok: false, ms, error: message })
      console.error(`[gate-c] ${i + 1}/${jobs.length} ${job.name}: ERROR ${message}`)
    }
  }
  fs.writeFileSync(path.join(outDir, '_summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
  fs.writeFileSync(
    path.join(outDir, '_meta.json'),
    `${JSON.stringify(
      {
        label: 'node-pango-noto',
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        canvasVersion: requireFromCanvasRoot('canvas/package.json').version,
        fontDir,
        fonts: registered,
        fontCheck,
        bundle: { path: bundlePath, bytes: fs.statSync(bundlePath).size },
        env: os.release(),
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
  const failed = summary.filter((s) => !s.ok).length
  console.log(`[gate-c] done: ${summary.length - failed}/${summary.length} ok -> ${outDir}`)
  if (failed > 0) process.exitCode = 1
} finally {
  globalThis.Promise = nativePromise
}
