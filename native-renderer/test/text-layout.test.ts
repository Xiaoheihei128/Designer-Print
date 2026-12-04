/**
 * 断行模型单测 —— 规格 §3.1：断点只有 \n、空格、CJK 字素边界、`-` 之后；
 * overflow-wrap 先把整个 word 移行，单独超宽才逐字素切分。
 */
import { describe, expect, it } from 'vitest'
import { layoutText, type TextLayoutOptions } from '../src/text-layout'
import { monoMeasure } from './fixtures/minimal'

function run(text: string, widthChars: number, patch: Partial<TextLayoutOptions> = {}) {
  const options: TextLayoutOptions = {
    fontPx: 10,
    fontFamily: 'test',
    fontWeight: 'normal',
    lineHeight: 1.35,
    widthPx: widthChars * 10,
    wrap: true,
    ...patch,
  }
  return layoutText(text, options, (s) => monoMeasure(s))
}

const lines = (text: string, widthChars: number, patch?: Partial<TextLayoutOptions>) =>
  run(text, widthChars, patch).lines.map((l) => l.text)

describe('layoutText 断行模型', () => {
  it('超长拉丁 word 按字素切分填满每行', () => {
    expect(lines('abcdefghijkl', 5)).toEqual(['abcde', 'fghij', 'kl'])
  })

  it('放不下当前行的 word 整体移到下一行，不切开填缝', () => {
    // pre-wrap 行尾空格悬挂：第一行保留 "abcd "（绘制时不可见）
    expect(lines('abcd efgh', 6)).toEqual(['abcd ', 'efgh'])
  })

  it('连字符之后是断点', () => {
    expect(lines('ab-cd', 4)).toEqual(['ab-', 'cd'])
  })

  it('点号/斜杠不产生断点（整串是一个 word）', () => {
    const out = lines('a.b/c-d', 4)
    expect(out).toEqual(['a.b/', 'c-d'])
  })

  it('CJK 字素边界可断行', () => {
    expect(lines('中文测试', 2)).toEqual(['中文', '测试'])
  })

  it('闭标点粘前一字，不单独成行首', () => {
    expect(lines('中文。测', 2)).toEqual(['中', '文。', '测'])
  })

  it('开标点粘后一字，不单独留行尾', () => {
    // '（试）' 是一个整体：开括号粘后字，闭括号粘前字
    expect(lines('测（试）', 3)).toEqual(['测', '（试）'])
  })

  it('显式换行保留空行', () => {
    expect(lines('a\n\nb', 10)).toEqual(['a', '', 'b'])
  })

  it('pre-wrap 保留行内空格', () => {
    expect(lines('a  b', 10)).toEqual(['a  b'])
  })

  it('wrap=false 时只按显式换行', () => {
    expect(lines('abcdefghij\nk', 3, { wrap: false })).toEqual(['abcdefghij', 'k'])
  })

  it('行高 = 行数 × fontPx × lineHeight', () => {
    const res = run('中文测试', 2)
    expect(res.lines).toHaveLength(2)
    expect(res.heightPx).toBeCloseTo(2 * 10 * 1.35, 6)
  })

  it('超长 word 标记 brokeWord', () => {
    expect(run('abcdefghijkl', 5).brokeWord).toBe(true)
    expect(run('abcd efgh', 6).brokeWord).toBe(false)
  })
})
