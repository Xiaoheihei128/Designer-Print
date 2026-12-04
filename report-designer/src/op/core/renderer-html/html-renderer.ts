/**
 * HTML 渲染器 —— LayoutPage[] → 可打印 HTML
 * 真理源：《OpenPrint-设计方案.md》§5.11（打印样式）、§7.3（渲染产物）、§11.2（注入防护）
 *
 * ## 定位模型
 *
 * 引擎已经把一切算成 mm 绝对坐标，渲染器只做「数据 → 字符串」的机械翻译：
 * 不做换行、不做测量、不做条件判断。任何在这里出现的排版逻辑都意味着
 * 「测量用一套规则、渲染用另一套」，最终表现为分页错位——所以这里刻意保持"笨"。
 *
 * ## 注入防护（§11.2）
 *
 * - 文本 / 属性值一律 escape
 * - richtext 在 data-binder 里已过 DOMPurify，这里直接注入
 * - 条码 SVG 来自 bwip-js / qrcode 生成器，文本已被库转义
 * - 图片 src 过 URL 协议白名单，挡掉 `javascript:` 一类的伪协议
 */
import type {
  ImageControl,
  LineControl,
  RectControl,
  TextControl,
} from '@op/types/control'
import type {
  LayoutPage,
  LayoutResult,
  PlacedControl,
  PlacedTable,
  PlacedNode,
  RenderCell,
  RenderRow,
  GridLine,
} from '@op/core/layout-engine/types'
import type { WatermarkConfig } from '@op/types/template'
import {
  generateCss,
  mmv,
  diagonalBackground,
  TEXT_DEFAULT_COLOR,
  TEXT_DEFAULT_FONT_FAMILY,
  TEXT_DEFAULT_FONT_SIZE,
  TEXT_DEFAULT_LINE_HEIGHT,
  type CssOptions,
} from './css-generator'
import { MM_TO_PX } from '@op/utils/constants'
import { NATURAL_H, compactCellStyle } from '@op/core/layout-engine/table-cells'

/* -------------------------------- 转义 -------------------------------- */

const HTML_ESCAPE: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export function escapeHtml(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, (c) => HTML_ESCAPE[c] ?? c)
}

