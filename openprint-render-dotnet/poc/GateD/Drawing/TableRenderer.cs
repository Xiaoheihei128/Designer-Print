using System.Text.Json;
using SkiaSharp;

namespace GateD;

/// <summary>
/// 表格绘制 —— 逐行移植 native-renderer/src/render/table.ts。
///
/// 按 HTML 表格语义还原 rowSpan / colSpan / consumed；五种边框模式；
/// 行高低于 NATURAL_H 时套 compactCellStyle（与测量同一套压缩参数）。
/// </summary>
public sealed class TableRenderer
{
    public const double BorderMm = 0.2;
    private const double CellPaddingY = 1.2;
    private const double DefaultCellPadding = 2;
    private const double TableFontSize = 9;
    private const double DefaultLineHeight = 1.35;
    private const double TableFontSizePtForCompact = 9;
    private const double LineHeightFactorForCompact = 1.35;
    /// <summary>ptToMm(9) * 1.35 + 2*1.2 + 2*0.2，与 table-cells.ts NATURAL_H 一致。</summary>
    public const double NaturalH =
        TableFontSizePtForCompact * (25.4 / 72.0) * LineHeightFactorForCompact + 2 * CellPaddingY + 2 * BorderMm;

    public const string DefaultFontFamily =
        "\"Microsoft YaHei\", \"PingFang SC\", \"Hiragino Sans GB\", \"Source Han Sans SC\", sans-serif";

    private const string BorderColor = "#333333";
    private const string TextColor = "#1f2329";
    private const string HeaderBg = "#F5F7FA";
    private const string StripeBg = "#DCE6F4";
    private const string ZebraBlueBg = "#C2D4EE";
    private const string ZebraGrayBg = "#E4E7EB";
    private const string BandedBg = "#EEF2F8";
    private const string HeaderGreen = "#1F9D57";
    private const string HeaderDark = "#2F54EB";
    private const string ThreeSegmentSummaryBg = "#EBF2FF";

    private readonly FontRegistry _fonts;
    private readonly TextRenderer _text;
    private readonly ImageRenderer _images;
    private readonly ControlRenderer _controls;

    public TableRenderer(FontRegistry fonts, TextRenderer text, ImageRenderer images, ControlRenderer controls)
    {
        _fonts = fonts;
        _text = text;
        _images = images;
        _controls = controls;
    }

    private sealed class PlacedCell
    {
        public required RenderCellDto Cell { get; init; }
        public required RenderRowDto Row { get; init; }
        public required int RowIndex { get; init; }
        public required int Col { get; init; }
        public required int Span { get; init; }
        public required int RowSpan { get; init; }
        public required (double X, double Y, double W, double H) Rect { get; init; }
    }

    private sealed class StyleCtx
    {
        public required string TableStyle { get; init; }
        public required bool Striped { get; init; }
        public required int TbodyIndex { get; init; }
    }

    private readonly record struct CompactStyle(double FontPt, double LineHeight, double PadY, double PadX);

    private static CompactStyle CompactCellStyle(double rowHeightMm)
    {
        const double f = TableFontSizePtForCompact;
        const double lh = LineHeightFactorForCompact;
        const double padY = CellPaddingY;
        const double padX = DefaultCellPadding;
        const double border = BorderMm;
        var naturalContent = f * (25.4 / 72.0) * lh + 2 * padY;
        var target = Math.Max(0, rowHeightMm - 2 * border);
        if (target >= naturalContent)
        {
            return new CompactStyle(f, lh, padY, padX);
        }
        var k = target / naturalContent;
        var compactLh = Math.Max(1.0, lh * k);
        var k2 = target / (f * (25.4 / 72.0) * compactLh + 2 * padY);
        return new CompactStyle(f * k2, compactLh, padY * k2, padX * k2);
    }

