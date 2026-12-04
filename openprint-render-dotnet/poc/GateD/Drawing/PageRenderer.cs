using SkiaSharp;

namespace GateD;

public sealed class RenderedPage : IDisposable
{
    public int Index { get; init; }
    public int PageNo { get; init; }
    public required SKBitmap Bitmap { get; init; }
    public int WidthPx => Bitmap.Width;
    public int HeightPx => Bitmap.Height;
    public string? LayoutSpecVersion { get; init; }
    public List<string> ImageErrors { get; init; } = new();

    public void Dispose() => Bitmap.Dispose();
}

/// <summary>
/// 页面合成 —— 逐行移植 native-renderer/src/render/page.ts。
///
/// 坐标：LayoutResult 全部 mm，节点坐标相对物理页左上角。
/// 一次 pxPerMm 换算后所有绘制都用设备 px（等价 Node 的 ctx.scale）。
/// 页眉在 0，页脚在 pageHeight − footerHeight。
/// </summary>
public sealed class PageRenderer
{
    private const double MmPerPt = 25.4 / 72.0;
    private const string WatermarkFontStack = "\"Source Han Sans CN\", \"PingFang SC\", sans-serif";

    private readonly FontRegistry _fonts;
    private readonly ControlRenderer _controls;
    private readonly TableRenderer _tables;

    public PageRenderer(FontRegistry fonts, ControlRenderer controls, TableRenderer tables)
    {
        _fonts = fonts;
        _controls = controls;
        _tables = tables;
    }

    /// <summary>JS Math.round：floor(x + 0.5)，不能用 .NET 银行家舍入。</summary>
    public static int JsRound(double value) => (int)Math.Floor(value + 0.5);

    public RenderedPage Render(
        LayoutResultDto result,
        LayoutPageDto page,
        int dpi,
        string? onlyIndex = null)
    {
        _ = onlyIndex;
        var pxPerMm = dpi / 25.4;
        var widthPx = JsRound(result.Metrics.PageWidth * pxPerMm);
        var heightPx = JsRound(result.Metrics.PageHeight * pxPerMm);
        if (widthPx <= 0 || heightPx <= 0)
        {
            throw new GateDRenderException("PAGE_OVERFLOW", $"invalid page size {widthPx}x{heightPx}");
        }
        var info = new SKImageInfo(widthPx, heightPx, SKColorType.Bgra8888, SKAlphaType.Premul);
        var bitmap = new SKBitmap(info);
        using var canvas = new SKCanvas(bitmap);
        var errors = new List<string>();

        var bg = CssColor.Parse(result.Page.BackgroundColor ?? "#ffffff", SKColors.White);
        using (var paint = new SKPaint { Color = bg, Style = SKPaintStyle.Fill })
        {
            canvas.DrawRect(new SKRect(0, 0, widthPx, heightPx), paint);
        }

        if (result.Page.Watermark is { Enabled: true } wm)
        {
            DrawWatermark(canvas, wm, result.Metrics.PageWidth, result.Metrics.PageHeight, pxPerMm);
        }

        RenderSection(canvas, page.Header, 0, pxPerMm);
        RenderSection(canvas, page.Body, 0, pxPerMm);
        if (page.GridLines is { Count: > 0 }) DrawGridLines(canvas, page.GridLines, pxPerMm);
        var footerOffset = result.Metrics.PageHeight - result.Metrics.FooterHeight;
        RenderSection(canvas, page.Footer, footerOffset, pxPerMm);

        return new RenderedPage
        {
            Index = page.Index,
            PageNo = page.PageNo,
            Bitmap = bitmap,
            LayoutSpecVersion = result.LayoutSpecVersion,
            ImageErrors = errors,
        };
    }

    private void RenderSection(
        SKCanvas canvas,
        List<PlacedNodeDto> nodes,
        double yOffset,
        double pxPerMm)
    {
        foreach (var node in nodes)
        {
            var shifted = yOffset == 0 ? node : new PlacedNodeDto
            {
                Kind = node.Kind,
                Id = node.Id,
                Left = node.Left,
                Top = node.Top + yOffset,
                Width = node.Width,
                Height = node.Height,
                Angle = node.Angle,
                Content = node.Content,
                Control = node.Control,
                Columns = node.Columns,
                ColumnWidths = node.ColumnWidths,
                HeaderRows = node.HeaderRows,
                Rows = node.Rows,
                FooterRows = node.FooterRows,
                IsLastSlice = node.IsLastSlice,
            };
            if (shifted.IsTable) _tables.Draw(canvas, shifted, pxPerMm);
            else _controls.Draw(canvas, shifted, pxPerMm);
        }
    }

    private static void DrawGridLines(SKCanvas canvas, List<GridLineDto> lines, double pxPerMm)
    {
        using var paint = new SKPaint
        {
            Style = SKPaintStyle.Stroke,
            StrokeWidth = (float)((25.4 / 96.0) * pxPerMm),
            IsAntialias = true,
        };
        foreach (var line in lines)
        {
            paint.Color = line.Solid ? new SKColor(37, 99, 235, 140) : new SKColor(37, 99, 235, 128);
            paint.PathEffect = line.Solid ? null : SKPathEffect.CreateDash(new[] { (float)(1.5 * pxPerMm), (float)(1.5 * pxPerMm) }, 0);
            canvas.DrawRect(
                new SKRect(
                    (float)(line.Left * pxPerMm),
                    (float)(line.Top * pxPerMm),
                    (float)((line.Left + line.Width) * pxPerMm),
                    (float)((line.Top + line.Height) * pxPerMm)),
                paint);
        }
    }

    private void DrawWatermark(SKCanvas canvas, WatermarkDto wm, double w, double h, double pxPerMm)
    {
        if (string.IsNullOrEmpty(wm.Text)) return;
        var fsMm = Math.Max(1, wm.FontSize);
        var fontPt = fsMm / MmPerPt;
        var color = CssColor.Parse(string.IsNullOrEmpty(wm.Color) ? "#cccccc" : wm.Color, SKColors.LightGray);
        color = color.WithAlpha((byte)Math.Round(color.Alpha * 0.9));
        var fontPx = fsMm * pxPerMm;
        var (ascent, descent) = _fonts.Metrics(_fonts.ResolveFamily(WatermarkFontStack, out _), "bold", fontPx);
        var baselineOffset = (ascent - descent) / 2;
        var textWidth = _fonts.MeasureLine(wm.Text, fontPt, WatermarkFontStack, true, pxPerMm * 25.4);

        void DrawAt(double cx, double cy)
        {
            canvas.Save();
            canvas.Translate((float)cx, (float)cy);
            canvas.RotateDegrees((float)wm.Rotation);
            _fonts.DrawText(
                canvas,
                wm.Text,
                fontPt,
                WatermarkFontStack,
                true,
                color,
                -textWidth / 2,
                baselineOffset,
                pxPerMm * 25.4);
            canvas.Restore();
        }

        if (!wm.Tile)
        {
            DrawAt(w * pxPerMm / 2, h * pxPerMm / 2);
        }
        else
        {
            var spacingMm = Math.Max(fsMm * 2.6, 14);
            var spacing = spacingMm * pxPerMm;
            for (var y = spacing / 2; y < h * pxPerMm; y += spacing)
            {
                for (var x = spacing / 2; x < w * pxPerMm; x += spacing)
                {
                    DrawAt(x, y);
                }
            }
        }
    }
}

public sealed class GateDRenderException : Exception
{
    public string Code { get; }

    public GateDRenderException(string code, string message) : base(message)
    {
        Code = code;
    }
}
