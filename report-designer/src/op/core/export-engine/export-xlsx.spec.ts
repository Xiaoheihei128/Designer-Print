import { describe, expect, it } from 'vitest'
import { Workbook, type Cell, type Worksheet } from 'exceljs'

import { layout } from '@op/core/layout-engine/pagination-engine'
import { documentToXlsx } from '@op/core/export-engine/export-xlsx'
import { createDemoTemplate } from '@op/repository/mock/data/demo-template'
import {
  createWaterQualityDynamicTemplate,
  WATER_QUALITY_DYNAMIC_DATA,
} from '@op/repository/mock/data/water-quality-dynamic-template'
import { createWaterQualityRowBandTemplate } from '@op/repository/mock/data/water-quality-rowband-template'
import { createCjkMeasurer } from '@op/core/__tests__/cjk-measurer'

function makeData(rows: number): Record<string, unknown> {
  const items = Array.from({ length: rows }, (_, i) => {
    const qty = (i % 5) + 1
    const price = 10 + (i % 9)
    return {
      productCode: `P${String(i + 1).padStart(4, '0')}`,
      productName: `商品${i + 1}`,
      spec: '规格A',
      unit: '件',
      qty,
      price,
      amount: qty * price,
    }
  })
  return { order: { orderNo: 'SO-001' }, customer: { name: '客户' }, items }
}

async function buildWorkbook(rows: number, blankData = false): Promise<Workbook> {
  const template = createDemoTemplate()
  const result = await layout(template, makeData(rows), { measurer: createCjkMeasurer() })
  const blob = await documentToXlsx(result, { blankData })
  const buf = await blob.arrayBuffer()
  const wb = new Workbook()
  await wb.xlsx.load(buf)
  return wb
}

function cellText(cell: Cell): string {
  const v = cell.value
  if (v == null) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'number') return String(v)
  if (typeof v === 'object' && 'formula' in v) return `=${v.formula}`
  return String(v)
}

function findCell(ws: Worksheet, needle: string): { row: number; col: number } | null {
  for (let r = 1; r <= ws.rowCount; r++) {
    for (let c = 1; c <= ws.columnCount; c++) {
      if (cellText(ws.getCell(r, c)) === needle) return { row: r, col: c }
    }
  }
  return null
}

describe('documentToXlsx —— 单 Sheet 可编辑工作副本', () => {
  it('产物是合法 xlsx：单 Sheet、标题/表头/数据都在、列宽与合并生效', async () => {
    const wb = await buildWorkbook(8)
    expect(wb.worksheets.length).toBe(1)

    const ws = wb.worksheets[0]!
    expect(findCell(ws, '销售出库单')).not.toBeNull()
    const header = findCell(ws, '商品编码')
    expect(header).not.toBeNull()

    // 表头下一行就是第一条数据
    const firstCode = ws.getCell(header!.row + 1, header!.col)
    expect(String(firstCode.value)).toBe('P0001')

    // 列宽来自表格 columnWidths（26mm ≈ 12.5 字符），不是默认 8.43
    expect(ws.getColumn(header!.col).width).toBeGreaterThan(10)

    // 文本控件跨列合并
    expect(ws.model.merges?.length ?? 0).toBeGreaterThan(0)
  })

  it('合计行写成 Excel 公式（改数据可自动重算），不是死值', async () => {
    const wb = await buildWorkbook(8)
    const ws = wb.worksheets[0]!

    let formula = ''
    ws.eachRow((row) => {
      row.eachCell((cell) => {
        const v = cell.value as unknown
        if (v && typeof v === 'object' && 'formula' in v) {
          formula = String((v as { formula: string }).formula)
        }
      })
    })
    expect(formula).toMatch(/^SUM\([A-H]\d+:[A-H]\d+\)$/)
  })

  it('30 行跨页数据在单 Sheet 内连续拼接：表头只出现一次、数据不重不漏', async () => {
    const wb = await buildWorkbook(30)
    const ws = wb.worksheets[0]!

    let headerCount = 0
    ws.eachRow((row) => {
      row.eachCell((cell) => {
        if (cellText(cell) === '商品编码') headerCount++
      })
    })
    expect(headerCount).toBe(1)

    const header = findCell(ws, '商品编码')!
    const codes: string[] = []
    for (let r = header.row + 1; r <= ws.rowCount; r++) {
      const text = cellText(ws.getCell(r, header.col))
      if (/^P\d{4}$/.test(text)) codes.push(text)
    }
    expect(codes.length).toBe(30)
    expect(new Set(codes).size).toBe(30)
    expect(codes[0]).toBe('P0001')
    expect(codes[codes.length - 1]).toBe('P0030')
  })

  it('blankData=true：数据行留空，表头与合计公式保留（空表单）', async () => {
    const wb = await buildWorkbook(8, true)
    const ws = wb.worksheets[0]!

    expect(findCell(ws, '商品编码')).not.toBeNull()
    expect(findCell(ws, 'P0001')).toBeNull()

    let hasFormula = false
    ws.eachRow((row) => {
      row.eachCell((cell) => {
        const v = cell.value as unknown
        if (v && typeof v === 'object' && 'formula' in v) hasFormula = true
      })
    })
    expect(hasFormula).toBe(true)
  })

  it('图片/条码在无 DOM 环境下降级为文字占位，不阻塞导出', async () => {
    const wb = await buildWorkbook(8)
    const ws = wb.worksheets[0]!
    expect(findCell(ws, '[条码/图形]')).not.toBeNull()
  })
})

