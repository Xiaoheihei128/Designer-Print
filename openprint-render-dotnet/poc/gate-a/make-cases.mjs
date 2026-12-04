/**
 * Gate A 用例生成器。
 *
 * 产出 out/cases/*.json，Node oracle 与 C# Jint 读同一批文件：
 *   { name, template, data, options }
 *
 * 覆盖：
 *   1) empty-*   10 个真实模板 × 空数据（现状基线）
 *   2) sample-*  10 个真实模板 × 由模板内 field/binding/path 自动推导的样例数据（6 行）
 *   3) stress-*  10 个真实模板 × 60 行 + 长文本（分页/换行/表格扩张）
 *   4) synth-*   合成模板：多二维码表格（异步桥）、嵌套数组、图片/富文本/未知控件混合、
 *                样式矩阵（边框 5 模式 / tableStyle / merge+diagonal / 形状 / 水印）
 *
 * 所有取值确定性生成（无 Date/Math.random），两侧完全一致。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const indexPath =
  process.argv[2] ??
  path.resolve(
    here,
    '../../../report-designer-service/ReportDesigner.Api/bin/Debug/net10.0/data/templates/_index.json',
  )
const outDir = process.argv[3] ?? path.join(here, 'out/cases')

const OPTIONS = { maxPages: 50, rowSpanHeight: 'expand' }

/* ------------------------------ 工具 ------------------------------ */

function hash(s) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function walk(node, visit) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const v of node) walk(v, visit)
    return
  }
  visit(node)
  for (const key of Object.keys(node)) walk(node[key], visit)
}

const PATH_KEYS = new Set(['field', 'binding', 'path', 'content', 'value'])

/** 从模板里收集所有类路径字符串（ReportItems[].X / Header.X / order.total ...）。 */
function collectPaths(template) {
  const all = new Set()
  walk(template, (node) => {
    for (const key of Object.keys(node)) {
      const v = node[key]
      if (typeof v !== 'string' || !PATH_KEYS.has(key)) continue
      // field 里可能出现 "Price  ·  ReportItems[].Price" 这类展示串，按 token 提取
      for (const m of v.matchAll(/[A-Za-z_][\w]*(?:\[\])?(?:\.[A-Za-z_][\w]*(?:\[\])?)*/g)) {
        const tok = m[0]
        if (!tok.includes('.')) continue
        if (!/^(ReportItems|Header|order|customer|[A-Z][A-Za-z0-9_]*)\b/.test(tok)) continue
        all.add(tok)
      }
    }
  })
  return [...all]
}

/** 模板内表头 dataSource（非空）也算数组根。 */
function collectDataSources(template) {
  const out = new Set()
  walk(template, (node) => {
    if (node.type === 'table' && typeof node.dataSource === 'string' && node.dataSource) {
      out.add(node.dataSource)
    }
  })
  return [...out]
}

const NUMERIC_LEAF = /^(price|amount|qty|quantity|total|count|num|finalval|score|rate)$/i

const TEXT_POOL = [
  '合格',
  '外观检查无划痕',
  '尺寸公差符合GB/T 1804-m级要求，配合面无毛刺',
  '第{i}项 检验结果 A-{i}',
  'Supply batch {i} / 物料批次',
]

function leafName(pathStr) {
  const seg = pathStr.split('.').pop() ?? pathStr
  return seg.replace(/\[\]$/g, '')
}

function textValue(pathStr, i, long) {
  const leaf = leafName(pathStr)
  const h = hash(leaf)
  const base = TEXT_POOL[h % TEXT_POOL.length].replaceAll('{i}', String(i + 1))
  if (!long) return base
  return `${base}；备注：${'重复长文本用于触发换行与溢出的场景'.repeat(3)}`
}

function valueFor(pathStr, i, mode) {
  const leaf = leafName(pathStr)
  if (leaf === 'ReportDate') return '2026-11-26'
  if (leaf === 'SupplierName') return '苏州示例精密制造有限公司'
  if (leaf === 'ReportNo') return `RPT-2026-${String(i + 1).padStart(4, '0')}`
  if (leaf === 'BatchNo') return `B2026${String(i + 1).padStart(3, '0')}`
  if (NUMERIC_LEAF.test(leaf)) return Number(((i + 1) * 12.5).toFixed(2))
  const long = mode === 'stress' && i % 7 === 3
  return mode === 'sample' ? textValue(pathStr, i, false) : textValue(pathStr, i, long)
}

