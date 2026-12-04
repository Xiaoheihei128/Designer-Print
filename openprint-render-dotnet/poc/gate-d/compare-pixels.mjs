/**
 * Gate D 像素对照：Node 基线（WSL + Noto + node-canvas/Pango） vs C#（SkiaSharp）。
 *
 * 判定（计划 §2.5）：
 * - 页面尺寸精确相等；
 * - 像素差：任一通道 |Δ| > 32 的像素占比 ≤ 5%；
 * - SSIM（灰度，8×8 窗口，步长 4）≥ 0.97；
 * - 内容位置：墨迹外接框四边偏差 ≤ 1px（即“内容位置 1px 容差”）。
 *
 * 质心偏差（centroidDiffPx）只记录、不判定：灰度 <240 的判定阈值会让同一批
 * 抗锯齿边缘像素在 Node/Skia 之间来回跨线，质心随之漂移数 px（bbox 仍为 0px），
 * 它是阈值噪声而不是位置误差；位置以墨迹外接框为准。
 *
 * 运行（WSL）：
 *   NODE_PATH=/home/lenovo/gate-b/node_modules node compare-pixels.mjs \
 *     --node out/node-png --csharp out/csharp-png --out out/gate-d-report.json
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const { createCanvas, loadImage } = require('canvas')

function argValue(flag, fallback) {
  const i = process.argv.indexOf(flag)
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback
}

const nodeDir = path.resolve(argValue('--node', path.join(here, 'out/node-png')))
const csharpDir = path.resolve(argValue('--csharp', path.join(here, 'out/csharp-png')))
const outFile = path.resolve(argValue('--out', path.join(here, 'out/gate-d-report.json')))
const DELTA = Number(argValue('--delta', '32'))
const MAX_RATIO = Number(argValue('--max-ratio', '0.05'))
const MIN_SSIM = Number(argValue('--min-ssim', '0.97'))
const POS_PX = Number(argValue('--pos-px', '1'))

const thresholds = { delta: DELTA, maxDeltaRatio: MAX_RATIO, minSsim: MIN_SSIM, maxPositionPx: POS_PX, centroid: 'informational' }

function listPages(root) {
  const out = []
  if (!fs.existsSync(root)) return out
  for (const caseName of fs.readdirSync(root).sort()) {
    if (!caseName.startsWith('case-')) continue
    const caseDir = path.join(root, caseName)
    if (!fs.statSync(caseDir).isDirectory()) continue
    const seq = caseName.slice('case-'.length)
    for (const dpiName of fs.readdirSync(caseDir).sort()) {
      if (!dpiName.startsWith('dpi-')) continue
      const dpi = Number(dpiName.slice('dpi-'.length))
      const dpiDir = path.join(caseDir, dpiName)
      if (!fs.statSync(dpiDir).isDirectory()) continue
      for (const file of fs.readdirSync(dpiDir).sort()) {
        if (!/\.(png|jpe?g)$/i.test(file)) continue
        out.push({
          case: seq,
          dpi,
          index: Number(file.match(/^page-(\d+)/)?.[1] ?? 0),
          file: path.join(dpiDir, file),
          rel: path.relative(root, path.join(dpiDir, file)).split(path.sep).join('/'),
        })
      }
    }
  }
  return out
}

async function pixels(file) {
  // 读成 buffer 再解码：node-canvas 的 loadImage(path) 在中文路径下会误报 ENOENT。
  const img = await loadImage(await fs.promises.readFile(file))
  const canvas = createCanvas(img.width, img.height)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(img, 0, 0)
  return {
    width: img.width,
    height: img.height,
    data: ctx.getImageData(0, 0, img.width, img.height).data,
  }
}

function gray(data, n) {
  const g = new Float32Array(n)
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    g[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2]
  }
  return g
}

function diffStats(a, b, width, height) {
  const n = width * height
  let deltaPixels = 0
  let absSum = 0
  for (let i = 0; i < n; i++) {
    const j = i * 4
    const dr = Math.abs(a[j] - b[j])
    const dg = Math.abs(a[j + 1] - b[j + 1])
    const db = Math.abs(a[j + 2] - b[j + 2])
    const da = Math.abs(a[j + 3] - b[j + 3])
    const d = Math.max(dr, dg, db, da)
    if (d > DELTA) deltaPixels++
    absSum += dr + dg + db
  }
  return { deltaPixels, deltaRatio: deltaPixels / n, meanAbsDiff: absSum / (n * 3) }
}

/**
 * 诊断（不参与判定）：1px 容差下的结构差异占比。
 * 对每个 |Δ|>阈值 的像素，在另一张图 3×3 邻域内找是否有 |Δ|≤阈值的对应像素；
 * 找到视为“边缘抗锯齿相位差”，否则视为真正的结构差异。
 */
