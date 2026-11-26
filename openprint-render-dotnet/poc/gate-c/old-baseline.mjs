/**
 * 旧基线（信息性，不参与 Gate C 判定）：Node + 系统 Microsoft 字体。
 *
 * 同一个 Gate C bundle、同一批用例，只把度量换成旧生产链路
 * （native-renderer/CanvasMeasurer + resolveFontFamily → Microsoft YaHei/SimSun）。
 * 输出用于回答“换开源字体后页数/行高会变多少”，供用户确认。
 *
 * 必须在 **Windows** Node 下运行（PangoWin32 只能读系统字体，无法注册自定义 OTF）。
 */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../../..')

function argValue(flag, fallback) {
  const i = process.argv.indexOf(flag)
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback
}

const casesDir = path.resolve(argValue('--cases', path.join(here, '../gate-a/out/cases')))
const outDir = path.resolve(argValue('--out', path.join(here, 'out/old-cases')))
const bundlePath = path.resolve(argValue('--bundle', path.join(here, 'dist/layout.bundle.js')))
const textLayoutPath = path.resolve(argValue('--text-layout', path.join(here, '../gate-b/dist/text-layout.mjs')))
const canvasRoot = path.resolve(argValue('--canvas-root', path.join(repoRoot, 'native-renderer')))

const requireFromCanvasRoot = createRequire(path.join(canvasRoot, 'package.json'))
const { createCanvas } = requireFromCanvasRoot('canvas')
const { layoutText } = await import(pathToFileURL(textLayoutPath).href)

const MM_PER_PX = 25.4 / 96
const DEFAULT_LINE_HEIGHT = 1.35
const DEFAULT_FONT_FAMILY =
  '"Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", "Source Han Sans SC", sans-serif'
const OLD_TAIL = '"Microsoft YaHei", "SimSun", sans-serif'

/** 与 native-renderer/src/fonts.ts resolveFontFamily 一致（默认族 → YaHei）。 */
function resolveFontFamily(requested) {
  const req = String(requested ?? DEFAULT_FONT_FAMILY).trim() || DEFAULT_FONT_FAMILY
  return `${req}, ${OLD_TAIL}`
}

const canvas = createCanvas(1, 1)
const ctx = canvas.getContext('2d')
let lastFont = ''
const widthCache = new Map()

/** 与 native-renderer/src/measurer.ts rawMeasure 一致（旧链路不做 tab 归一化）。 */
function rawMeasure(text, fontPx, weight, family) {
  if (!text) return 0
  const font = `${weight === 'bold' ? 'bold ' : ''}${fontPx}px ${family}`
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
  const a = raster('Microsoft YaHei')
  const b = raster('SimSun')
  let diff = 0
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++
  if (diff === 0) throw new Error('FONT_SETUP_FAILED: Microsoft YaHei / SimSun raster identical')
  return { checked: true, sansSerifPixelDiffBytes: diff }
}

const fontCheck = assertFontsEffective()

function measure(text, fontSize, fontWeight, widthMm, wrap) {
  const fontPx = (Number(fontSize) * 96) / 72
  const widthPx = wrap === false || !(Number(widthMm) > 0) ? Infinity : Number(widthMm) / MM_PER_PX
  const family = resolveFontFamily(undefined)
  const layout = layoutText(
    text === '' ? ' ' : String(text),
    {
      fontPx,
      fontFamily: family,
      fontWeight: fontWeight === 'bold' ? 'bold' : 'normal',
      lineHeight: DEFAULT_LINE_HEIGHT,
      letterSpacingPx: 0,
      widthPx,
      wrap: wrap !== false,
    },
    rawMeasure,
  )
  return `${layout.heightPx * MM_PER_PX}|${Math.max(1, layout.lines.length)}`
}

globalThis.__op_measure = measure

const nativePromise = globalThis.Promise
try {
  const code = fs.readFileSync(bundlePath, 'utf8')
  vm.runInThisContext(code, { filename: 'layout.bundle.js' })
  const layoutFn = globalThis.__op_layout
  if (typeof layoutFn !== 'function') throw new Error('bundle did not expose __op_layout')

  const files = fs.readdirSync(casesDir).filter((f) => f.endsWith('.json')).sort()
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
      console.log(`[old] ${i + 1}/${jobs.length} ${job.name}: ${ms}ms, ${layoutJson.length} bytes`)
    } catch (err) {
      const message = String(err && err.stack ? err.stack : err)
      fs.writeFileSync(
        path.join(outDir, `${String(i + 1).padStart(2, '0')}.json`),
        `{"name":${JSON.stringify(job.name)},"error":${JSON.stringify(message)}}\n`,
        'utf8',
      )
      summary.push({ index: i + 1, name: job.name, ok: false, error: message })
      console.error(`[old] ${i + 1}/${jobs.length} ${job.name}: ERROR ${message}`)
    }
  }
  fs.writeFileSync(path.join(outDir, '_summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
  fs.writeFileSync(
    path.join(outDir, '_meta.json'),
    `${JSON.stringify(
      {
        label: 'node-microsoft-windows',
        platform: process.platform,
        node: process.version,
        canvasVersion: requireFromCanvasRoot('canvas/package.json').version,
        fonts: [
          { file: 'C:/Windows/Fonts/msyh.ttc', family: 'Microsoft YaHei', weight: 'normal' },
          { file: 'C:/Windows/Fonts/msyhbd.ttc', family: 'Microsoft YaHei', weight: 'bold' },
          { file: 'C:/Windows/Fonts/simsun.ttc', family: 'SimSun', weight: 'normal' },
        ],
        fontCheck,
        bundle: { path: bundlePath, bytes: fs.statSync(bundlePath).size },
        note: '旧基线：系统 Microsoft 字体；仅信息性对比，不参与 Gate C 判定。',
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
  const failed = summary.filter((s) => !s.ok).length
  console.log(`[old] done: ${summary.length - failed}/${summary.length} ok -> ${outDir}`)
  if (failed > 0) process.exitCode = 1
} finally {
  globalThis.Promise = nativePromise
}
