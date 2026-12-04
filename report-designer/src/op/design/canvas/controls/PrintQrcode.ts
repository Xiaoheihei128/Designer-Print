/**
 * PrintQrcode —— 二维码控件（§5.7，qrcode 库离屏渲染）
 *
 * ★ PR-D:用户调尺寸字段 —— 二维码 改用「倍率」(scaleFactor),基准 1× = 30mm。
 *   regenerate 用 effectiveQrSizeMm() 把 display.scaleFactor → 实际 mm,
 *   QRCode.toCanvas 按目标 mm 渲染,canvas 几何精确跟随 display。
 */
import { FabricImage } from 'fabric'
import QRCode from 'qrcode'
import type { QrcodeControl, Segment, SegmentDisplayOpts } from '@op/types/control'
import { effectiveQrSizeMm, QR_TEXT_STRIP_RATIO } from '@op/core/layout-engine/qr-scale'
import { mm, readBaseGeometry, type IPrintObject } from './PrintObject'

export class PrintQrcode extends FabricImage implements IPrintObject {
  controlId: string
  controlType = 'qrcode' as const
  zoneId?: string
  printable = true
  visibleIf?: string
  controlName?: string

  binding?: string
  textValue?: string
  exprValue?: string
  /** v2 segments 模式：与 ContentValueEditor 文本一致 */
  segments?: Segment[]
  contentType?: 'fixed' | 'variable' | 'expression'
  errorLevel: 'L' | 'M' | 'Q' | 'H' = 'M'
  /** ★ 是否在二维码下方显示文本（与条码数字开关语义一致，默认 false） */
  showText = false
  /** ★ PR-D:用户调尺寸字段(QR 专属 scaleFactor) */
  display?: SegmentDisplayOpts
  /**
   * ★ PR-D.1 bug fix:用户未设 display.scaleFactor/widthMm 时,regenerate 兜底用的
   *   原始控件几何(mm)。setElement(canvas) 会把 this.width 重置为 canvas 自然像素宽,
   *   mm(this.width || 30) 返回 ~canvas px 而非用户原始 mm → 设计画布变小。
   */
  baseWidthMm: number

  constructor(control: QrcodeControl) {
    super(document.createElement('canvas'), {
      left: mm(control.left),
      top: mm(control.top),
      angle: control.angle ?? 0,
      lockMovementX: control.locked,
      lockMovementY: control.locked,
    })
    this.controlId = control.id
    this.contentType = control.contentType
    this.binding = control.binding
    this.textValue = control.value
    this.exprValue = control.expression
    this.segments = control.segments
    this.errorLevel = control.errorLevel ?? 'M'
    this.showText = control.showText === true
    this.printable = control.printable ?? true
    this.visibleIf = control.visibleIf
    this.controlName = control.name
    // ★ PR-D:display 持久化
    this.display = control.display
    // ★ PR-D.1 bug fix:缓存原始控件几何(mm),regenerate 兜底用
    this.baseWidthMm = control.width
    this.set({ width: mm(control.width), height: mm(control.height) })
    void this.regenerate()
  }

  /** 设计期占位文本：v2 segments 模式优先（拼接 segments），老模板走 contentType 启发式 */
  private displayValue(): string | undefined {
    // ★ v2 segments 模式优先：有 segments 即按 segmentsToDisplayValue 拼接
    if (this.segments && this.segments.length) {
      return segmentsToDisplayValue(this.segments)
    }
    const m = this.contentType
    if (m === 'expression') return this.exprValue
    if (m === 'variable') return this.binding ? `{{${this.binding}}}` : undefined
    if (m === 'fixed') return this.textValue
    return this.textValue ?? (this.binding ? `{{${this.binding}}}` : undefined)
  }

