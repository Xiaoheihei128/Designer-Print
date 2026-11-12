/**
 * 回归：PrintTable 的「序列化铁律」——新增字段必须同时进
 * 实例字段 → constructor → toControl() → applyControlProps()。
 *
 * 背景：dynamicColumns（行转列）只加在 TableControl 类型和面板上时，
 * 画布 serialize() 回流会把它丢掉：预览/导出拿到的是原占位列，
 * 数据单元格出现「合格,合格,合格,...」拼接文本。
 *
 * 不实例化 PrintTable（构造会走 fabric canvas draw，需要 jsdom），
 * 直接把原型方法套到 stub 上验证字段读写契约。
 */
import { describe, it, expect } from 'vitest'
import { PrintTable } from './PrintTable'
import type { DynamicColumnsSpec, TableControl } from '@op/types/control'

const SPEC: DynamicColumnsSpec = {
  columnId: 'col-dyn',
  field: 'resultValue',
  keyField: 'standard',
  valueField: 'testResult',
  requirementField: 'standardRequirement',
  headerRow: 0,
  requirementRow: 1,
  maxColumns: 32,
}

function makeControl(): TableControl {
  return {
    id: 't1',
    type: 'table',
    left: 0,
    top: 0,
    width: 100,
    height: 40,
    dataSource: 'result',
    columns: [{ id: 'col-dyn', title: '检测标准', field: 'result[].resultValue[].testResult', width: 100 }],
    options: { borders: 'all' },
    printable: true,
  }
}

function callApply(obj: Partial<PrintTable>, control: TableControl): void {
  ;(obj as any).set = () => {}
  ;(obj as any).regenerate = () => {}
  ;(PrintTable.prototype.applyControlProps as Function).call(obj, control)
}

function callToControl(obj: Partial<PrintTable>): TableControl {
  return (PrintTable.prototype.toControl as Function).call(obj) as TableControl
}

function stubObject(): any {
  return {
    controlId: 't1',
    left: 0,
    top: 0,
    angle: 0,
    getScaledWidth: () => 120,
    getScaledHeight: () => 90,
    columns: [],
    options: {},
    printable: true,
  }
}

describe('PrintTable —— dynamicColumns 序列化铁律', () => {
  it('applyControlProps 接收 dynamicColumns', () => {
    const obj: any = {}
    callApply(obj, { ...makeControl(), dynamicColumns: SPEC })
    expect(obj.dynamicColumns).toEqual(SPEC)
  })

  it('toControl 回写 dynamicColumns', () => {
    const obj = stubObject()
    obj.dynamicColumns = SPEC
    expect(callToControl(obj).dynamicColumns).toEqual(SPEC)
  })

  it('round-trip：apply → to 不丢 dynamicColumns', () => {
    const obj = stubObject()
    callApply(obj, { ...makeControl(), dynamicColumns: SPEC })
    expect(callToControl(obj).dynamicColumns).toEqual(SPEC)
  })

  it('旧模板未配置时不强行写入（保持 undefined）', () => {
    const obj = stubObject()
    expect(callToControl(obj).dynamicColumns).toBeUndefined()
  })
})

describe('PrintTable —— rowHeights / columnIds 序列化铁律', () => {
  it('applyControlProps 接收 rowHeights', () => {
    const obj: any = {}
    callApply(obj, { ...makeControl(), rowHeights: [10.5, 6, 8] })
    expect(obj.rowHeights).toEqual([10.5, 6, 8])
  })

  it('toControl 回写 rowHeights', () => {
    const obj = stubObject()
    obj.rowHeights = [10.5, 6, 8]
    expect(callToControl(obj).rowHeights).toEqual([10.5, 6, 8])
  })

  it('round-trip：apply → to 不丢 columnIds 与 rowHeights', () => {
    const obj = stubObject()
    const spec: DynamicColumnsSpec = { ...SPEC, columnIds: ['col-a', 'col-b', 'col-c'] }
    callApply(obj, { ...makeControl(), dynamicColumns: spec, rowHeights: [4, 5] })
    const back = callToControl(obj)
    expect(back.dynamicColumns).toEqual(spec)
    expect(back.dynamicColumns?.columnIds).toEqual(['col-a', 'col-b', 'col-c'])
    expect(back.rowHeights).toEqual([4, 5])
  })

  it('未配置 rowHeights 时保持 undefined（旧模板不受影响）', () => {
    const obj = stubObject()
    expect(callToControl(obj).rowHeights).toBeUndefined()
  })
})