    public void Draw(SKCanvas canvas, PlacedNodeDto table, double pxPerMm)
    {
        var options = JsonHelpers.Obj(table.Control, "options");
        var borders = JsonHelpers.Str(options, "borders") ?? "all";
        var tableStyle = JsonHelpers.Str(options, "tableStyle") ?? "none";
        var striped = JsonHelpers.Bool(options, "striped") ?? false;
        var rowHeightMode = JsonHelpers.Str(options, "rowHeightMode") ?? "auto";
        var allRows = new List<RenderRowDto>();
        allRows.AddRange(table.HeaderRows ?? []);
        allRows.AddRange(table.Rows ?? []);
        allRows.AddRange(table.FooterRows ?? []);
        var rowHeights = allRows.Select(r => r.Height).ToArray();
        var totalH = rowHeights.Sum();
        var tableRect = (X: table.Left, Y: table.Top, W: table.Width, H: totalH);

        var placed = PlaceTableCells(table, rowHeights);

        // 底色
        foreach (var p in placed)
        {
            var ctx = new StyleCtx
            {
                TableStyle = tableStyle,
                Striped = striped,
                TbodyIndex = p.RowIndex + 1,
            };
            var bg = CellBackground(ctx, p.Row, p.Cell, p.Col);
            if (bg is { } color)
            {
                using var paint = new SKPaint { Color = color, Style = SKPaintStyle.Fill, IsAntialias = true };
                canvas.DrawRect(RectMm(p.Rect, pxPerMm), paint);
            }
        }

        var defaultVAlign = JsonHelpers.Str(options, "verticalAlign") ?? "middle";
        foreach (var p in placed)
        {
            var ctx = new StyleCtx
            {
                TableStyle = tableStyle,
                Striped = striped,
                TbodyIndex = p.RowIndex + 1,
            };
            var compact = p.Row.Height < NaturalH ? CompactCellStyle(p.Row.Height) : (CompactStyle?)null;
            var colDef = table.Columns is { } cols && p.Col < cols.Count ? cols[p.Col] : null;
            var padX = compact?.PadX ?? colDef?.CellPadding ?? DefaultCellPadding;
            var padY = compact?.PadY ?? CellPaddingY;
            var fontPt = p.Cell.FontSize ?? (compact?.FontPt ?? TableFontSize);
            var lh = compact?.LineHeight ?? DefaultLineHeight;
            var bold = p.Cell.Bold ?? RowBold(ctx, p.Row);

            var textW = Math.Max(0.1, p.Rect.W - padX * 2);
            // ★ 固定行高 + textOverflow='shrink'：与 HTML 端 white-space:pre 对齐 —— 单行不折行，
            //   引擎已按「单行放下」缩小字号；超出单元格宽度由下方 clip 矩形水平裁切。
            var shrinkSingleLine = rowHeightMode == "fixed" && p.Cell.TextOverflow == "shrink";
            var layout = _fonts.Layout(
                p.Cell.Text ?? "",
                fontPt,
                p.Cell.FontFamily ?? DefaultFontFamily,
                bold,
                lh,
                0,
                textW,
                wrap: !shrinkSingleLine);
            var cellColor = p.Cell.Color is { Length: > 0 } c ? c : RowTextColor(ctx, p.Row);
            // textOverflow='clip'：与 HTML wrapCellClip 一致 —— 内容从内容盒顶部开始，
            // 在「行高 − padding − 上下边框」处裁切（clamp 到合并组高），不撑行、不做垂直居中。
            var isClip = p.Cell.TextOverflow == "clip";
            var clipH = p.Cell.ClipHeightMm is { } ch && ch > 0 ? Math.Min(ch, p.Rect.H) : p.Rect.H;
            var clipBox = isClip
                ? (X: p.Rect.X + padX, Y: p.Rect.Y + padY, W: textW, H: Math.Max(0.1, clipH - padY * 2 - BorderMm * 2))
                : (X: p.Rect.X, Y: p.Rect.Y, W: p.Rect.W, H: p.Rect.H);
            _text.DrawLines(
                canvas,
                layout.Lines,
                p.Rect.X + padX,
                p.Rect.Y + padY,
                textW,
                Math.Max(0.1, p.Rect.H - padY * 2),
                new DrawTextOptions
                {
                    FontPt = fontPt,
                    LineHeight = lh,
                    Bold = bold,
                    Italic = p.Cell.Italic ?? false,
                    Family = p.Cell.FontFamily ?? DefaultFontFamily,
                    Color = CssColor.Parse(cellColor, SKColors.Black),
                    Align = p.Cell.Align ?? "left",
                    Underline = p.Cell.Underline ?? false,
                    Clip = clipBox,
                },
                isClip ? "top" : p.Cell.Valign ?? defaultVAlign,
                pxPerMm);

            // 段级 svg / image：文本块下方垂直堆叠
            var hasVisual = (p.Cell.Parts ?? []).Any(x => x.Kind != "text");
            if (hasVisual)
            {
                // 空文本单元格（如整格条码/二维码）不得保留一行文本高度：
                // layoutText("") 返回 1 个空行，若照常叠加会把 60×6mm 条码压到 ~0.4mm。
                var textH = string.IsNullOrWhiteSpace(p.Cell.Text)
                    ? 0
                    : layout.Lines.Count * fontPt * (25.4 / 72.0) * lh;
                // clip 单元格的段级 svg/image 同样受裁切容器限制（HTML .op-cell-clip overflow:hidden）
                var clipBottom = isClip ? p.Rect.Y + clipH - padY - BorderMm * 2 : (double?)null;
                RenderCellVisuals(canvas, p.Cell, p.Rect, padX, padY, p.Rect.Y + padY + textH, pxPerMm, clipBottom);
            }

            // 斜线
            if (p.Cell.Diagonal is { Length: > 0 } diag && diag != "none")
            {
                using var paint = new SKPaint
                {
                    Style = SKPaintStyle.Stroke,
                    Color = CssColor.Parse(BorderColor, SKColors.DarkGray),
                    StrokeWidth = (float)(BorderMm * pxPerMm),
                    IsAntialias = true,
                };
                using var path = new SKPath();
                if (diag == "down")
                {
                    path.MoveTo((float)(p.Rect.X * pxPerMm), (float)(p.Rect.Y * pxPerMm));
                    path.LineTo((float)((p.Rect.X + p.Rect.W) * pxPerMm), (float)((p.Rect.Y + p.Rect.H) * pxPerMm));
                }
                else
                {
                    path.MoveTo((float)(p.Rect.X * pxPerMm), (float)((p.Rect.Y + p.Rect.H) * pxPerMm));
                    path.LineTo((float)((p.Rect.X + p.Rect.W) * pxPerMm), (float)(p.Rect.Y * pxPerMm));
                }
                canvas.DrawPath(path, paint);
            }

            // 单元格边框（按模式）
            var isLastRow = p.RowIndex == allRows.Count - 1;
            if (borders == "all")
            {
                StrokeBorderRect(canvas, p.Rect, "all", pxPerMm);
            }
            else if (borders == "horizontal")
            {
                StrokeBorderRect(canvas, p.Rect, "top", pxPerMm);
                // ★ 与 report-designer is-rowspan-end 语义一致：合并组在表中间结束时，
                //   锚点下边框会与下一行同列 td 的 border-top 贴成 0.4mm 粗线，故只在触底时补。
                var spanReachesBottom = p.RowSpan > 1 && p.RowIndex + p.RowSpan >= allRows.Count;
                if (isLastRow || spanReachesBottom) StrokeBorderRect(canvas, p.Rect, "bottom", pxPerMm);
            }
        }

        if (borders == "outline") StrokeBorderRect(canvas, tableRect, "outline", pxPerMm);
        if (borders == "three-line")
        {
            StrokeBorderRect(canvas, tableRect, "top", pxPerMm);
            StrokeBorderRect(canvas, tableRect, "bottom", pxPerMm);
            var headerH = (table.HeaderRows ?? []).Sum(r => r.Height);
            if (headerH > 0)
            {
                using var paint = new SKPaint { Color = CssColor.Parse(BorderColor, SKColors.DarkGray), IsAntialias = true };
                canvas.DrawRect(
                    new SKRect(
                        (float)(table.Left * pxPerMm),
                        (float)((table.Top + headerH - BorderMm) * pxPerMm),
                        (float)((table.Left + table.Width) * pxPerMm),
                        (float)((table.Top + headerH) * pxPerMm)),
                    paint);
            }
        }
    }

