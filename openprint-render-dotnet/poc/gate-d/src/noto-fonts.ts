/**
 * Gate D Node 基线的字体层：用冻结的 Noto CJK SC 替换 native-renderer/src/fonts.ts。
 *
 * esbuild 插件把 native-renderer/src 下所有 `./fonts` / `../fonts` 解析到本文件；
 * 其余绘制代码（page/controls/table/text-draw/images）保持生产同一份。
 *
 * 映射表在 ../../font-map.json，C# GateD 读取同一文件，防止族名判定漂移。
 */
import { registerFont } from 'canvas'
import path from 'node:path'
import fontMap from '../font-map.json'

export const FONT_DIR = process.env.GATE_D_FONTS ?? process.env.OPENPRINT_FONT_DIR ?? ''

export interface FontRegistration {
  path: string
  family: string
  weight?: string
  ok: boolean
  error?: string
}

const registrations: FontRegistration[] = []

function reg(file: string | undefined, family: string, weight: string): void {
  if (!file) return
  const full = path.join(FONT_DIR, file)
  try {
    registerFont(full, { family, weight })
    registrations.push({ path: full, family, weight, ok: true })
  } catch (e) {
    registrations.push({ path: full, family, weight, ok: false, error: String((e as Error)?.message ?? e) })
  }
}

reg(fontMap.sans.regular, fontMap.sans.family, 'normal')
reg(fontMap.sans.bold, fontMap.sans.family, 'bold')
reg(fontMap.serif.regular, fontMap.serif.family, 'normal')
reg(fontMap.serif.bold, fontMap.serif.family, 'bold')

export type NativeFontFamily = 'sans' | 'serif'

const TOKENS = new Map<string, NativeFontFamily>(
  Object.entries(fontMap.tokens as Record<string, string>).map(([k, v]) => [k, v as NativeFontFamily]),
)

function nativeFamily(kind: NativeFontFamily): string {
  return kind === 'serif' ? fontMap.serif.family : fontMap.sans.family
}

/** 拆 CSS family list：去引号、小写，保留顺序 */
export function parseCssFamilyList(value: string): string[] {
  return value
    .split(',')
    .map((t) => t.trim().replace(/^["']|["']$/g, '').trim().toLowerCase())
    .filter(Boolean)
}

export interface FontClass {
  native: string
  kind: NativeFontFamily
  matched: string | null
  fallback: boolean
}

/** 与 GateD/FontRegistry.cs ClassifyFamily 同一规则。 */
export function classifyFontFamily(requested?: string): FontClass {
  const declared = (requested ?? '').trim()
  if (!declared) return { native: nativeFamily('sans'), kind: 'sans', matched: null, fallback: false }
  for (const token of parseCssFamilyList(declared)) {
    const kind = TOKENS.get(token)
    if (kind) return { native: nativeFamily(kind), kind, matched: token, fallback: false }
  }
  const kind: NativeFontFamily = new RegExp(fontMap.fallbackSerifRegex, 'i').test(declared) ? 'serif' : 'sans'
  return { native: nativeFamily(kind), kind, matched: null, fallback: true }
}

/** 绘制与测量共用的唯一族名入口。只返回已注册的冻结族名，不保留未知 CSS 族。 */
export function resolveFontFamily(requested?: string): string {
  return `"${classifyFontFamily(requested).native}"`
}

export function fontRegistrations(): readonly FontRegistration[] {
  return registrations
}

export function missingRequiredFonts(): string[] {
  const missing: string[] = []
  for (const [family, weight] of [
    [fontMap.sans.family, 'normal'],
    [fontMap.sans.family, 'bold'],
    [fontMap.serif.family, 'normal'],
    [fontMap.serif.family, 'bold'],
  ] as const) {
    if (!registrations.some((r) => r.ok && r.family === family && r.weight === weight)) missing.push(`${family}/${weight}`)
  }
  return missing
}

export function assertFontsAvailable(): void {
  const missing = missingRequiredFonts()
  if (missing.length > 0) {
    const detail = registrations
      .filter((r) => !r.ok)
      .map((r) => `${r.path}: ${r.error ?? 'unknown'}`)
      .join('; ')
    throw new Error(`必需字体缺失: ${missing.join(', ')}（GATE_D_FONTS=${FONT_DIR}）${detail ? ` —— ${detail}` : ''}`)
  }
}

export interface FontCapabilities {
  fontDir: string
  registrations: readonly FontRegistration[]
  missingRequired: string[]
  availableFamilies: string[]
}

export function fontCapabilities(): FontCapabilities {
  return {
    fontDir: FONT_DIR,
    registrations,
    missingRequired: missingRequiredFonts(),
    availableFamilies: [...new Set(registrations.filter((r) => r.ok).map((r) => r.family))],
  }
}

/** 字体是否真的生效：同一字符串 sans/serif 栅格必须不同，regular/bold 栅格必须不同。 */
export async function fontCheck(createCanvas: (w: number, h: number) => any): Promise<Record<string, unknown>> {
  const raster = (family: string, weight: string) => {
    const c = createCanvas(96, 96)
    const g = c.getContext('2d')
    g.fillStyle = '#fff'
    g.fillRect(0, 0, 96, 96)
    g.fillStyle = '#000'
    g.font = `${weight === 'bold' ? 'bold ' : ''}48px "${family}"`
    g.fillText('中Ag', 4, 70)
    return c.toBuffer('raw') as Buffer
  }
  const diff = (a: Buffer, b: Buffer) => {
    let d = 0
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++
    return d
  }
  const sans = raster(fontMap.sans.family, 'normal')
  const serif = raster(fontMap.serif.family, 'normal')
  const sansBold = raster(fontMap.sans.family, 'bold')
  const serifBold = raster(fontMap.serif.family, 'bold')
  const result = {
    checked: true,
    sansSerifPixelDiffBytes: diff(sans, serif),
    sansBoldPixelDiffBytes: diff(sans, sansBold),
    serifBoldPixelDiffBytes: diff(serif, serifBold),
    files: fontMap,
    fontDir: FONT_DIR,
    registrations,
  }
  if (!(result.sansSerifPixelDiffBytes > 0)) throw new Error('FONT_SETUP_FAILED: sans/serif raster identical')
  if (!(result.sansBoldPixelDiffBytes > 0)) throw new Error('FONT_SETUP_FAILED: sans bold did not apply')
  if (!(result.serifBoldPixelDiffBytes > 0)) throw new Error('FONT_SETUP_FAILED: serif bold did not apply')
  return result
}