  async regenerate(): Promise<void> {
    // 目标显示尺寸(mm) —— ★ PR-D:display.scaleFactor 优先,未设时退化到 baseWidthMm
    //   ★ PR-D.1 bug fix:不用 mm(this.width || 30) —— setElement(canvas) 后 this.width
    //   被重置为 canvas 自然像素宽,返回 ~canvas px 而非用户原始 mm → 设计画布变小。
    const sizeMM = effectiveQrSizeMm(this.display) ?? this.baseWidthMm
    // mm → px @ 96dpi (设计画布分辨率)
    const targetPx = mm(sizeMM)
    const text = this.displayValue() ?? 'https://open-print.dev'
    try {
      const qrCanvas = document.createElement('canvas')
      // 2x 渲染保证缩放清晰(scaleFactor > 2 时 canvas 已 > 60mm,实际栅格更精细)
      await QRCode.toCanvas(qrCanvas, text, {
        width: Math.ceil(targetPx * 2),
        margin: 1,
        errorCorrectionLevel: this.errorLevel,
      })
      // ★ showText：在二维码下方合成一行文本，canvas 高度 = 宽 × 1.2，
      //   与引擎 naturalDims / SVG 合成比例一致，保证画布→打印比例一致
      let canvas = qrCanvas
      if (this.showText && text) {
        const strip = Math.round(qrCanvas.height * QR_TEXT_STRIP_RATIO)
        canvas = document.createElement('canvas')
        canvas.width = qrCanvas.width
        canvas.height = qrCanvas.height + strip
        const ctx = canvas.getContext('2d')
        if (ctx) {
          ctx.fillStyle = '#ffffff'
          ctx.fillRect(0, 0, canvas.width, canvas.height)
          ctx.drawImage(qrCanvas, 0, 0)
          ctx.fillStyle = '#000000'
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          let fontPx = Math.max(4, strip * 0.72)
          ctx.font = `${fontPx}px Arial, Helvetica, sans-serif`
          const measured = ctx.measureText(text).width
          if (measured > canvas.width * 0.92) {
            fontPx = Math.max(4, fontPx * ((canvas.width * 0.92) / measured))
            ctx.font = `${fontPx}px Arial, Helvetica, sans-serif`
          }
          ctx.fillText(text, canvas.width / 2, qrCanvas.height + strip / 2)
        }
      }
      this.setElement(canvas)
      // 等比缩放（meet 居中）填满控件框：二维码模块与人眼可读内容保持宽高比，
      // 避免拉宽/拉高时变形（变形二维码可能无法扫描）。与预览端 svg meet 行为一致。
      const natW = canvas.width || 1
      const natH = canvas.height || 1
      const s = Math.min(targetPx / natW, targetPx / natH)
      this.set({ scaleX: s, scaleY: s })
    } catch {
      // 内容过长等异常：保持空白占位
    }
    this.setCoords()
    this.canvas?.requestRenderAll()
  }

  toControl(): QrcodeControl {
    return {
      ...readBaseGeometry(this),
      type: 'qrcode',
      contentType: this.contentType,
      binding: this.binding,
      value: this.textValue,
      expression: this.exprValue,
      segments: this.segments,
      errorLevel: this.errorLevel,
      showText: this.showText,
      printable: this.printable,
      visibleIf: this.visibleIf,
      name: this.controlName,
      // ★ PR-D:display 写回,确保 panel 改的尺寸不丢
      display: this.display,
    }
  }

  applyControlProps(control: QrcodeControl): void {
    this.contentType = control.contentType
    this.binding = control.binding
    this.textValue = control.value
    this.exprValue = control.expression
    this.segments = control.segments
    this.errorLevel = control.errorLevel ?? 'M'
    this.showText = control.showText === true
    this.printable = control.printable ?? true
    this.visibleIf = control.visibleIf
    this.controlName = control.name
    // ★ PR-D:display 持久化,后续 regenerate 按它决定渲染尺寸
    this.display = control.display
    // ★ PR-D.1 bug fix:同步刷新 baseWidthMm(applyControlProps 时 geometry 可能变了)
    this.baseWidthMm = control.width
    this.set({
      lockMovementX: control.locked,
      lockMovementY: control.locked,
      scaleX: 1,
      scaleY: 1,
      width: mm(control.width),
      height: mm(control.height),
    })
    void this.regenerate()
  }
}

/** segments → 文本（与 ContentValueEditor.segmentsToText 逻辑一致 —— field/expr 都包 {{ }}） */
function segmentsToDisplayValue(segments: Segment[]): string {
  return segments
    .map((s) => {
      if (s.kind === 'text') return s.value
      if (s.kind === 'field') return `{{${s.path}}}`
      return `{{${s.src}}}`
    })
    .join('')
}