function deltaTolerant(g1, g2, width, height) {
  const n = width * height
  let tolerated = 0
  let structural = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      if (Math.abs(g1[i] - g2[i]) <= DELTA) continue
      let ok = false
      for (let dy = -1; dy <= 1 && !ok; dy++) {
        const yy = y + dy
        if (yy < 0 || yy >= height) continue
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx
          if (xx < 0 || xx >= width) continue
          if (Math.abs(g1[i] - g2[yy * width + xx]) <= DELTA) {
            ok = true
            break
          }
        }
      }
      if (ok) tolerated++
      else structural++
    }
  }
  return { toleratedPixels: tolerated, structuralPixels: structural, structuralRatio: structural / n, toleratedRatio: tolerated / n }
}

/** 墨量：Σ(255−灰度)，用于解释覆盖率差异（不是判定项）。 */
function inkMass(g) {
  let s = 0
  for (let i = 0; i < g.length; i++) s += 255 - g[i]
  return s
}

/** 灰度 SSIM：8×8 窗口，步长 4（步长记录在报告中，阈值按计划冻结）。 */
function ssim(g1, g2, width, height) {
  const win = 8
  const step = 4
  const C1 = (0.01 * 255) ** 2
  const C2 = (0.03 * 255) ** 2
  let total = 0
  let count = 0
  for (let y = 0; y + win <= height; y += step) {
    for (let x = 0; x + win <= width; x += step) {
      let s1 = 0
      let s2 = 0
      let s11 = 0
      let s22 = 0
      let s12 = 0
      for (let wy = 0; wy < win; wy++) {
        let idx = (y + wy) * width + x
        for (let wx = 0; wx < win; wx++, idx++) {
          const v1 = g1[idx]
          const v2 = g2[idx]
          s1 += v1
          s2 += v2
          s11 += v1 * v1
          s22 += v2 * v2
          s12 += v1 * v2
        }
      }
      const m1 = s1 / (win * win)
      const m2 = s2 / (win * win)
      const v1 = s11 / (win * win) - m1 * m1
      const v2 = s22 / (win * win) - m2 * m2
      const cov = s12 / (win * win) - m1 * m2
      total += ((2 * m1 * m2 + C1) * (2 * cov + C2)) / ((m1 * m1 + m2 * m2 + C1) * (v1 + v2 + C2))
      count++
    }
  }
  return count > 0 ? total / count : 1
}

function inkBox(g, width, height) {
  const threshold = 240
  let left = width
  let top = height
  let right = -1
  let bottom = -1
  let sx = 0
  let sy = 0
  let count = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (g[y * width + x] < threshold) {
        if (x < left) left = x
        if (x > right) right = x
        if (y < top) top = y
        if (y > bottom) bottom = y
        sx += x
        sy += y
        count++
      }
    }
  }
  if (count === 0) return { left: 0, top: 0, right: -1, bottom: -1, cx: 0, cy: 0, count: 0 }
  return { left, top, right, bottom, cx: sx / count, cy: sy / count, count }
}

const nodePages = new Map(listPages(nodeDir).map((p) => [`${p.case}/${p.dpi}/${p.index}`, p]))
const csharpPages = listPages(csharpDir)
const results = []