/** "A.B[] .C.D" → 写入 target；数组段展开成数组。 */
function setPath(target, pathStr, value, rowCount) {
  const parts = pathStr.split('.').map((p) => ({ name: p.replace(/\[\]$/, ''), array: p.endsWith('[]') }))
  let cur = target
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    const last = i === parts.length - 1
    if (last && !part.array) {
      cur[part.name] = value
      return
    }
    if (part.array) {
      if (!Array.isArray(cur[part.name])) {
        cur[part.name] = Array.from({ length: rowCount }, () => ({}))
      }
      const arr = cur[part.name]
      for (const item of arr) {
        if (last) break
        setPath(item, parts.slice(i + 1).map((p) => p.name + (p.array ? '[]' : '')).join('.'), value, rowCount)
      }
      return
    }
    if (!cur[part.name] || typeof cur[part.name] !== 'object') cur[part.name] = {}
    cur = cur[part.name]
  }
}

function buildData(template, mode) {
  const rowCount = mode === 'stress' ? 60 : 6
  const paths = collectPaths(template)
  const arrayRoots = new Set(collectDataSources(template))
  for (const p of paths) {
    const m = p.match(/^([A-Za-z_]\w*)\[\]/)
    if (m) arrayRoots.add(m[1])
  }

  const data = {}
  // 数组根：先建行
  for (const root of arrayRoots) {
    data[root] = Array.from({ length: rowCount }, () => ({}))
  }

  for (const p of paths) {
    const arrayMatch = p.match(/^([A-Za-z_]\w*)\[\]\.(.+)$/)
    if (arrayMatch) {
      const [, root, sub] = arrayMatch
      if (!Array.isArray(data[root])) data[root] = Array.from({ length: rowCount }, () => ({}))
      data[root].forEach((row, i) => {
        // sub 可能仍含 [] —— 交给 setPath 里的数组逻辑（嵌套数组用例单独构造）
        setPath(row, sub, valueFor(p, i, mode), rowCount)
      })
      continue
    }
    setPath(data, p, valueFor(p, 0, mode), rowCount)
  }
  return data
}

/* ---------------------------- 合成模板 ---------------------------- */

function basePage(width, height, orientation = 'portrait') {
  return {
    width,
    height,
    unit: 'mm',
    orientation,
    margin: { top: 5, bottom: 5, left: 5, right: 5 },
    backgroundColor: '#ffffff',
    watermark: {
      enabled: false,
      text: 'OpenPrint',
      color: '#cccccc',
      fontSize: 16,
      rotation: 45,
      tile: false,
    },
  }
}

const HEADER_STYLE = { align: 'center', bold: true }

function qrTemplate() {
  return {
    version: '1.0',
    document: {
      type: 'report',
      page: basePage(120, 90, 'landscape'),
      sections: [
        {
          type: 'body',
          components: [
            {
              id: 'tbl_qr',
              left: 5,
              top: 5,
              width: 110,
              height: 70,
              angle: 0,
              type: 'table',
              dataSource: 'ReportItems',
              columns: [
                { id: 'cq1', title: '编号', width: 30, align: 'center', headerAlign: 'center' },
                { id: 'cq2', title: '二维码', width: 35, align: 'center', headerAlign: 'center' },
                { id: 'cq3', title: '条码', width: 40, align: 'center', headerAlign: 'center' },
              ],
              options: {
                repeatHeader: true,
                repeatFooter: false,
                pageRows: 'auto',
                borders: 'all',
                verticalAlign: 'middle',
                defaultCellStyle: { align: 'center' },
              },
              cells: [
                [
                  { text: '编号', style: HEADER_STYLE },
                  { text: '二维码', style: HEADER_STYLE },
                  { text: '条码', style: HEADER_STYLE },
                ],
                [
                  {
                    contentType: 'variable',
                    field: 'ReportItems[].Code',
                    segments: [{ kind: 'field', path: 'ReportItems[].Code' }],
                  },
                  {
                    contentType: 'variable',
                    field: 'ReportItems[].Code',
                    segments: [
                      {
                        kind: 'field',
                        path: 'ReportItems[].Code',
                        format: { kind: 'qrcode', errorLevel: 'M', display: { widthMm: 20, heightMm: 20 } },
                      },
                    ],
                  },
                  {
                    contentType: 'variable',
                    field: 'ReportItems[].Code',
                    segments: [
                      {
                        kind: 'field',
                        path: 'ReportItems[].Code',
                        format: {
                          kind: 'barcode',
                          bcid: 'CODE128',
                          showText: true,
                          display: { widthMm: 35, heightMm: 12 },
                        },
                      },
                    ],
                  },
                ],
              ],
              headerRows: 1,
              staticRows: 0,
              designRows: 0,
              printable: true,
            },
          ],
        },
      ],
    },
  }
}

