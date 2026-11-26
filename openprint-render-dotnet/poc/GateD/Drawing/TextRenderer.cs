using GateB;
using SkiaSharp;

namespace GateD;

public sealed class DrawTextOptions
{
    public double FontPt { get; init; } = 12;
    public double LineHeight { get; init; } = 1.16;
    public bool Bold { get; init; }
    public bool Italic { get; init; }
    public string? Family { get; init; }
    public SKColor Color { get; init; } = SKColors.Black;
    public string Align { get; init; } = "left";
    public bool Underline { get; init; }
    /// <summary>pt；null/0 = 整段一次绘制（与 text-draw.ts 的真值判断一致）。</summary>
    public double? LetterSpacingPt { get; init; }
    /// <summary>裁剪框（mm）。</summary>
    public (double X, double Y, double W, double H)? Clip { get; init; }
}

/// <summary>
/// 文本绘制 —— 逐行移植 native-renderer/src/render/text-draw.ts。
///
/// 行来自 TextLayout（与测量同一实现），本类只画。
/// - 行盒基线：leading 均分到上下（CSS 半行距）
/// - 行宽 line.WidthPx 是 96dpi CSS px，按 dpi/96 换算成设备 px 再对齐
/// - letterSpacing 逐字素推进（含间距），与 Node 的 fillText 循环一致
/// </summary>
public sealed class TextRenderer
{
    public const double MmPerPt = 25.4 / 72.0;
    private const double MmPerCssPx = 25.4 / 96.0;
    /// <summary>合成斜体切变（tan 12°）；仅在没有真斜体字体时使用，与 Pango 的 synthesized oblique 近似。</summary>
    private const float SyntheticObliqueSkew = -0.2126f;

    private readonly FontRegistry _fonts;

    public TextRenderer(FontRegistry fonts)
    {
        _fonts = fonts;
    }

    public void DrawLines(
        SKCanvas canvas,
        IReadOnlyList<TextLine> lines,
        double xMm,
        double yMm,
        double boxWMm,
        double boxHMm,
        DrawTextOptions o,
        string valign,
        double pxPerMm)
    {
        var family = _fonts.ResolveFamily(o.Family, out _);
        var weight = FontRegistry.WeightOf(o.Bold);
        var fontPx = o.FontPt * pxPerMm * MmPerPt;
        var (ascent, descent) = _fonts.LineMetrics(family, weight, fontPx);
        var lineMm = o.FontPt * MmPerPt * o.LineHeight * pxPerMm;
        var contentH = lines.Count * lineMm;
        var free = boxHMm * pxPerMm - contentH;
        var top = yMm * pxPerMm + (valign == "middle" ? free / 2 : valign == "bottom" ? free : 0);

        canvas.Save();
        if (o.Clip is { } clip)
        {
            canvas.ClipRect(new SKRect(
                (float)(clip.X * pxPerMm),
                (float)(clip.Y * pxPerMm),
                (float)((clip.X + clip.W) * pxPerMm),
                (float)((clip.Y + clip.H) * pxPerMm)));
        }
        using var underlinePaint = new SKPaint { Color = o.Color, IsAntialias = true, Style = SKPaintStyle.Fill };
        for (var i = 0; i < lines.Count; i++)
        {
            var lineTop = top + i * lineMm;
            var halfLeading = Math.Max(0, (lineMm - (ascent + descent)) / 2);
            var baseline = lineTop + halfLeading + ascent;
            DrawOneLine(
                canvas,
                lines[i],
                xMm * pxPerMm,
                baseline,
                o,
                family,
                weight,
                fontPx,
                boxWMm * pxPerMm,
                pxPerMm,
                underlinePaint);
        }
        canvas.Restore();
    }

    private void DrawOneLine(
        SKCanvas canvas,
        TextLine line,
        double x,
        double baseline,
        DrawTextOptions o,
        string family,
        string weight,
        double fontPx,
        double boxWidthPx,
        double pxPerMm,
        SKPaint underlinePaint)
    {
        var lineWidthPx = line.WidthPx * MmPerCssPx * pxPerMm;
        var startX = o.Align switch
        {
            "center" => x + (boxWidthPx - lineWidthPx) / 2,
            "right" => x + boxWidthPx - lineWidthPx,
            _ => x,
        };

        var skew = o.Italic && Math.Abs(SyntheticObliqueSkew) > 0;
        if (skew)
        {
            canvas.Save();
            canvas.Translate(0, (float)baseline);
            canvas.Skew(SyntheticObliqueSkew, 0);
            canvas.Translate(0, (float)-baseline);
        }

        var dpi = pxPerMm * 25.4;
        if (o.LetterSpacingPt is not null && o.LetterSpacingPt.Value != 0)
        {
            var spacing = o.LetterSpacingPt.Value * MmPerPt * pxPerMm;
            var penX = startX;
            foreach (var g in TextLayout.Graphemes(line.Text))
            {
                penX += _fonts.DrawText(canvas, g, o.FontPt, family, o.Bold, o.Color, penX, baseline, dpi);
                penX += spacing;
            }
        }
        else
        {
            _fonts.DrawText(canvas, line.Text, o.FontPt, family, o.Bold, o.Color, startX, baseline, dpi);
        }

        if (skew) canvas.Restore();

        if (o.Underline)
        {
            var thickness = Math.Max(0.1 * pxPerMm, fontPx * 0.06);
            var offset = fontPx * 0.12;
            canvas.DrawRect(
                new SKRect((float)startX, (float)(baseline + offset), (float)(startX + lineWidthPx), (float)(baseline + offset + thickness)),
                underlinePaint);
        }
    }
}