describe('documentToXlsx —— 动态列（行转列）', () => {
  async function buildWaterWorkbook(): Promise<Workbook> {
    const result = await layout(
      createWaterQualityDynamicTemplate(),
      WATER_QUALITY_DYNAMIC_DATA,
      { measurer: createCjkMeasurer() },
    )
    const blob = await documentToXlsx(result)
    const buf = await blob.arrayBuffer()
    const wb = new Workbook()
    await wb.xlsx.load(buf)
    return wb
  }

  it('7 个标准摊成 7 列：表头 / 标准要求 / 数据行都能在 Sheet 中找到', async () => {
    const wb = await buildWaterWorkbook()
    expect(wb.worksheets.length).toBe(1)
    const ws = wb.worksheets[0]!

    const colorHeader = findCell(ws, '色泽')
    expect(colorHeader).not.toBeNull()
    expect(findCell(ws, '大肠菌数')).not.toBeNull()
    expect(findCell(ws, '标准要求')).not.toBeNull()
    expect(findCell(ws, '无色透明')).not.toBeNull()

    const waterRow = findCell(ws, '自来水')
    expect(waterRow).not.toBeNull()
    // 「自来水」行的「色泽」列 = 合格
    expect(cellText(ws.getCell(waterRow!.row, colorHeader!.col))).toBe('合格')

    // 动态表的列宽来自 156mm/7 ≈ 22.3mm，不应塌成默认宽度
    expect(ws.getColumn(colorHeader!.col).width).toBeGreaterThan(4)
  })
})

describe('documentToXlsx —— 动态列 v2 单表分带（三块堆叠）', () => {
  async function buildRowBandWorkbook(): Promise<Workbook> {
    const result = await layout(
      createWaterQualityRowBandTemplate(),
      WATER_QUALITY_DYNAMIC_DATA,
      { measurer: createCjkMeasurer() },
    )
    const blob = await documentToXlsx(result)
    const wb = new Workbook()
    await wb.xlsx.load(await blob.arrayBuffer())
    return wb
  }

  it('head → 动态带 → 尾行三块按序堆叠，不抛合并冲突', async () => {
    const wb = await buildRowBandWorkbook()
    expect(wb.worksheets.length).toBe(1)
    const ws = wb.worksheets[0]!

    const meta = findCell(ws, '报告编号')
    const dynHead = findCell(ws, '色泽')
    const foot = findCell(ws, '检验人')
    expect(meta).not.toBeNull()
    expect(dynHead).not.toBeNull()
    expect(foot).not.toBeNull()
    expect(meta!.row).toBeLessThan(dynHead!.row)
    expect(dynHead!.row).toBeLessThan(foot!.row)

    // 静态表头保持原 4 列：产品名称右侧就是值
    const product = findCell(ws, '产品名称')!
    expect(cellText(ws.getCell(product.row, product.col + 1))).toBe('纯化水')

    // 动态带：自来水行在「色泽」「大肠菌数」列下取值正确
    const water = findCell(ws, '自来水')!
    expect(water.row).toBeGreaterThan(dynHead!.row)
    expect(cellText(ws.getCell(water.row, dynHead!.col))).toBe('合格')
    expect(cellText(ws.getCell(water.row, findCell(ws, '大肠菌数')!.col))).toBe('未检出')
  })

  it('meta/动态表头/签字栏各 1 份，签字空白格不继承列绑定（无 join 长串）', async () => {
    const wb = await buildRowBandWorkbook()
    const ws = wb.worksheets[0]!

    const counts = new Map<string, number>()
    let garbage = false
    ws.eachRow((row) =>
      row.eachCell((cell) => {
        // ExcelJS 的 eachCell 会遍历合并区里的从属格并返回主格的值 → 只数主格
        if (cell.isMerged && cell.master && cell.master.address !== cell.address) return
        const text = cellText(cell)
        counts.set(text, (counts.get(text) ?? 0) + 1)
        if (text.includes('合格,合格')) garbage = true
      }),
    )

    expect(counts.get('报告编号')).toBe(1)
    expect(counts.get('检验依据')).toBe(1)
    expect(counts.get('检验人')).toBe(1)
    expect(counts.get('本报告仅对本次送检样品负责')).toBe(1)
    for (const title of ['色泽', '气味', '杂项', '电导率', 'PH值', '细菌总数', '大肠菌数']) {
      expect(counts.get(title)).toBe(1)
    }
    expect(counts.get('标准要求')).toBe(1)
    expect(garbage).toBe(false)
  })
})