function nestedTemplate() {
  return {
    version: '1.0',
    document: {
      type: 'report',
      page: basePage(210, 297),
      sections: [
        {
          type: 'body',
          components: [
            {
              id: 'tbl_nested',
              left: 10,
              top: 10,
              width: 190,
              height: 120,
              angle: 0,
              type: 'table',
              dataSource: 'ReportItems',
              columns: [
                { id: 'cn1', title: '名称', width: 50, align: 'center', headerAlign: 'center' },
                { id: 'cn2', title: '检测项', width: 70, align: 'center', headerAlign: 'center' },
                { id: 'cn3', title: '检测值', width: 70, align: 'center', headerAlign: 'center' },
              ],
              options: {
                repeatHeader: true,
                repeatFooter: false,
                pageRows: 'auto',
                borders: 'all',
                verticalAlign: 'middle',
                defaultCellStyle: { align: 'center' },
              },
              cells: [
                [
                  { text: '名称', style: HEADER_STYLE },
                  { text: '检测项', style: HEADER_STYLE },
                  { text: '检测值', style: HEADER_STYLE },
                ],
                [
                  {
                    contentType: 'variable',
                    field: 'ReportItems[].Name',
                    segments: [{ kind: 'field', path: 'ReportItems[].Name' }],
                  },
                  {
                    contentType: 'variable',
                    field: 'ReportItems[].TestRecord[].TestName',
                    segments: [{ kind: 'field', path: 'ReportItems[].TestRecord[].TestName' }],
                  },
                  {
                    contentType: 'variable',
                    field: 'ReportItems[].TestRecord[].TestVal',
                    segments: [{ kind: 'field', path: 'ReportItems[].TestRecord[].TestVal' }],
                  },
                ],
              ],
              headerRows: 1,
              staticRows: 0,
              designRows: 0,
              printable: true,
            },
          ],
        },
      ],
    },
  }
}

const DATA_URI_1PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function mixedTemplate() {
  return {
    version: '1.0',
    document: {
      type: 'report',
      page: basePage(210, 297),
      sections: [
        {
          type: 'header',
          components: [
            {
              id: 'txt_missing',
              left: 10,
              top: 5,
              width: 100,
              height: 10,
              angle: 0,
              type: 'text',
              contentType: 'fixed',
              value: '缺失：{{Missing.Field}} / 数组：{{ReportItems[].Name}}',
              printable: true,
              style: { fontSize: 10, fill: '#000000', fontFamily: 'sans-serif', fontWeight: 'normal', textAlign: 'left', lineHeight: 1.16 },
            },
          ],
        },
        {
          type: 'body',
          components: [
            {
              id: 'img_inline',
              left: 10,
              top: 20,
              width: 20,
              height: 20,
              angle: 0,
              type: 'image',
              value: { mode: 'inline', content: DATA_URI_1PX },
              printable: true,
            },
            {
              id: 'rich_xss',
              left: 10,
              top: 45,
              width: 180,
              height: 20,
              angle: 0,
              type: 'richtext',
              value: '<p>合法内容</p><script>alert(1)</script><b>加粗</b>',
              printable: true,
            },
            {
              id: 'unknown_ctl',
              left: 10,
              top: 70,
              width: 40,
              height: 10,
              angle: 0,
              type: 'signature',
              src: '',
              printable: true,
            },
            {
              id: 'txt_rotated',
              left: 60,
              top: 70,
              width: 80,
              height: 12,
              angle: 15,
              type: 'text',
              contentType: 'fixed',
              value: '旋转文字 {{Header.ReportNo}}',
              printable: true,
              style: { fontSize: 9, fill: '#ff0000', fontFamily: 'serif', fontWeight: 'bold', textAlign: 'right', lineHeight: 1.3 },
            },
          ],
        },
      ],
    },
  }
}

