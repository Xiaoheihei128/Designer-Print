/**
 * 字体注册与族名解析 —— 冻结契约见 docs/native-renderer-spec.md §3.2。
 *
 * - 测量与绘制必须共用 resolveFontFamily()，其他模块禁止自行拼 `ctx.font`。
 * - 仓库自带的 WOFF2 / OTTO 字体在 node-canvas 下不可用（规格 §3.2），
 *   原生端只使用系统字体：默认 C:/Windows/Fonts，可用 OPENPRINT_FONT_DIR 覆盖。
 * - 模板声明的族名原样排在栈首（浏览器里同样按此顺序解析），本文件的映射表
 *   只决定**兜底尾栈**和发布期 FONT_FALLBACK 告警，不改变已安装字体的优先级。
 */
import { registerFont } from 'canvas'
import { DEFAULT_FONT_FAMILY } from '@op/core/layout-engine/measure'

export const FONT_DIR = process.env.OPENPRINT_FONT_DIR ?? 'C:/Windows/Fonts'

export interface FontRegistration {
  path: string
  family: string
  weight?: string
  ok: boolean
  error?: string
}

const registrations: FontRegistration[] = []

function reg(path: string, family: string, weight?: string): void {
  try {
    registerFont(path, { family, weight })
    registrations.push({ path, family, weight, ok: true })
  } catch (e) {
    registrations.push({
      path,
      family,
      weight,
      ok: false,
      error: String((e as Error)?.message ?? e),
    })
  }
}

reg(`${FONT_DIR}/msyh.ttc`, 'Microsoft YaHei')
reg(`${FONT_DIR}/msyhbd.ttc`, 'Microsoft YaHei', 'bold')
reg(`${FONT_DIR}/msyhl.ttc`, 'Microsoft YaHei', '300')
reg(`${FONT_DIR}/simsun.ttc`, 'SimSun')
reg(`${FONT_DIR}/simhei.ttf`, 'SimHei')

export function fontRegistrations(): readonly FontRegistration[] {
  return registrations
}

export type NativeFontFamily = 'Microsoft YaHei' | 'SimSun' | 'SimHei'

/**
 * §3.2 左列：模板声明 → 原生字体。
 * 键是 CSS family list 里单个 token（小写、去引号、去首尾空白）。
 */
const FAMILY_MAP: ReadonlyMap<string, NativeFontFamily> = new Map<string, NativeFontFamily>([
  ['microsoft yahei', 'Microsoft YaHei'],
  ['微软雅黑', 'Microsoft YaHei'],
  ['source han sans cn', 'Microsoft YaHei'],
  ['source han sans sc', 'Microsoft YaHei'],
  ['source han sans', 'Microsoft YaHei'],
  ['思源黑体', 'Microsoft YaHei'],
  ['pingfang sc', 'Microsoft YaHei'],
  ['苹方', 'Microsoft YaHei'],
  ['source han serif cn', 'SimSun'],
  ['source han serif', 'SimSun'],
  ['思源宋体', 'SimSun'],
  ['simsun', 'SimSun'],
  ['宋体', 'SimSun'],
  ['simhei', 'SimHei'],
  ['黑体', 'SimHei'],
])

const GENERIC_MAP: ReadonlyMap<string, NativeFontFamily> = new Map<string, NativeFontFamily>([
  ['serif', 'SimSun'],
  ['sans-serif', 'Microsoft YaHei'],
  ['system-ui', 'Microsoft YaHei'],
])

/** 拆 CSS family list：去引号、小写，保留顺序 */
export function parseCssFamilyList(value: string): string[] {
  return value
    .split(',')
    .map((t) => t.trim().replace(/^["']|["']$/g, '').trim().toLowerCase())
    .filter(Boolean)
}

export interface FontClass {
  /** 实际绘制的原生字体族 */
  native: NativeFontFamily
  /** 命中的声明 token（generic 也算命中）；null = 整条栈都不在映射表里 */
  matched: string | null
  /** 模板声明的字体不在 §3.2 映射表内 —— 发布期记 FONT_FALLBACK 告警，不拒绝 */
  fallback: boolean
}

/**
 * 按 §3.2 判定一条 CSS family list 落到哪个原生字体。
 * 只看声明的族名，不看文件是否安装（安装情况由 fontRegistrations() 反映）。
 */
export function classifyFontFamily(requested?: string): FontClass {
  const declared = (requested ?? DEFAULT_FONT_FAMILY).trim()
  for (const token of parseCssFamilyList(declared)) {
    const mapped = FAMILY_MAP.get(token) ?? GENERIC_MAP.get(token)
    if (mapped) return { native: mapped, matched: token, fallback: false }
  }
  return {
    native: /serif|宋|song|simsun/i.test(declared) ? 'SimSun' : 'Microsoft YaHei',
    matched: null,
    fallback: declared !== '',
  }
}

/**
 * 模板声明的族名 + 原生兜底尾栈。
 *
 * 声明栈原样保留在最前：已安装的族（Microsoft YaHei / SimSun / SimHei）优先命中；
 * 未安装的族按 CSS 语义向后找兜底。这与浏览器预览的解析顺序一致，
 * 也是 1191 例测量基线所验证的行为（见规格 §3.3）。
 */
export function resolveFontFamily(requested?: string): string {
  const req = (requested ?? DEFAULT_FONT_FAMILY).trim() || DEFAULT_FONT_FAMILY
  const { native } = classifyFontFamily(req)
  const tail =
    native === 'SimSun'
      ? '"SimSun", "Microsoft YaHei", serif'
      : native === 'SimHei'
        ? '"SimHei", "Microsoft YaHei", "SimSun", sans-serif'
        : '"Microsoft YaHei", "SimSun", sans-serif'
  if (req === tail) return tail
  return `${req}, ${tail}`
}

/** 缺了它就无法输出 CJK 的字体 */
const REQUIRED_FAMILIES: readonly string[] = ['Microsoft YaHei']

export function missingRequiredFonts(): string[] {
  return REQUIRED_FAMILIES.filter(
    (family) => !registrations.some((r) => r.ok && r.family === family),
  )
}

/**
 * 渲染前自检：缺 YaHei 时直接失败（RENDER_FAILED），
 * 不允许在"无可用 CJK 字体"的状态下静默出图。
 */
export function assertFontsAvailable(): void {
  const missing = missingRequiredFonts()
  if (missing.length > 0) {
    const detail = registrations
      .filter((r) => !r.ok)
      .map((r) => `${r.path}: ${r.error ?? 'unknown'}`)
      .join('; ')
    throw new Error(
      `必需字体缺失: ${missing.join(', ')}（OPENPRINT_FONT_DIR=${FONT_DIR}）${detail ? ` —— ${detail}` : ''}`,
    )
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
