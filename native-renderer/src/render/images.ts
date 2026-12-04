/**
 * 图片 / 内联 SVG（条码、二维码）绘制。
 * 规格：docs/native-renderer-spec.md §3.4。
 */
import { loadImage, type CanvasRenderingContext2D } from 'canvas'

const imageCache = new Map<string, Awaited<ReturnType<typeof loadImage>>>()

/** FNV-1a：SVG 字符串可能很长，用内容 hash 做缓存键，避免前缀相同互相覆盖 */
function hashKey(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return `${s.length}:${(h >>> 0).toString(16)}`
}

/** 超采样密度：2× 288dpi，足以覆盖打印档位又不至于吃掉太多内存 */
const SVG_HINT_PX_PER_MM = (288 / 25.4) * 2
const SVG_MAX_SIDE = 4096

/**
 * 图片来源白名单（生产安全）：
 * - 只允许内联 SVG、`data:image/*`、`http(s)`；
 * - 拒绝 `file:`、裸路径、blob: 等 —— 否则 APP 数据里的图片字段可被用来读服务器本地文件；
 * - `IMAGE_ALLOWED_HOSTS=cdn.a.com,10.0.0.5:8080` 可进一步限定 http(s) 主机
 *   （留空 = 允许任意 http(s)，SSRF 风险由部署方用网络策略兜底）。
 * 被拒绝的源走原有「加载失败画占位符」路径，不抛错。
 */
