/**
 * 字体族解析 —— 规格 §3.2 冻结映射。
 */
import { describe, expect, it } from 'vitest'
import {
  classifyFontFamily,
  fontRegistrations,
  missingRequiredFonts,
  parseCssFamilyList,
  resolveFontFamily,
} from '../src/fonts'

describe('classifyFontFamily（§3.2）', () => {
  const cases: Array<[string | undefined, string, boolean]> = [
    [undefined, 'Microsoft YaHei', false],
    ['Microsoft YaHei', 'Microsoft YaHei', false],
    ['微软雅黑', 'Microsoft YaHei', false],
    ['Source Han Sans CN', 'Microsoft YaHei', false],
    ['思源黑体', 'Microsoft YaHei', false],
    ['PingFang SC', 'Microsoft YaHei', false],
    ['苹方', 'Microsoft YaHei', false],
    ['Source Han Sans CN, PingFang SC, sans-serif', 'Microsoft YaHei', false],
    ['Source Han Serif CN', 'SimSun', false],
    ['思源宋体', 'SimSun', false],
    ['SimSun', 'SimSun', false],
    ['宋体', 'SimSun', false],
    ['SimHei', 'SimHei', false],
    ['黑体', 'SimHei', false],
    ['serif', 'SimSun', false],
    ['Comic Sans MS', 'Microsoft YaHei', true],
    ['Arial', 'Microsoft YaHei', true],
  ]

  for (const [input, native, fallback] of cases) {
    it(`${input ?? '(未声明)'} → ${native}${fallback ? '（告警）' : ''}`, () => {
      const cls = classifyFontFamily(input)
      expect(cls.native).toBe(native)
      expect(cls.fallback).toBe(fallback)
    })
  }
})

describe('resolveFontFamily', () => {
  it('声明族名保持在栈首（未安装时向后兜底）', () => {
    const family = resolveFontFamily('Source Han Sans CN, PingFang SC, sans-serif')
    expect(family.startsWith('Source Han Sans CN, PingFang SC, sans-serif')).toBe(true)
    expect(family).toContain('"Microsoft YaHei"')
  })

  it('宋体类兜底到 SimSun', () => {
    expect(resolveFontFamily('思源宋体')).toBe('思源宋体, "SimSun", "Microsoft YaHei", serif')
  })

  it('黑体类兜底到 SimHei', () => {
    expect(resolveFontFamily('黑体')).toBe('黑体, "SimHei", "Microsoft YaHei", "SimSun", sans-serif')
  })

  it('空声明走默认栈 + 雅黑兜底', () => {
    const family = resolveFontFamily('   ')
    expect(family).toContain('"Microsoft YaHei"')
    expect(family).toContain('"PingFang SC"')
  })
})

describe('parseCssFamilyList', () => {
  it('去引号 / 小写 / 去空 token', () => {
    expect(parseCssFamilyList(' "Microsoft YaHei" , , SimSun ')).toEqual([
      'microsoft yahei',
      'simsun',
    ])
  })
})

describe('字体注册', () => {
  it('当前机器注册了必需字体', () => {
    expect(missingRequiredFonts()).toEqual([])
    const ok = fontRegistrations().filter((r) => r.ok)
    expect(ok.map((r) => r.family)).toContain('Microsoft YaHei')
  })
})