/**
 * Gate D 样式矩阵：专门补齐真实模板未覆盖的绘制分支。
 * 边框 5 模式 / tableStyle 预设 / striped / rowSpan+colSpan+对角线 /
 * 页面背景色 + 水印 / 圆角矩形 + 椭圆 + 虚线 + 旋转。
 */
const STYLE_TABLE_COLUMNS = (prefix) => [
  { id: `${prefix}_c1`, title: '名称', width: 30, align: 'left', headerAlign: 'center' },
  { id: `${prefix}_c2`, title: '数量', width: 30, align: 'right', headerAlign: 'center' },
  { id: `${prefix}_c3`, title: '金额', width: 32, align: 'right', headerAlign: 'center' },
]

function styleTable(id, left, top, borders, tableStyle, striped) {
  return {
    id,
    type: 'table',
    left,
    top,
    width: 92,
    height: 30,
    angle: 0,
    printable: true,
    dataSource: 'Rows',
    columns: STYLE_TABLE_COLUMNS(id),
    options: {
      repeatHeader: true,
      pageRows: 'auto',
      borders,
      ...(tableStyle ? { tableStyle } : {}),
      ...(striped ? { striped: true } : {}),
      verticalAlign: 'middle',
      defaultCellStyle: { align: 'center' },
    },
    cells: [
      [
        { segments: [{ kind: 'text', value: '名称' }], style: { ...HEADER_STYLE } },
        { segments: [{ kind: 'text', value: '数量' }], style: { ...HEADER_STYLE } },
        { segments: [{ kind: 'text', value: '金额' }], style: { ...HEADER_STYLE } },
      ],
      [
        { segments: [{ kind: 'field', path: 'Rows[].Name' }] },
        { segments: [{ kind: 'field', path: 'Rows[].Qty' }], style: { align: 'right' } },
        { segments: [{ kind: 'field', path: 'Rows[].Amount' }], style: { align: 'right' } },
      ],
    ],
    headerRows: 1,
    staticRows: 0,
    designRows: 0,
  }
}

