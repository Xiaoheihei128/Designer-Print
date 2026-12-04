using System.Text.Json;
using SkiaSharp;

namespace GateD;

/// <summary>
/// 非表格控件绘制 —— 逐行移植 native-renderer/src/render/controls.ts。
/// 文本 / 图片 / 条码二维码 / 形状 / 占位符；旋转以节点左上角为原点。
/// </summary>
public sealed class ControlRenderer
{
    public const double TextDefaultFontSize = 12;
    public const double TextDefaultLineHeight = 1.16;
    public const string TextDefaultColor = "#000000";
    private const string PlaceholderBorderColor = "#c0c4cc";
    private const string PlaceholderTextColor = "#909399";

    private readonly FontRegistry _fonts;
    private readonly TextRenderer _text;
    private readonly ImageRenderer _images;
    private readonly ShapeRenderer _shapes;

    public ControlRenderer(FontRegistry fonts, TextRenderer text, ImageRenderer images, ShapeRenderer shapes)
    {
        _fonts = fonts;
        _text = text;
        _images = images;
        _shapes = shapes;
    }

    public void Draw(SKCanvas canvas, PlacedNodeDto node, double pxPerMm)
    {
        var angle = node.Angle ?? 0;
        canvas.Save();
        if (angle != 0)
        {
            var lx = (float)(node.Left * pxPerMm);
            var ty = (float)(node.Top * pxPerMm);
            canvas.Translate(lx, ty);
            canvas.RotateDegrees((float)angle);
            canvas.Translate(-lx, -ty);
        }

        var content = node.Content;
        switch (content?.Kind)
        {
            case "text":
                DrawTextControl(canvas, node, content.Text ?? "", pxPerMm);
                break;
            case "image":
                if (!_images.Draw(canvas, content.Src ?? "", node.Left, node.Top, node.Width, node.Height,
                        JsonHelpers.Str(node.Control, "fit") ?? "contain", pxPerMm, out _))
                {
                    DrawPlaceholder(canvas, node.Left, node.Top, node.Width, node.Height, "图片", pxPerMm);
                }
                break;
            case "svg":
                if (!_images.Draw(canvas, content.Svg ?? "", node.Left, node.Top, node.Width, node.Height,
                        "contain", pxPerMm, out _))
                {
                    DrawPlaceholder(canvas, node.Left, node.Top, node.Width, node.Height, "条码", pxPerMm);
                }
                break;
            case "shape":
                _shapes.Draw(canvas, node, node.Control, pxPerMm);
                break;
            case "placeholder":
                DrawPlaceholder(canvas, node.Left, node.Top, node.Width, node.Height, content.Label ?? "", pxPerMm);
                break;
            case "html":
                // CapabilitySpec：富文本不在原生渲染范围（发布期已拒绝，这里只是兜底）
                DrawPlaceholder(canvas, node.Left, node.Top, node.Width, node.Height, "富文本不支持", pxPerMm);
                break;
        }
        canvas.Restore();
    }

    private void DrawTextControl(SKCanvas canvas, PlacedNodeDto node, string content, double pxPerMm)
    {
        var style = JsonHelpers.Obj(node.Control, "style");
        var fontPt = JsonHelpers.Num(style, "fontSize") ?? TextDefaultFontSize;
        var lineHeight = JsonHelpers.Num(style, "lineHeight") ?? TextDefaultLineHeight;
        var family = JsonHelpers.Str(style, "fontFamily") ?? FontRegistry.DefaultTextFamily;
        var bold = JsonHelpers.Str(style, "fontWeight") == "bold";
        var letterSpacing = JsonHelpers.Num(style, "letterSpacing");
        var layout = _fonts.Layout(
            content,
            fontPt,
            family,
            bold,
            lineHeight,
            letterSpacing ?? 0,
            Math.Max(0.1, node.Width));
        var fill = JsonHelpers.Str(style, "fill");
        _text.DrawLines(
            canvas,
            layout.Lines,
            node.Left,
            node.Top,
            node.Width,
            node.Height,
            new DrawTextOptions
            {
                FontPt = fontPt,
                LineHeight = lineHeight,
                Bold = bold,
                Italic = JsonHelpers.Str(style, "fontStyle") == "italic",
                Family = family,
                Color = CssColor.Parse(fill is { Length: > 0 } ? fill : TextDefaultColor, SKColors.Black),
                Align = JsonHelpers.Str(style, "textAlign") ?? "left",
                Underline = JsonHelpers.Str(style, "textDecoration") == "underline",
                LetterSpacingPt = letterSpacing,
                Clip = (node.Left, node.Top, node.Width, node.Height),
            },
            "top",
            pxPerMm);
    }

    public void DrawPlaceholder(
        SKCanvas canvas,
        double left,
        double top,
        double width,
        double height,
        string label,
        double pxPerMm)
    {
        using (var paint = new SKPaint
               {
                   Style = SKPaintStyle.Stroke,
                   Color = CssColor.Parse(PlaceholderBorderColor, SKColors.Gray),
                   StrokeWidth = (float)(0.2 * pxPerMm),
                   IsAntialias = true,
                   PathEffect = SKPathEffect.CreateDash(new[] { (float)(1 * pxPerMm), (float)(1 * pxPerMm) }, 0),
               })
        {
            canvas.DrawRect(
                new SKRect(
                    (float)(left * pxPerMm),
                    (float)(top * pxPerMm),
                    (float)((left + width) * pxPerMm),
                    (float)((top + height) * pxPerMm)),
                paint);
        }

        var widthPx = _fonts.MeasureLine(label, 9, FontRegistry.DefaultTextFamily, false, 96);
        _text.DrawLines(
            canvas,
            new[] { new GateB.TextLine { Text = label, WidthPx = widthPx } },
            left + 1,
            top + 1,
            width - 2,
            height - 2,
            new DrawTextOptions
            {
                FontPt = 9,
                LineHeight = 1.35,
                Color = CssColor.Parse(PlaceholderTextColor, SKColors.Gray),
                Align = "center",
                Family = FontRegistry.DefaultTextFamily,
                Clip = (left, top, width, height),
            },
            "middle",
            pxPerMm);
    }
}