for (const cp of csharpPages) {
  const key = `${cp.case}/${cp.dpi}/${cp.index}`
  const np = nodePages.get(key)
  if (!np) {
    results.push({ ...keyParts(key), pass: false, failures: ['missing-node-baseline'] })
    continue
  }
  const [nimg, cimg] = await Promise.all([pixels(np.file), pixels(cp.file)])
  const failures = []
  if (nimg.width !== cimg.width || nimg.height !== cimg.height) {
    failures.push(`size ${nimg.width}x${nimg.height} != ${cimg.width}x${cimg.height}`)
  }
  const width = Math.min(nimg.width, cimg.width)
  const height = Math.min(nimg.height, cimg.height)
  const ds = diffStats(nimg.data, cimg.data, width, height)
  const g1 = gray(nimg.data, width * height)
  const g2 = gray(cimg.data, width * height)
  const s = ssim(g1, g2, width, height)
  const nb = inkBox(g1, width, height)
  const cb = inkBox(g2, width, height)
  const bboxDiff = Math.max(
    Math.abs(nb.left - cb.left),
    Math.abs(nb.top - cb.top),
    Math.abs(nb.right - cb.right),
    Math.abs(nb.bottom - cb.bottom),
  )
  const centroidDiff = Math.max(Math.abs(nb.cx - cb.cx), Math.abs(nb.cy - cb.cy))
  const tol = deltaTolerant(g1, g2, width, height)
  const massNode = inkMass(g1)
  const massCsharp = inkMass(g2)
  const massRatio = massNode > 0 ? massCsharp / massNode : 1

  if (ds.deltaRatio > MAX_RATIO) failures.push(`deltaRatio ${(ds.deltaRatio * 100).toFixed(2)}% > ${(MAX_RATIO * 100).toFixed(1)}%`)
  if (s < MIN_SSIM) failures.push(`ssim ${s.toFixed(4)} < ${MIN_SSIM}`)
  if (bboxDiff > POS_PX) failures.push(`inkBBox diff ${bboxDiff}px > ${POS_PX}px`)

  results.push({
    ...keyParts(key),
    width: cimg.width,
    height: cimg.height,
    deltaPixels: ds.deltaPixels,
    totalPixels: width * height,
    deltaRatio: ds.deltaRatio,
    meanAbsDiff: ds.meanAbsDiff,
    ssim: s,
    ssimWindow: '8x8/step4',
    inkBBox: { node: nb, csharp: cb, maxDiffPx: bboxDiff },
    centroidDiffPx: centroidDiff,
    diagnostics: {
      // 诊断项，不参与判定：说明差异来自边缘抗锯齿相位，而不是结构/位置错误。
      structuralDeltaRatio1px: tol.structuralRatio,
      toleratedDeltaRatio1px: tol.toleratedRatio,
      inkMassNode: massNode,
      inkMassCsharp: massCsharp,
      inkMassRatio: massRatio,
    },
    pass: failures.length === 0,
    failures,
  })
  console.log(
    `[gate-d-pixels] ${key}: delta=${(ds.deltaRatio * 100).toFixed(2)}% ssim=${s.toFixed(4)} bbox=${bboxDiff}px struct1px=${(tol.structuralRatio * 100).toFixed(2)}% mass=${(massRatio * 100).toFixed(2)}% centroidInfo=${centroidDiff.toFixed(2)}px ${failures.length ? 'FAIL ' + failures.join('; ') : 'PASS'}`,
  )
}

for (const [key, np] of nodePages) {
  if (!csharpPages.some((p) => `${p.case}/${p.dpi}/${p.index}` === key)) {
    results.push({ ...keyParts(key), pass: false, failures: ['missing-csharp-output'], nodeFile: np.rel })
  }
}

function keyParts(key) {
  const [c, d, i] = key.split('/')
  return { case: c, dpi: Number(d), index: Number(i) }
}

const passed = results.filter((r) => r.pass).length
const failed = results.length - passed
const worstDeltaRatio = Math.max(0, ...results.map((r) => r.deltaRatio ?? 1))
const worstSsim = Math.min(1, ...results.map((r) => r.ssim ?? 0))
const worstBBox = Math.max(0, ...results.map((r) => r.inkBBox?.maxDiffPx ?? Infinity))
const compared = results.filter((r) => r.diagnostics)
const worstStructural = Math.max(0, ...compared.map((r) => r.diagnostics.structuralDeltaRatio1px ?? 1))
const massRatios = compared.map((r) => r.diagnostics.inkMassRatio)
const massMean = massRatios.length ? massRatios.reduce((a, b) => a + b, 0) / massRatios.length : 1
const report = {
  generatedAt: new Date().toISOString(),
  nodeDir,
  csharpDir,
  thresholds,
  summary: {
    pages: results.length,
    passed,
    failed,
    worstDeltaRatio,
    worstSsim,
    worstInkBBoxDiffPx: worstBBox,
    diagnostics: {
      worstStructuralDeltaRatio1px: worstStructural,
      inkMassRatioMean: massMean,
      inkMassRatioMin: Math.min(1, ...massRatios),
      inkMassRatioMax: Math.max(0, ...massRatios),
    },
    pass: failed === 0 && results.length > 0,
  },
  results,
}

fs.mkdirSync(path.dirname(outFile), { recursive: true })
fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
console.log(
  `[gate-d-pixels] ${report.summary.pass ? 'PASS' : 'FAIL'}: ${passed}/${results.length} page(s), worst delta=${(worstDeltaRatio * 100).toFixed(2)}%, worst ssim=${worstSsim.toFixed(4)}, worst bbox=${worstBBox}px, worst struct(1px)=${(worstStructural * 100).toFixed(2)}%, mass mean=${(massMean * 100).toFixed(2)}% -> ${outFile}`,
)
process.exitCode = report.summary.pass ? 0 : 1