function styleMatrixTemplate() {
  const page = basePage(210, 297)
  page.margin = { top: 10, bottom: 10, left: 10, right: 10 }
  page.backgroundColor = '#FFFDF5'
  page.watermark = {
    enabled: true,
    text: 'OpenPrint 样张',
    color: '#E0E0E0',
    fontSize: 18,
    rotation: 45,
    tile: false,
  }
  const TEXT_STYLE = {
    fontSize: 12,
    fill: '#000000',
    fontFamily: 'Source Han Sans CN, PingFang SC, sans-serif',
    fontWeight: 'normal',
    textAlign: 'left',
    lineHeight: 1.16,
  }
  const BORDER_MODES = [
    ['all', 0, 14, 'all', 'header', false],
    ['horizontal', 98, 14, 'horizontal', 'zebra', false],
    ['outline', 0, 52, 'outline', 'banded-cols', false],
    ['threeline', 98, 52, 'three-line', undefined, true],
    ['none', 0, 90, 'none', 'zebra-blue', false],
  ]
  return {
    version: '1.0',
    document: {
      type: 'report',
      page,
      sections: [
        {
          type: 'body',
          components: [
            {
              id: 'syn_title',
              type: 'text',
              left: 0,
              top: 0,
              width: 190,
              height: 9,
              angle: 0,
              printable: true,
              contentType: 'fixed',
              value: 'Gate D 样式矩阵 / Style Matrix',
              style: { ...TEXT_STYLE, fontSize: 14, fontWeight: 'bold', textAlign: 'center' },
            },
            ...BORDER_MODES.map(([id, left, top, borders, tableStyle, striped]) =>
              styleTable(`syn_tbl_${id}`, left, top, borders, tableStyle, striped),
            ),
            {
              id: 'syn_tbl_merge',
              type: 'table',
              left: 98,
              top: 90,
              width: 92,
              height: 34,
              angle: 0,
              printable: true,
              dataSource: 'Rows',
              columns: [
                { id: 'syn_c1f', title: '名称', width: 26, align: 'left', headerAlign: 'center' },
                { id: 'syn_c2f', title: '数量', width: 30, align: 'right', headerAlign: 'center' },
                { id: 'syn_c3f', title: '金额', width: 36, align: 'right', headerAlign: 'center' },
              ],
              options: {
                repeatHeader: true,
                pageRows: 'auto',
                borders: 'all',
                tableStyle: 'header-dark',
                verticalAlign: 'middle',
                defaultCellStyle: { align: 'center' },
              },
              cells: [
                [
                  { segments: [{ kind: 'text', value: '项目 / 数量' }], style: { ...HEADER_STYLE }, colSpan: 2 },
                  {},
                  { segments: [{ kind: 'text', value: '金额' }], style: { ...HEADER_STYLE }, rowSpan: 2, diagonal: 'none' },
                ],
                [
                  { segments: [{ kind: 'text', value: '名称' }], style: { ...HEADER_STYLE, diagonal: 'down' } },
                  { segments: [{ kind: 'text', value: '数量' }], style: { ...HEADER_STYLE } },
                  {},
                ],
                [
                  { segments: [{ kind: 'field', path: 'Rows[].Name' }], style: { align: 'left', diagonal: 'up' } },
                  { segments: [{ kind: 'field', path: 'Rows[].Qty' }], style: { align: 'right' } },
                  { segments: [{ kind: 'field', path: 'Rows[].Amount' }], style: { align: 'right' } },
                ],
              ],
              headerRows: 2,
              staticRows: 0,
              designRows: 0,
            },
            {
              id: 'syn_rect_round',
              type: 'rect',
              left: 0,
              top: 130,
              width: 40,
              height: 24,
              angle: 0,
              printable: true,
              shape: 'rect',
              fill: '#E6F4FF',
              stroke: '#1677FF',
              strokeWidth: 2,
              cornerRadius: 6,
            },
            {
              id: 'syn_rect_circle',
              type: 'rect',
              left: 46,
              top: 130,
              width: 24,
              height: 24,
              angle: 0,
              printable: true,
              shape: 'circle',
              fill: '#FFF1F0',
              stroke: '#CF1322',
              strokeWidth: 2,
            },
            {
              id: 'syn_line_dash',
              type: 'line',
              left: 76,
              top: 142,
              width: 50,
              height: 0.5,
              angle: 0,
              printable: true,
              stroke: '#52C41A',
              strokeWidth: 2,
              strokeDashArray: [6, 4],
            },
            {
              id: 'syn_rect_rotated',
              type: 'rect',
              left: 134,
              top: 130,
              width: 36,
              height: 20,
              angle: 15,
              printable: true,
              shape: 'rect',
              fill: '#F9F0FF',
              stroke: '#722ED1',
              strokeWidth: 1.5,
              cornerRadius: 3,
            },
            {
              id: 'syn_rect_percorner',
              type: 'rect',
              left: 0,
              top: 162,
              width: 40,
              height: 18,
              angle: 0,
              printable: true,
              shape: 'rect',
              fill: 'transparent',
              stroke: '#FA8C16',
              strokeWidth: 1.5,
              cornerRadiusTL: 12,
              cornerRadiusTR: 0,
              cornerRadiusBR: 12,
              cornerRadiusBL: 0,
            },
            {
              id: 'syn_text_rotated',
              type: 'text',
              left: 50,
              top: 162,
              width: 60,
              height: 12,
              angle: -12,
              printable: true,
              contentType: 'fixed',
              value: '旋转文本 Aa 123',
              style: { ...TEXT_STYLE },
            },
            {
              id: 'syn_text_mixed',
              type: 'text',
              left: 120,
              top: 162,
              width: 70,
              height: 12,
              angle: 0,
              printable: true,
              segments: [
                { kind: 'text', value: '合计：' },
                { kind: 'field', path: 'Header.Total' },
              ],
              style: { ...TEXT_STYLE },
            },
            {
              // 数值 pageRows（强制每页 2 行）+ zebra-gray：覆盖固定分页与重复表头。
              id: 'syn_tbl_pagerows',
              type: 'table',
              left: 0,
              top: 190,
              width: 92,
              height: 30,
              angle: 0,
              printable: true,
              dataSource: 'Rows',
              columns: STYLE_TABLE_COLUMNS('syn_p'),
              options: {
                repeatHeader: true,
                repeatFooter: false,
                pageRows: 2,
                borders: 'all',
                tableStyle: 'zebra-gray',
                verticalAlign: 'middle',
                defaultCellStyle: { align: 'center' },
              },
              cells: [
                [
                  { segments: [{ kind: 'text', value: '名称' }], style: { ...HEADER_STYLE } },
                  { segments: [{ kind: 'text', value: '数量' }], style: { ...HEADER_STYLE } },
                  { segments: [{ kind: 'text', value: '金额' }], style: { ...HEADER_STYLE } },
                ],
                [
                  { segments: [{ kind: 'field', path: 'Rows[].Name' }] },
                  { segments: [{ kind: 'field', path: 'Rows[].Qty' }], style: { align: 'right' } },
                  { segments: [{ kind: 'field', path: 'Rows[].Amount' }], style: { align: 'right' } },
                ],
              ],
              headerRows: 1,
              staticRows: 0,
              designRows: 0,
            },
          ],
        },
      ],
    },
  }
}