    private static List<PlacedCell> PlaceTableCells(PlacedNodeDto table, double[] rowHeights)
    {
        var widths = table.ColumnWidths ?? [];
        var n = widths.Count;
        var colX = new double[n];
        var acc = 0.0;
        for (var i = 0; i < n; i++)
        {
            colX[i] = acc;
            acc += widths[i];
        }
        var rowY = new double[rowHeights.Length];
        var y = 0.0;
        for (var i = 0; i < rowHeights.Length; i++)
        {
            rowY[i] = y;
            y += rowHeights[i];
        }

        var outList = new List<PlacedCell>();
        var carry = new int[n];
        var allRows = new List<RenderRowDto>();
        allRows.AddRange(table.HeaderRows ?? []);
        allRows.AddRange(table.Rows ?? []);
        allRows.AddRange(table.FooterRows ?? []);

        for (var r = 0; r < allRows.Count; r++)
        {
            var row = allRows[r];
            var col = 0;
            foreach (var cell in row.Cells)
            {
                if (cell.Consumed == true) continue;
                while (col < n && carry[col] > 0) col++;
                if (col >= n) break;
                var span = Math.Min(Math.Max(1, cell.ColSpan ?? 1), n - col);
                var rowSpan = Math.Min(Math.Max(1, cell.RowSpan ?? 1), allRows.Count - r);
                var h = 0.0;
                for (var k = 0; k < rowSpan; k++) h += r + k < rowHeights.Length ? rowHeights[r + k] : 0;
                var x = table.Left + (col < colX.Length ? colX[col] : 0);
                var w = 0.0;
                for (var k = 0; k < span; k++) w += col + k < widths.Count ? widths[col + k] : 0;
                outList.Add(new PlacedCell
                {
                    Cell = cell,
                    Row = row,
                    RowIndex = r,
                    Col = col,
                    Span = span,
                    RowSpan = rowSpan,
                    Rect = (x, table.Top + (r < rowY.Length ? rowY[r] : 0), w, h),
                });
                for (var k = 0; k < span; k++) carry[col + k] = Math.Max(carry[col + k], rowSpan);
                col += span;
            }
            for (var c = 0; c < n; c++) if (carry[c] > 0) carry[c]--;
        }
        return outList;
    }