/** CSS 值消毒：挡掉 `;` `{}` 与 url(javascript:) 之类的样式注入 */
function cssValue(v: unknown): string {
  return String(v ?? '')
    .replace(/[;{}<>]/g, '')
    .replace(/expression\s*\(/gi, '')
    .replace(/url\s*\(\s*['"]?\s*javascript:/gi, 'url(')
    .trim()
}

/** 图片地址协议白名单 */
function safeSrc(src: string): string {
  const s = src.trim()
  if (/^(data:image\/|https?:|blob:|\/|\.\/|\.\.\/)/i.test(s)) return s
  // 相对路径（不含协议）也放行
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) return s
  return ''
}

function styleAttr(pairs: Array<string | false | null | undefined>): string {
  const s = pairs.filter(Boolean).join(';')
  return s ? ` style="${escapeHtml(s)}"` : ''
}

/* ------------------------------ 节点几何 ------------------------------ */

function boxStyles(node: PlacedNode): string[] {
  const out = [
    `left:${mmv(node.left)}`,
    `top:${mmv(node.top)}`,
    `width:${mmv(node.width)}`,
    `height:${mmv(node.height)}`,
  ]
  const angle = node.kind === 'control' ? node.angle : undefined
  if (angle) out.push(`transform:rotate(${Math.round(angle * 100) / 100}deg)`)
  return out
}

/* -------------------------------- 控件 -------------------------------- */

function renderText(node: PlacedControl, text: string): string {
  const s = (node.control as TextControl).style ?? {}
  const style = [
    ...boxStyles(node),
    `font-size:${s.fontSize ?? TEXT_DEFAULT_FONT_SIZE}pt`,
    `color:${cssValue(s.fill ?? TEXT_DEFAULT_COLOR)}`,
    `font-family:${cssValue(s.fontFamily ?? TEXT_DEFAULT_FONT_FAMILY)}`,
    `font-weight:${s.fontWeight === 'bold' ? 'bold' : 'normal'}`,
    `font-style:${s.fontStyle === 'italic' ? 'italic' : 'normal'}`,
    `text-decoration:${s.textDecoration === 'underline' ? 'underline' : 'none'}`,
    `text-align:${s.textAlign ?? 'left'}`,
    `line-height:${s.lineHeight ?? TEXT_DEFAULT_LINE_HEIGHT}`,
    s.letterSpacing ? `letter-spacing:${s.letterSpacing}pt` : null,
  ]
  return `<div class="op-node op-text" data-id="${escapeHtml(node.id)}"${styleAttr(style)}>${escapeHtml(text)}</div>`
}

function renderImage(node: PlacedControl, src: string): string {
  const c = node.control as ImageControl
  const url = safeSrc(src)
  if (!url) return renderPlaceholder(node, '图片')
  const radius = c.cornerRadius ? `border-radius:${c.cornerRadius}px` : null
  const imgStyle = [`object-fit:${c.fit ?? 'contain'}`, radius]
  return (
    `<div class="op-node op-image" data-id="${escapeHtml(node.id)}"${styleAttr(boxStyles(node))}>` +
    `<img src="${escapeHtml(url)}" alt=""${styleAttr(imgStyle)}></div>`
  )
}

function renderCode(node: PlacedControl, svg: string): string {
  // svg 由 bwip-js / qrcode 生成，内容已由库自身转义
  return `<div class="op-node op-code" data-id="${escapeHtml(node.id)}"${styleAttr(boxStyles(node))}>${svg}</div>`
}

/**
 * ★ clip 模式：把单元格内容包进固定高度裁切容器（不撑高行）。
 * 内容盒可用高 = 行高 − 上下内边距 − 上下边框（0.2mm×2）。
 * 压缩行（height < NATURAL_H）的内边距按 compactCellStyle 缩放。
 */
function wrapCellClip(inner: string, heightMm: number): string {
  const padY = heightMm < NATURAL_H ? compactCellStyle(heightMm).padY : 1.2
  const avail = Math.max(0.5, heightMm - padY * 2 - 0.4)
  return `<div class="op-cell-clip" style="height:${mmv(avail)}mm">${inner}</div>`
}

/**
 * 渲染单元格内部内容 —— 段级形态(text/svg/image)按 part.kind 分支输出。
 * 老路径无 parts → 直接 escapeHtml(cell.text)(保持字节级兼容)。
 *
 * ★ 安全：
 * - text part → escapeHtml(防 XSS)
 * - svg part → 原始内联(svg 由 bwip-js/qrcode 库自身生成,不带用户内容)
 * - image part → escapeHtml src/alt(防 XSS via src=javascript:)
 */
function renderCellInner(cell: RenderCell, rowHeightMm: number): string {
  const body = renderCellParts(cell)
  // ★ textOverflow='clip'：按行高/合并组高裁切（clipHeightMm 由引擎写入）
  if (cell.textOverflow === 'clip') {
    return wrapCellClip(body, cell.clipHeightMm ?? rowHeightMm)
  }
  return body
}

function renderCellParts(cell: RenderCell): string {
  if (!cell.parts || cell.parts.length === 0) {
    return escapeHtml(cell.text) || '<br>'
  }
  const out: string[] = []
  for (const p of cell.parts) {
    if (p.kind === 'text') {
      out.push(escapeHtml(p.text))
      continue
    }
    if (p.kind === 'svg') {
      // 段级 svg:不携带 node.id(无 PlacedControl),inline-block 让 svg 与文字行内对齐
      const display = p.meta?.display
      // ★ PR-C:lockRatio=true + 仅设 widthMm 时,renderer 需输出 width AND height(高度按 aspect 算),
      //   避免 SVG 默认 30mm 高度撑爆 cell。computedW/computedH 由 measureRowHeight 预写入 meta,
      //   已 clamp 到 colWidth-4mm 并按 naturalDims.aspect 推算。
      //
      // ★ PR-D.1 bug fix:userW 设了但无 lockRatio 时,旧逻辑只输出 width,让 SVG 的
      //   preserveAspectRatio="none" 自动按 viewBox 算 span 高度。在窄列(<25mm)时:
      //     - bwip-js 输出的 viewBox 是按"目标宽度"生成的固定 bar 数 + 自然 125 高(viewBox 单位)
      //     - SVG 撑满 15mm 宽后,height 自动变成 15/aspect ≈ 30mm(viewBox aspect 决定的)
      //     - 但 bwip-js 输出的 bars 是按"15mm 应有 64 viewBox 单位"组织的,故每 bar ≈ 0.234mm
      //     - 扫码枪要求 ≥0.25mm → 扫不出
      //   修复:只要 computedW/computedH 已知(QR scaleFactor / lockRatio / 一般 widthMm),
      //   就同时输出 width AND height,让 SVG 严格按自然 aspect 渲染,
      //   bars 不会被纵向拉伸变窄。
      const userW = display?.widthMm
      const userH = display?.heightMm
      const computedW = p.meta?.computedW
      const computedH = p.meta?.computedH
      const clampedW = p.meta?.clampedW
      const clampedH = p.meta?.clampedH
      let outW: number | undefined
      let outH: number | undefined
      if (clampedW !== undefined || clampedH !== undefined) {
        // ★ 固定行高 + rowSpan：引擎按合并组高度 clamp 后的尺寸优先于一切，
        //   保证合并单元格里的二维码/条码不会把行撑高
        outW = clampedW
        outH = clampedH
      } else if (userW !== undefined && userH !== undefined) {
        // 两维都设了 → 严格按用户设值(CSS max-width:100% 隐式 clamp)
        outW = userW
        outH = userH
      } else if (computedW !== undefined && computedH !== undefined) {
        // ★ PR-D.1 bug fix:computedW/computedH 已知(QR scaleFactor / widthMm+naturalDims 等路径)
        //   → 同步输出 width AND height,不论 userW/userH 是否设了
        //   覆盖旧「lockRatio=true 才输出双维」分支 —— QR scaleFactor 路径无 lockRatio 也走这
        outW = computedW
        outH = computedH
      } else if (userW !== undefined) {
        // computedH 缺失(罕见,naturalDims 缓存空 + bwip-js 同步补码失败)→ 兜底:只输出 width
        outW = userW
        outH = undefined
      } else if (userH !== undefined) {
        // 只设了 heightMm → 只输出 height
        outW = undefined
        outH = userH
      }
      // 都没设 → outW/outH undefined → 不输出 style,SVG 用 viewBox 撑满 cell
      const sizeStyle =
        outW !== undefined || outH !== undefined
          ? ` style="${[
              outW !== undefined ? `width:${mmv(outW)}` : '',
              outH !== undefined ? `height:${mmv(outH)}` : '',
            ]
              .filter(Boolean)
              .join(';')}"`
          : ''
      out.push(`<span class="op-code-seg"${sizeStyle}>${p.svg}</span>`)
      continue
    }
    // image
    const fit = p.meta?.fit ?? 'contain'
    const d = p.meta?.display
    // ★ clamp 优先（rowSpan 合并组高度限制）
    const imgW = p.meta?.clampedW ?? d?.widthMm
    const imgH = p.meta?.clampedH ?? d?.heightMm
    const style = [
      fit ? `object-fit:${fit}` : '',
      imgW ? `width:${mmv(imgW)}` : '',
      imgH ? `height:${mmv(imgH)}` : '',
    ]
      .filter(Boolean)
      .join(';')
    out.push(
      `<img class="op-image-seg"${style ? ` style="${style}"` : ''} src="${escapeHtml(p.src)}" alt="${escapeHtml(p.alt ?? '')}">`,
    )
  }
  return out.join('') || '<br>'
}

function renderRichText(node: PlacedControl, html: string): string {
  // html 已在 data-binder 中经 DOMPurify 消毒
  return `<div class="op-node op-richtext" data-id="${escapeHtml(node.id)}"${styleAttr(boxStyles(node))}>${html}</div>`
}

function renderShape(node: PlacedControl): string {
  const c = node.control
  if (c.type === 'line') {
    const line = c as LineControl
    const stroke = cssValue(line.stroke ?? '#000000')
    const sw = line.strokeWidth ?? 1
    const dash = line.strokeDashArray?.length ? 'dashed' : 'solid'
    // 协议只存外接框，宽>=高视为水平线（与 PrintLine 的 MVP 约定一致）
    const horizontal = node.height <= node.width
    const inner = horizontal
      ? `left:0;right:0;top:50%;transform:translateY(-50%);border-top:${sw}px ${dash} ${stroke}`
      : `top:0;bottom:0;left:50%;transform:translateX(-50%);border-left:${sw}px ${dash} ${stroke}`
    return (
      `<div class="op-node op-line" data-id="${escapeHtml(node.id)}"${styleAttr(boxStyles(node))}>` +
      `<span${styleAttr([inner])}></span></div>`
    )
  }

  const rect = c as RectControl
  const fill = rect.fill && rect.fill !== 'transparent' ? cssValue(rect.fill) : 'transparent'
  const sw = rect.strokeWidth ?? 1
  const isCircle = rect.shape === 'circle'

  // 圆角：优先四角独立值，其次统一 cornerRadius，最后无圆角
  let radiusStyle: string | null = null
  if (isCircle) {
    radiusStyle = 'border-radius:50%'
  } else if (
    rect.cornerRadiusTL != null ||
    rect.cornerRadiusTR != null ||
    rect.cornerRadiusBR != null ||
    rect.cornerRadiusBL != null
  ) {
    const cr = rect.cornerRadius ?? 0
    const tl = rect.cornerRadiusTL ?? cr
    const tr = rect.cornerRadiusTR ?? cr
    const br = rect.cornerRadiusBR ?? cr
    const bl = rect.cornerRadiusBL ?? cr
    radiusStyle = `border-radius:${tl}px ${tr}px ${br}px ${bl}px`
  } else if (rect.cornerRadius) {
    radiusStyle = `border-radius:${rect.cornerRadius}px`
  }

  const style = [
    ...boxStyles(node),
    `background:${fill}`,
    sw > 0 ? `border:${sw}px solid ${cssValue(rect.stroke ?? '#000000')}` : 'border:0',
    radiusStyle,
    // 虚线：画布侧走 Fabric setLineDash，导出侧用 border-style 近似
    rect.strokeDashArray?.length ? 'border-style:dashed' : null,
  ]
  return `<div class="op-node ${isCircle ? 'op-circle' : 'op-rect'}" data-id="${escapeHtml(node.id)}"${styleAttr(style)}></div>`
}

function renderPlaceholder(node: PlacedControl, label: string): string {
  return (
    `<div class="op-node op-placeholder" data-id="${escapeHtml(node.id)}"${styleAttr(boxStyles(node))}>` +
    `${escapeHtml(label)}</div>`
  )
}

function renderControl(node: PlacedControl): string {
  switch (node.content.kind) {
    case 'text':
      return renderText(node, node.content.text)
    case 'html':
      return renderRichText(node, node.content.html)
    case 'image':
      return renderImage(node, node.content.src)
    case 'svg':
      return renderCode(node, node.content.svg)
    case 'shape':
      return renderShape(node)
    case 'placeholder':
      return renderPlaceholder(node, node.content.label)
    default:
      return ''
  }
}

/* -------------------------------- 表格 -------------------------------- */

const ROW_CLASS: Record<RenderRow['kind'], string> = {
  header: 'is-header',
  data: 'is-data',
  group: 'is-group',
  subtotal: 'is-subtotal',
  summary: 'is-summary',
  static: 'is-static',
  blank: 'is-blank',
}

/**
 * tr inline style：固定行高模式压缩到 naturalH 以下时，
 * 追加 CSS 变量下发缩放后的字号/行高/内边距（td 经自定义属性继承拿到），
 * 否则只输出高度。row.height ≥ NATURAL_H 时零输出（= 旧行为，向后兼容）。
 */
function rowStyleAttr(row: RenderRow): string {
  if (row.height < NATURAL_H) {
    const c = compactCellStyle(row.height)
    return (
      `height:${mmv(row.height)};` +
      `--op-cell-font:${c.fontPt}pt;` +
      `--op-cell-lh:${c.lineHeight};` +
      `--op-cell-pad-y:${mmv(c.padY)};` +
      `--op-cell-pad-x:${mmv(c.padX)}`
    )
  }
  return `height:${mmv(row.height)}`
}

/**
 * 输出单元格完整样式。
 * 只写**显式设置过**的属性，其余交给 `tableCss()` 的类规则兜底 —— 设计期 overlay
 * （table-design-render.ts）走的是同一套取舍，两端因此像素级一致。
 *
 * @param shrinkSingleLine 固定行高 + textOverflow='shrink'：引擎已按「单行放下」
 *   缩小字号，这里用 white-space:pre 强制不自动折行（超宽部分由 td overflow:hidden
 *   水平裁切），避免浏览器字体度量差异导致折行把行撑高。
 */
function renderRow(
  row: RenderRow,
  striped: boolean,
  shrinkSingleLine = false,
  rowIndex = 0,
  totalRows = 1,
  edgeRight?: boolean[],
): string {
  const cls = [ROW_CLASS[row.kind]]
  if (striped && row.kind === 'data' && (row.dataIndex ?? 0) % 2 === 1) cls.push('is-striped')

  const cells = row.cells
    .map((cell, cellIdx) => ({ cell, cellIdx }))
    // vMerge：consumed=true 的 cell 不输出 <td>（上方锚行 rowspan 已"吞掉"该格位）
    // 同行其他列照常输出 —— vMerge 仅合并指定列，其他列每行独立显示
    .filter(({ cell }) => !cell.consumed)
    .map(({ cell, cellIdx }) => {
      const style = [
        `text-align:${cell.align ?? 'left'}`,
        cell.background ? `background-color:${cssValue(cell.background)}` : null,
        cell.bold !== undefined ? `font-weight:${cell.bold ? 'bold' : 'normal'}` : null,
        cell.fontSize ? `font-size:${cell.fontSize}pt` : null,
        cell.fontFamily ? `font-family:${cssValue(cell.fontFamily)}` : null,
        cell.italic !== undefined ? `font-style:${cell.italic ? 'italic' : 'normal'}` : null,
        cell.underline !== undefined
          ? `text-decoration:${cell.underline ? 'underline' : 'none'}`
          : null,
        cell.color ? `color:${cssValue(cell.color)}` : null,
        cell.valign ? `vertical-align:${cell.valign}` : null,
        cell.diagonal ? diagonalBackground(cell.diagonal) : null,
        shrinkSingleLine && cell.textOverflow === 'shrink' ? 'white-space:pre' : null,
      ]
      const span = cell.colSpan && cell.colSpan > 1 ? ` colspan="${cell.colSpan}"` : ''
      const rspan = cell.rowSpan && cell.rowSpan > 1 ? ` rowspan="${cell.rowSpan}"` : ''
      // ★ 合并组延伸到本表末行：锚点 td 不在 tr:last-child 里，需由该 class 补下边框。
      //   合并组在表中间结束时不加（下一行同列 td 的 border-top 已画出唯一一条线，
      //   再加 border-bottom 会贴成 0.4mm 双线 —— 用户反馈的"合并处粗黑边"）。
      const tdCls: string[] = []
      if (cell.rowSpan && cell.rowSpan > 1 && rowIndex + cell.rowSpan >= totalRows) {
        tdCls.push('is-rowspan-end')
      }
      // ★ 只有真正压到表格右边缘的格才补右边框（替代 td:last-child，
      //   避免 rowspan 覆盖行的内部末格与锚点左边框叠成 0.4mm 粗线）
      if (edgeRight?.[cellIdx]) tdCls.push('is-edge-right')
      const clsAttr = tdCls.length ? ` class="${tdCls.join(' ')}"` : ''
      return `<td${span}${rspan}${clsAttr}${styleAttr(style)}>${renderCellInner(cell, row.height)}</td>`
    })
    .join('')

  return `<tr class="${cls.join(' ')}" style="${escapeHtml(rowStyleAttr(row))}">${cells}</tr>`
}

/**
 * 每行每格是否"真正压到表格右边缘"（is-edge-right）。
 *
 * 不能用 CSS `td:last-child`：右侧列被 rowspan 覆盖时，被覆盖行的 DOM 末格落在
 * 表格内部（该列被上方合并锚点占住），给它画 border-right 会与锚点的 border-left
 * 在 separate 边框模型下贴成 0.4mm 粗线（用户反馈的"合并处粗黑边"）。
 *
 * 复刻浏览器表格布局：rowspan 占位（carry）+ consumed 跳过 + colSpan 跨列，
 * 逐格推进列号；只有"本格跨到最后一列"才输出 true。
 */
function computeEdgeRight(allRows: RenderRow[], colCount: number): boolean[][] {
  const out: boolean[][] = []
  const carry = new Array<number>(colCount).fill(0)
  for (let r = 0; r < allRows.length; r++) {
    const row = allRows[r]!
    const flags: boolean[] = []
    let col = 0
    for (const cell of row.cells) {
      // consumed：该列被上方 vMerge 锚点占住，本行不输出 td，也不推进列号
      if (cell.consumed) {
        flags.push(false)
        continue
      }
      while (col < colCount && (carry[col] ?? 0) > 0) col++
      const span = Math.min(
        Math.max(1, Math.floor(cell.colSpan ?? 1)),
        Math.max(1, colCount - col),
      )
      const rowSpan = Math.min(
        Math.max(1, Math.floor(cell.rowSpan ?? 1)),
        Math.max(1, allRows.length - r),
      )
      flags.push(col + span >= colCount)
      for (let k = 0; k < span; k++) {
        if (col + k < colCount) carry[col + k] = Math.max(carry[col + k] ?? 0, rowSpan)
      }
      col += span
    }
    for (let c = 0; c < colCount; c++) if ((carry[c] ?? 0) > 0) carry[c]!--
    out.push(flags)
  }
  return out
}

function renderTable(node: PlacedTable): string {
  const opts = node.control.options ?? {}
  const borders = opts.borders ?? 'all'
  const striped = opts.striped ?? false
  const va = opts.verticalAlign ?? 'middle'
  const tableStyle = opts.tableStyle ?? 'none'
  const shrinkSingleLine = (opts.rowHeightMode ?? 'auto') === 'fixed'

  const cols = node.columnWidths
    .map((w) => `<col style="width:${mmv(w)}">`)
    .join('')

  const body: string[] = []
  const allRows = [...node.headerRows, ...node.rows, ...node.footerRows]
  const totalRows = allRows.length
  const edgeRight = computeEdgeRight(allRows, node.columnWidths.length)
  let rowIndex = 0
  for (const row of node.headerRows) {
    body.push(renderRow(row, false, shrinkSingleLine, rowIndex, totalRows, edgeRight[rowIndex++]))
  }
  for (const row of node.rows) {
    body.push(renderRow(row, striped, shrinkSingleLine, rowIndex, totalRows, edgeRight[rowIndex++]))
  }
  for (const row of node.footerRows) {
    body.push(renderRow(row, false, shrinkSingleLine, rowIndex, totalRows, edgeRight[rowIndex++]))
  }

  const style = [
    `left:${mmv(node.left)}`,
    `top:${mmv(node.top)}`,
    `width:${mmv(node.width)}`,
  ]

  return (
    `<table class="op-node op-table b-${borders} va-${va} ts-${tableStyle}" data-id="${escapeHtml(node.id)}"` +
    `${styleAttr(style)}><colgroup>${cols}</colgroup><tbody>${body.join('')}</tbody></table>`
  )
}

function renderNode(node: PlacedNode): string {
  return node.kind === 'table' ? renderTable(node) : renderControl(node)
}

/* --------------------------------- 页 --------------------------------- */

function renderGridLines(lines: GridLine[]): string {
  if (lines.length === 0) return ''
  const cells = lines
    .map((l) => {
      const border = l.solid ? '1px solid rgba(37,99,235,0.55)' : '1px dashed rgba(37,99,235,0.5)'
      const style = [
        `left:${mmv(l.left)}`,
        `top:${mmv(l.top)}`,
        `width:${mmv(l.width)}`,
        `height:${mmv(l.height)}`,
        `border:${border}`,
        'box-sizing:border-box',
        'pointer-events:none',
      ]
      return `<div class="op-gridline"${styleAttr(style)}></div>`
    })
    .join('')
  return `<div class="op-gridlines">${cells}</div>`
}

function renderSection(cls: string, nodes: PlacedNode[]): string {
  if (nodes.length === 0) return `<div class="op-section ${cls}"></div>`
  return `<div class="op-section ${cls}">${nodes.map(renderNode).join('')}</div>`
}

/**
 * 生成水印装饰层 HTML。
 * - 居中单个：flex 居中 + 绝对定位旋转 span
 * - 全页平铺：用单个旋转水印瓦片生成的 SVG 作 background-image（repeat）
 * 文本已 escape，颜色经 cssValue 消毒。
 */
function renderWatermark(wm: WatermarkConfig): string {
  if (!wm.enabled) return ''
  const color = cssValue(wm.color) || '#cccccc'
  const size = Math.max(1, wm.fontSize)
  const rot = Number.isFinite(wm.rotation) ? wm.rotation : 0
  const text = escapeHtml(wm.text || '')

  if (!wm.tile) {
    const span = `<span style="transform:translate(-50%,-50%) rotate(${rot}deg);color:${color};font-size:${mmv(size)};font-family:${TEXT_DEFAULT_FONT_FAMILY};font-weight:bold;opacity:0.9">${text}</span>`
    return `<div class="op-watermark op-wm-single">${span}</div>`
  }

  // 平铺：瓦片尺寸（mm）随字号放大，瓦片内绘制旋转文本
  const spacingMm = Math.max(size * 2.6, 14)
  const tilePx = Math.max(1, Math.ceil(spacingMm * (MM_TO_PX)))
  const fontSizePx = Math.max(1, size) * MM_TO_PX
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${tilePx}" height="${tilePx}">` +
    `<text x="50%" y="50%" fill="${color}" font-size="${fontSizePx}" font-family='${TEXT_DEFAULT_FONT_FAMILY}' ` +
    `font-weight="bold" text-anchor="middle" dominant-baseline="middle" ` +
    `transform="rotate(${rot} ${tilePx / 2} ${tilePx / 2})">${escapeHtml(wm.text || '')}</text>` +
    `</svg>`
  const uri = `data:image/svg+xml,${encodeURIComponent(svg)}`
  const style = `background-image:url('${uri}');background-repeat:repeat;background-size:${mmv(spacingMm)} ${mmv(spacingMm)};`
  return `<div class="op-watermark op-wm-tile" style="${style}"></div>`
}

export function renderPage(page: LayoutPage, watermark?: WatermarkConfig | null): string {
  const wm = watermark ? renderWatermark(watermark) : ''
  // Word 式布局：页眉/页脚是 .op-page 的直接子元素（在上下边距内），
  // 正文独占 .op-content（在上下边距之间）。
  return (
    `<div class="op-page-wrap"><div class="op-page" data-page="${page.pageNo}">` +
    wm +
    renderSection('op-header', page.header) +
    `<div class="op-content">` +
    renderSection('op-body', page.body) +
    (page.gridLines ? renderGridLines(page.gridLines) : '') +
    `</div>` +
    renderSection('op-footer', page.footer) +
    `</div></div>`
  )
}

/* ------------------------------- 文档装配 ------------------------------ */

export interface RenderHtmlOptions extends CssOptions {
  /** 生成完整 HTML 文档（含 head/style）；false 时只返回 `.op-doc` 片段 */
  fullDocument?: boolean
  /** 文档标题（打印时可能作为默认文件名） */
  title?: string
  /** 打印后自动关闭窗口（无头/新窗口打印场景用） */
  autoPrint?: boolean
}

/** 只输出内容片段（宿主页面自行注入样式时用） */
export function renderFragment(result: LayoutResult, watermark?: WatermarkConfig | null): string {
  return `<div class="op-doc">${result.pages.map((p) => renderPage(p, watermark)).join('')}</div>`
}

/** 输出完整可独立打开 / 打印的 HTML 文档 */
export function renderHtml(result: LayoutResult, options: RenderHtmlOptions = {}): string {
  const css = generateCss(result.metrics, options)
  const fragment = renderFragment(result, options.pageDecoration?.watermark)

  if (options.fullDocument === false) return fragment

  const autoPrint = options.autoPrint
    ? '<script>window.addEventListener("load",function(){window.focus();window.print()})</script>'
    : ''

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(options.title ?? 'OpenPrint')}</title>
<style>${css}</style>
</head>
<body>
${fragment}
${autoPrint}
</body>
</html>`
}

/** 供预览面板单独取样式用（iframe 里换缩放不必重算 HTML） */
export function renderStyle(result: LayoutResult, options: CssOptions = {}): string {
  return generateCss(result.metrics, options)
}