/* ------------------------------ 主流程 ------------------------------ */

if (!fs.existsSync(indexPath)) {
  console.error(`[cases] template index not found: ${indexPath}`)
  process.exit(2)
}

const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'))
if (!Array.isArray(index)) {
  console.error('[cases] template index is not an array')
  process.exit(2)
}

fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })

const cases = []
function add(name, template, data, options = OPTIONS) {
  cases.push({ name, template, data, options })
}

index.forEach((entry, i) => {
  const template = typeof entry.Content === 'string' ? JSON.parse(entry.Content) : entry.Content
  const base = `${String(i + 1).padStart(2, '0')}-${entry.Name ?? 'template'}`
  add(`empty-${base}`, template, {})
  add(`sample-${base}`, template, buildData(template, 'sample'))
  add(`stress-${base}`, template, buildData(template, 'stress'))
})

add('synth-qr', qrTemplate(), {
  ReportItems: [
    { Code: 'QR-0001' },
    { Code: 'QR-0002' },
    { Code: 'QR-0003' },
    { Code: 'QR-0004' },
  ],
})

add('synth-nested', nestedTemplate(), {
  ReportItems: [
    {
      Name: '原料A',
      TestRecord: [
        { TestName: '外观', TestVal: '合格' },
        { TestName: '尺寸', TestVal: '12.30' },
      ],
    },
    {
      Name: '原料B',
      TestRecord: [
        { TestName: '外观', TestVal: '不合格' },
        { TestName: '硬度', TestVal: 'HRC 52' },
        { TestName: '密度', TestVal: '7.85' },
      ],
    },
    { Name: '原料C', TestRecord: [{ TestName: '外观', TestVal: '合格' }] },
  ],
})

add('synth-mixed', mixedTemplate(), {
  Header: { ReportNo: 'RPT-MIX-001' },
  Missing: {},
  ReportItems: [{ Name: '甲' }, { Name: '乙' }],
})

add('synth-style-matrix', styleMatrixTemplate(), {
  Header: { Total: '¥ 9,876.50' },
  Rows: [
    { Name: 'A-01 轴承', Qty: 12, Amount: 1234.5 },
    { Name: 'B-02 齿轮', Qty: 7, Amount: 865.25 },
    { Name: 'C-03 密封圈', Qty: 25, Amount: 320 },
    { Name: 'D-04 弹簧', Qty: 40, Amount: 158.75 },
    { Name: 'E-05 螺栓', Qty: 100, Amount: 60 },
  ],
})

cases.forEach((c, i) => {
  const file = path.join(outDir, `${String(i + 1).padStart(2, '0')}-${c.name.replace(/[^\w.-]+/g, '_')}.json`)
  fs.writeFileSync(file, `${JSON.stringify(c)}\n`, 'utf8')
})

// fail-closed 反例集：只放含二维码的用例，配合 deferred bundle 断言 ASYNC_BRIDGE_UNRESOLVED
const failClosedDir = path.join(path.dirname(outDir), 'cases-failclosed')
fs.rmSync(failClosedDir, { recursive: true, force: true })
fs.mkdirSync(failClosedDir, { recursive: true })
const qrCase = cases.find((c) => c.name === 'synth-qr')
fs.writeFileSync(path.join(failClosedDir, '01-synth-qr.json'), `${JSON.stringify(qrCase)}\n`, 'utf8')

console.log(`[cases] wrote ${cases.length} cases to ${outDir}`)
const counts = cases.reduce((acc, c) => {
  const kind = c.name.split('-')[0]
  acc[kind] = (acc[kind] ?? 0) + 1
  return acc
}, {})
console.log('[cases]', JSON.stringify(counts))