    private static void StrokeBorderRect(
        SKCanvas canvas,
        (double X, double Y, double W, double H) r,
        string mode,
        double pxPerMm)
    {
        if (mode == "none") return;
        using var paint = new SKPaint
        {
            Color = CssColor.Parse(BorderColor, SKColors.DarkGray),
            Style = SKPaintStyle.Fill,
            IsAntialias = true,
        };
        var t = BorderMm;
        if (mode is "all" or "outline" or "three-line" or "horizontal" or "top")
        {
            canvas.DrawRect(
                new SKRect((float)(r.X * pxPerMm), (float)(r.Y * pxPerMm), (float)((r.X + r.W) * pxPerMm), (float)((r.Y + t) * pxPerMm)),
                paint);
        }
        if (mode is "all" or "outline" or "bottom" or "three-line")
        {
            canvas.DrawRect(
                new SKRect((float)(r.X * pxPerMm), (float)((r.Y + r.H - t) * pxPerMm), (float)((r.X + r.W) * pxPerMm), (float)((r.Y + r.H) * pxPerMm)),
                paint);
        }
        if (mode is "all" or "outline")
        {
            canvas.DrawRect(
                new SKRect((float)(r.X * pxPerMm), (float)(r.Y * pxPerMm), (float)((r.X + t) * pxPerMm), (float)((r.Y + r.H) * pxPerMm)),
                paint);
            canvas.DrawRect(
                new SKRect((float)((r.X + r.W - t) * pxPerMm), (float)(r.Y * pxPerMm), (float)((r.X + r.W) * pxPerMm), (float)((r.Y + r.H) * pxPerMm)),
                paint);
        }
    }

