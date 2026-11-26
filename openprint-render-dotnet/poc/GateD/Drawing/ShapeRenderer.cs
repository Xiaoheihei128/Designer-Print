using System.Text.Json;
using SkiaSharp;

namespace GateD;

/// <summary>
/// 形状绘制 —— 逐行移植 native-renderer/src/render/shape.ts。
///
/// - strokeWidth / cornerRadius / strokeDashArray 单位是 px（不是 mm），必须 *25.4/96
/// - border-box：描边中心线内缩 sw/2
/// - shape:'circle' → 椭圆；type:'line' → 水平/垂直线画在框中心
/// - fill:'transparent' 不填充（不是黑色）
/// </summary>
public sealed class ShapeRenderer
{
    private const double PxToMm = 25.4 / 96.0;

    public void Draw(SKCanvas canvas, PlacedNodeDto node, JsonElement control, double pxPerMm)
    {
        var type = JsonHelpers.Str(control, "type");
        var shape = JsonHelpers.Str(control, "shape");
        var fillRaw = JsonHelpers.Str(control, "fill");
        var strokeRaw = JsonHelpers.Str(control, "stroke");
        var strokeWidth = JsonHelpers.Num(control, "strokeWidth");
        var dashArray = JsonHelpers.Obj(control, "strokeDashArray");
        var cornerRadius = JsonHelpers.Num(control, "cornerRadius");
        var tl = JsonHelpers.Num(control, "cornerRadiusTL");
        var tr = JsonHelpers.Num(control, "cornerRadiusTR");
        var br = JsonHelpers.Num(control, "cornerRadiusBR");
        var bl = JsonHelpers.Num(control, "cornerRadiusBL");

        var x = node.Left;
        var y = node.Top;
        var w = node.Width;
        var h = node.Height;
        var sw = Math.Max(0, strokeWidth ?? 1) * PxToMm;

        var stroke = strokeRaw is not null && !CssColor.IsTransparent(strokeRaw)
            ? CssColor.Parse(strokeRaw, SKColors.Black)
            : (SKColor?)null;
        var fill = fillRaw is not null && !CssColor.IsTransparent(fillRaw)
            ? CssColor.Parse(fillRaw, SKColors.Black)
            : (SKColor?)null;

        float[]? dashMm = null;
        if (dashArray.ValueKind == JsonValueKind.Array && dashArray.GetArrayLength() > 0)
        {
            dashMm = dashArray.EnumerateArray()
                .Where(e => e.ValueKind == JsonValueKind.Number)
                .Select(e => (float)(e.GetDouble() * PxToMm * pxPerMm))
                .ToArray();
        }

        if (type == "line")
        {
            if (stroke is not { } lineColor || sw <= 0) return;
            using var paint = new SKPaint
            {
                Style = SKPaintStyle.Stroke,
                Color = lineColor,
                StrokeWidth = (float)(sw * pxPerMm),
                IsAntialias = true,
                StrokeCap = SKStrokeCap.Butt,
            };
            if (dashMm is { Length: > 0 })
            {
                paint.PathEffect = SKPathEffect.CreateDash(dashMm, 0);
            }
            using var path = new SKPath();
            if (h <= w)
            {
                path.MoveTo((float)(x * pxPerMm), (float)((y + h / 2) * pxPerMm));
                path.LineTo((float)((x + w) * pxPerMm), (float)((y + h / 2) * pxPerMm));
            }
            else
            {
                path.MoveTo((float)((x + w / 2) * pxPerMm), (float)(y * pxPerMm));
                path.LineTo((float)((x + w / 2) * pxPerMm), (float)((y + h) * pxPerMm));
            }
            canvas.DrawPath(path, paint);
            return;
        }

        var isCircle = shape == "circle";
        var hasPerCorner = tl is not null || tr is not null || br is not null || bl is not null;
        var cr = cornerRadius ?? 0;
        var radius = (hasPerCorner
            ? Math.Max(Math.Max(tl ?? cr, tr ?? cr), Math.Max(br ?? cr, bl ?? cr))
            : cr) * PxToMm;

        using var fillPaint = new SKPaint
        {
            Style = SKPaintStyle.Fill,
            IsAntialias = true,
        };
        if (fill is { } fillColor)
        {
            fillPaint.Color = fillColor;
            if (isCircle)
            {
                using var path = new SKPath();
                path.AddOval(new SKRect(
                    (float)(x * pxPerMm),
                    (float)(y * pxPerMm),
                    (float)((x + w) * pxPerMm),
                    (float)((y + h) * pxPerMm)));
                canvas.DrawPath(path, fillPaint);
            }
            else if (radius > 0)
            {
                using var path = RoundRect(x, y, w, h, radius, pxPerMm);
                canvas.DrawPath(path, fillPaint);
            }
            else
            {
                canvas.DrawRect(RectMm(x, y, w, h, pxPerMm), fillPaint);
            }
        }

        if (stroke is { } strokeColor && sw > 0)
        {
            using var strokePaint = new SKPaint
            {
                Style = SKPaintStyle.Stroke,
                Color = strokeColor,
                StrokeWidth = (float)(sw * pxPerMm),
                IsAntialias = true,
                StrokeCap = SKStrokeCap.Butt,
                StrokeJoin = SKStrokeJoin.Miter,
            };
            if (dashMm is { Length: > 0 })
            {
                strokePaint.PathEffect = SKPathEffect.CreateDash(dashMm, 0);
            }
            if (isCircle)
            {
                // 外沿 = 外接框，边框向内：描边中心线半径 = (尺寸 − 边框宽) / 2
                var rx = Math.Max(0, (w - sw) / 2);
                var ry = Math.Max(0, (h - sw) / 2);
                using var path = new SKPath();
                path.AddOval(new SKRect(
                    (float)((x + w / 2 - rx) * pxPerMm),
                    (float)((y + h / 2 - ry) * pxPerMm),
                    (float)((x + w / 2 + rx) * pxPerMm),
                    (float)((y + h / 2 + ry) * pxPerMm)));
                canvas.DrawPath(path, strokePaint);
            }
            else if (radius > 0)
            {
                using var path = RoundRect(
                    x + sw / 2,
                    y + sw / 2,
                    Math.Max(0, w - sw),
                    Math.Max(0, h - sw),
                    Math.Max(0, radius - sw / 2),
                    pxPerMm);
                canvas.DrawPath(path, strokePaint);
            }
            else
            {
                canvas.DrawRect(
                    RectMm(x + sw / 2, y + sw / 2, Math.Max(0, w - sw), Math.Max(0, h - sw), pxPerMm),
                    strokePaint);
            }
        }
    }

    private static SKRect RectMm(double x, double y, double w, double h, double pxPerMm) =>
        new((float)(x * pxPerMm), (float)(y * pxPerMm), (float)((x + w) * pxPerMm), (float)((y + h) * pxPerMm));

    private static SKPath RoundRect(double x, double y, double w, double h, double r, double pxPerMm)
    {
        var rr = (float)(Math.Max(0, Math.Min(r, Math.Min(w / 2, h / 2))) * pxPerMm);
        var path = new SKPath();
        path.AddRoundRect(RectMm(x, y, w, h, pxPerMm), rr, rr);
        return path;
    }
}