export function isAllowedImageSource(src: string): boolean {
  const trimmed = src.trim()
  if (trimmed.startsWith('<')) return true // 内联 SVG（条码/二维码）
  if (/^data:image\//i.test(trimmed)) return true
  if (!/^https?:\/\//i.test(trimmed)) return false

  const allow = (process.env.IMAGE_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  if (allow.length === 0) return true

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return false
  }
  const host = url.host.toLowerCase()
  const hostname = url.hostname.toLowerCase()
  return allow.some((entry) => entry === host || entry === hostname)
}

/**
 * node-canvas(librsvg) 不接受 `width="100%"`，会抛
 * "Width and height must be set on the svg element"。bwip-js / qrcode 的输出
 * 全是百分比尺寸，所以加载前必须按 viewBox 纵横比换算成绝对像素。
 * 同时按目标 mm 尺寸超采样，避免 288dpi 下把 344px 的小图放大糊掉。
 */
function withSvgSize(svg: string, boxMmW: number): string {
  const open = svg.match(/<svg\b[^>]*>/i)
  if (!open) return svg
  const tag = open[0]
  const vb = tag.match(/\bviewBox\s*=\s*["']([^"']*)["']/i)?.[1]
  if (!vb) return svg
  const nums = vb.trim().split(/[\s,]+/).map(Number)
  if (nums.length !== 4 || !nums.every((n) => Number.isFinite(n))) return svg
  const vbW = nums[2]!
  const vbH = nums[3]!
  if (!(vbW > 0) || !(vbH > 0)) return svg
  const wAttr = tag.match(/\bwidth\s*=\s*["']([^"']*)["']/i)?.[1]?.trim()
  const hAttr = tag.match(/\bheight\s*=\s*["']([^"']*)["']/i)?.[1]?.trim()
  const isAbs = (v?: string) => v != null && /^\d+(\.\d+)?(px)?$/.test(v)
  if (isAbs(wAttr) && isAbs(hAttr)) return svg

  const targetMax = Math.max(boxMmW, 1) * SVG_HINT_PX_PER_MM
  const scale = Math.max(
    1,
    Math.min(SVG_MAX_SIDE / Math.max(vbW, vbH), targetMax / Math.max(vbW, vbH)),
  )
  const w = Math.max(1, Math.round(vbW * scale))
  const h = Math.max(1, Math.round(vbH * scale))
  let sized = tag
  sized =
    wAttr != null
      ? sized.replace(/\bwidth\s*=\s*["'][^"']*["']/i, `width="${w}"`)
      : sized.replace(/^<svg\b/i, `<svg width="${w}"`)
  sized =
    hAttr != null
      ? sized.replace(/\bheight\s*=\s*["'][^"']*["']/i, `height="${h}"`)
      : sized.replace(/^<svg\b/i, `<svg height="${h}"`)
  return svg.replace(tag, sized)
}

/** 浏览器里 preserveAspectRatio="none" + 100%×100% 就是拉伸铺满；其余按 contain */
function svgFit(svg: string): 'fill' | 'contain' {
  return /preserveAspectRatio\s*=\s*["']\s*none\s*["']/i.test(svg) ? 'fill' : 'contain'
}

async function loadImageCached(
  src: string,
  boxMmW = 20,
  boxMmH = 20,
): Promise<Awaited<ReturnType<typeof loadImage>> | null> {
  const trimmed = src.trim()
  const isMarkup = trimmed.startsWith('<')
  if (!isAllowedImageSource(trimmed)) return null
  const prepared = isMarkup ? withSvgSize(trimmed, boxMmW) : trimmed
  const key = isMarkup
    ? `${hashKey(trimmed)}@${prepared.match(/\bwidth="(\d+)"[^>]*\bheight="(\d+)"/)?.[0] ?? ''}`
    : trimmed
  const hit = imageCache.get(key)
  if (hit) return hit
  try {
    const img = isMarkup
      ? await loadImage(Buffer.from(prepared, 'utf8'))
      : await loadImage(trimmed)
    if (imageCache.size > 200) imageCache.clear()
    imageCache.set(key, img)
    return img
  } catch {
    return null
  }
}

function fitRect(
  iw: number,
  ih: number,
  boxW: number,
  boxH: number,
  fit: 'contain' | 'cover' | 'fill' | 'none',
): { x: number; y: number; w: number; h: number } {
  if (fit === 'fill') return { x: 0, y: 0, w: boxW, h: boxH }
  if (fit === 'none') return { x: 0, y: 0, w: iw, h: ih }
  const scale = fit === 'cover' ? Math.max(boxW / iw, boxH / ih) : Math.min(boxW / iw, boxH / ih)
  const w = iw * scale
  const h = ih * scale
  return { x: (boxW - w) / 2, y: (boxH - h) / 2, w, h }
}

/** 在 (x,y,w,h) mm 盒子里画图片/内联 SVG；失败返回 false（调用方画占位符） */
export async function drawImageInBox(
  ctx: CanvasRenderingContext2D,
  src: string,
  x: number,
  y: number,
  w: number,
  h: number,
  fit: 'contain' | 'cover' | 'fill' | 'none' = 'contain',
): Promise<boolean> {
  // 条码/二维码是内联 svg：按它自己声明的 preserveAspectRatio 决定铺满还是等比
  const effective = src.trim().startsWith('<') ? svgFit(src) : fit
  const img = await loadImageCached(src, w, h)
  if (!img) return false
  const r = fitRect(img.width, img.height, w, h, effective)
  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y, w, h)
  ctx.clip()
  ctx.drawImage(img, x + r.x, y + r.y, r.w, r.h)
  ctx.restore()
  return true
}

export function svgAspect(svg: string): number | null {
  const vb = svg
    .match(/viewBox\s*=\s*["']([^"']*)["']/i)?.[1]
    ?.trim()
    .split(/[\s,]+/)
    .map(Number)
  if (!vb || vb.length !== 4 || !(vb[2]! > 0) || !(vb[3]! > 0)) return null
  return vb[2]! / vb[3]!
}

/**
 * 段级 svg 的渲染尺寸：与 html-renderer `renderCellInner` 同一套优先级
 * （clampedW/H → userW+userH → computedW+computedH → 单维兜底 → intrinsic），
 * 再套用 CSS `.op-code-seg { max-width:100% }` 的横向 clamp。
 * clampedW/H 由引擎在固定行高 + rowSpan 合并组场景写入，必须最优先，
 * 保证合并单元格里的二维码/条码不撑高行。
 */
export function svgPartBox(
  p: {
    meta?: {
      display?: { widthMm?: number; heightMm?: number }
      computedW?: number
      computedH?: number
      clampedW?: number
      clampedH?: number
    }
    svg: string
  },
  innerW: number,
  maxH: number,
): { w: number; h: number } {
  const d = p.meta?.display
  const cw = p.meta?.computedW
  const ch = p.meta?.computedH
  const clampW = p.meta?.clampedW
  const clampH = p.meta?.clampedH
  let w: number | undefined
  let h: number | undefined
  if (clampW !== undefined || clampH !== undefined) {
    w = clampW
    h = clampH
  } else if (d?.widthMm !== undefined && d?.heightMm !== undefined) {
    w = d.widthMm
    h = d.heightMm
  } else if (cw !== undefined && ch !== undefined) {
    w = cw
    h = ch
  } else if (d?.widthMm !== undefined) w = d.widthMm
  else if (d?.heightMm !== undefined) h = d.heightMm

  if (w === undefined && h === undefined) {
    const aspectBox = intrinsicBox(p.svg)
    if (aspectBox) {
      w = aspectBox.w
      h = aspectBox.h
    }
  }
  if (w === undefined && h !== undefined) {
    const aspect = svgAspect(p.svg) ?? 1
    w = h * aspect
  }
  if (h === undefined && w !== undefined) {
    const aspect = svgAspect(p.svg) ?? 1
    h = w / aspect
  }
  if (w !== undefined) w = Math.min(w, innerW)
  if (h !== undefined && !(h > 0)) h = maxH
  return { w: w ?? innerW, h: h ?? maxH }
}

function intrinsicBox(svg: string): { w: number; h: number } | null {
  const vb = svg
    .match(/viewBox\s*=\s*["']([^"']*)["']/i)?.[1]
    ?.trim()
    .split(/[\s,]+/)
    .map(Number)
  if (!vb || vb.length !== 4 || !(vb[2]! > 0) || !(vb[3]! > 0)) return null
  return { w: vb[2]!, h: vb[3]! }
}

/** 测试/长驻进程可主动释放图片缓存 */
export function clearImageCache(): void {
  imageCache.clear()
}