    private static SKColor? RowBackground(StyleCtx t, RenderRowDto row)
    {
        string? hex = null;
        if (row.Kind == "header")
        {
            hex = t.TableStyle switch
            {
                "header-dark" => HeaderDark,
                "header-green" => HeaderGreen,
                "header" or "zebra" or "zebra-blue" or "zebra-gray" or "timetable" or "three-segment" => HeaderBg,
                _ => null,
            };
        }
        else if (row.Kind == "group") hex = HeaderBg;
        else if (t.TableStyle == "three-segment" && row.Kind is "subtotal" or "summary") hex = ThreeSegmentSummaryBg;
        else if (t.Striped && row.Kind == "data" && (row.DataIndex ?? 0) % 2 == 1) hex = StripeBg;
        else if (row.Kind == "data")
        {
            var even = t.TbodyIndex % 2 == 0;
            if (t.TableStyle == "zebra" && even) hex = StripeBg;
            else if (t.TableStyle == "zebra-blue" && even) hex = ZebraBlueBg;
            else if (t.TableStyle == "zebra-gray" && even) hex = ZebraGrayBg;
        }
        return hex is null ? null : CssColor.Parse(hex, SKColors.Transparent);
    }

    private static bool RowBold(StyleCtx t, RenderRowDto row) =>
        row.Kind is "header" or "group" or "subtotal" or "summary";

    private static string RowTextColor(StyleCtx t, RenderRowDto row) =>
        row.Kind == "header" && t.TableStyle is "header-green" or "header-dark" ? "#ffffff" : TextColor;

    private static SKColor? CellBackground(StyleCtx t, RenderRowDto row, RenderCellDto cell, int col)
    {
        if (cell.Background is { Length: > 0 } bg)
        {
            var parsed = CssColor.Parse(bg, SKColors.Transparent);
            return parsed.Alpha == 0 ? null : parsed;
        }
        if (t.TableStyle == "banded-cols" && col % 2 == 1)
        {
            var parsed = CssColor.Parse(BandedBg, SKColors.Transparent);
            return parsed.Alpha == 0 ? null : parsed;
        }
        return RowBackground(t, row);
    }

    private void RenderCellVisuals(
        SKCanvas canvas,
        RenderCellDto cell,
        (double X, double Y, double W, double H) rect,
        double padX,
        double padY,
        double startY,
        double pxPerMm,
        double? clipBottomMm = null)
    {
        var innerW = Math.Max(0.1, rect.W - padX * 2);
        var cy = startY;
        var contentBottom = rect.Y + rect.H - padY;
        var bottom = clipBottomMm is { } cb ? Math.Min(contentBottom, cb) : contentBottom;
        foreach (var p in cell.Parts ?? [])
        {
            if (p.Kind == "text") continue;
            if (cy >= bottom) break;
            if (p.Kind == "svg")
            {
                var (w, h) = ImageRenderer.SvgPartBox(p, innerW, bottom - cy);
                var x = rect.X + padX + (innerW - w) / 2;
                var drawH = Math.Min(h, bottom - cy);
                if (!_images.Draw(canvas, p.Svg ?? "", x, cy, w, drawH, "contain", pxPerMm, out _))
                {
                    _controls.DrawPlaceholder(canvas, x, cy, w, h, "条码", pxPerMm);
                }
                cy += h;
            }
            else if (p.Kind == "image")
            {
                // 固定行高/合并单元格归一化后的 clampedW/H 优先（引擎按合并组可用高钳制）
                var dw = p.Meta?.ClampedW ?? p.Meta?.Display?.WidthMm ?? p.Meta?.ComputedW ?? innerW;
                var w = Math.Min(dw, innerW);
                var h = p.Meta?.ClampedH ?? p.Meta?.Display?.HeightMm ?? p.Meta?.ComputedH ?? (bottom - cy);
                var x = rect.X + padX + (innerW - w) / 2;
                _images.Draw(canvas, p.Src ?? "", x, cy, w, Math.Min(h, bottom - cy), p.Meta?.Fit ?? "contain", pxPerMm, out _);
                cy += h;
            }
        }
    }

    private static SKRect RectMm((double X, double Y, double W, double H) r, double pxPerMm) =>
        new(
            (float)(r.X * pxPerMm),
            (float)(r.Y * pxPerMm),
            (float)((r.X + r.W) * pxPerMm),
            (float)((r.Y + r.H) * pxPerMm));
}
