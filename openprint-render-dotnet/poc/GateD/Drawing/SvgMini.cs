using System.Globalization;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;
using SkiaSharp;

namespace GateD;

public sealed class SvgPathShape
{
    public required SKPath Path { get; init; }
    public SKColor? Fill { get; init; }
    public SKColor? Stroke { get; init; }
    public double StrokeWidth { get; init; } = 1;
}

/// <summary>
/// 最小 SVG 渲染器（只支持 &lt;svg viewBox&gt; + &lt;path d&gt;）。
///
/// 覆盖范围：bwip-js 条码（stroke 线段 + 文字轮廓 path）与 qrcode（fill/stroke path）。
/// 其他节点（script/text/image/use/gradient/filter/foreignObject…）一律拒绝——生产按
/// 计划 §4.4 走 422 TEMPLATE_UNSUPPORTED，不回退浏览器。
/// </summary>
public sealed class SvgDoc
{
    public double ViewW { get; init; }
    public double ViewH { get; init; }
    public bool Stretch { get; init; }
    public bool CrispEdges { get; init; }
    public List<SvgPathShape> Paths { get; init; } = new();
}

public static class SvgMini
{
    private static readonly Regex NumberOrCommand = new(
        @"[MmLlHhVvQqCcZz]|-?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?",
        RegexOptions.CultureInvariant);

    private static readonly Dictionary<int, (SvgDoc? Doc, string? Error)> Cache = new();

    public static SvgDoc? TryGet(string svg, out string? error)
    {
        var key = Fnv(svg);
        if (Cache.TryGetValue(key, out var hit))
        {
            error = hit.Error;
            return hit.Doc;
        }
        var doc = TryParse(svg, out error);
        if (Cache.Count > 512) Cache.Clear();
        Cache[key] = (doc, error);
        return doc;
    }

    private static int Fnv(string s)
    {
        unchecked
        {
            var h = unchecked((int)0x811c9dc5);
            foreach (var c in s)
            {
                h ^= c;
                h *= 0x01000193;
            }
            return h;
        }
    }

    private static SvgDoc? TryParse(string svg, out string? error)
    {
        error = null;
        try
        {
            var settings = new XmlReaderSettings
            {
                DtdProcessing = DtdProcessing.Prohibit,
                XmlResolver = null,
                IgnoreComments = true,
                IgnoreWhitespace = true,
                MaxCharactersFromEntities = 0,
                MaxCharactersInDocument = 8 * 1024 * 1024,
            };
            XDocument xdoc;
            using (var sr = new StringReader(svg))
            using (var reader = XmlReader.Create(sr, settings))
            {
                xdoc = XDocument.Load(reader);
            }
            var root = xdoc.Root;
            if (root is null || !NameIs(root, "svg"))
            {
                error = "SVG root must be <svg>";
                return null;
            }
            var vb = Attr(root, "viewBox");
            double vw;
            double vh;
            if (vb is not null)
            {
                if (!TryParseViewBox(vb, out vw, out vh))
                {
                    error = "invalid viewBox";
                    return null;
                }
            }
            else if (!TryParseLength(Attr(root, "width"), out vw) || !TryParseLength(Attr(root, "height"), out vh))
            {
                error = "SVG without viewBox requires absolute width/height";
                return null;
            }

            var par = Attr(root, "preserveAspectRatio") ?? "xMidYMid meet";
            var crisp = string.Equals(Attr(root, "shape-rendering"), "crispEdges", StringComparison.OrdinalIgnoreCase);
            var doc = new SvgDoc
            {
                ViewW = vw,
                ViewH = vh,
                Stretch = par.Split(' ', StringSplitOptions.RemoveEmptyEntries)[0]
                    .Equals("none", StringComparison.OrdinalIgnoreCase),
                CrispEdges = crisp,
            };

            foreach (var el in root.Descendants())
            {
                var name = el.Name.LocalName;
                if (name == "path")
                {
                    var shape = ParsePath(el, out var pathError);
                    if (shape is null)
                    {
                        error = pathError ?? "invalid path";
                        return null;
                    }
                    doc.Paths.Add(shape);
                    continue;
                }
                error = $"unsupported SVG element: <{name}>";
                return null;
            }
            if (doc.Paths.Count == 0)
            {
                error = "SVG has no <path>";
                return null;
            }
            return doc;
        }
        catch (Exception ex)
        {
            error = $"SVG parse failed: {ex.Message}";
            return null;
        }
    }

    private static SvgPathShape? ParsePath(XElement el, out string? error)
    {
        error = null;
        var d = Attr(el, "d");
        if (string.IsNullOrWhiteSpace(d))
        {
            error = "path without d";
            return null;
        }
        var fill = Attr(el, "fill");
        var stroke = Attr(el, "stroke");
        var fillColor = fill is null ? SKColors.Black : CssColor.Parse(fill, SKColors.Black);
        var strokeColor = stroke is null ? (SKColor?)null : CssColor.Parse(stroke, SKColors.Black);
        if (fill is not null && fill.Equals("none", StringComparison.OrdinalIgnoreCase)) fillColor = SKColors.Transparent;
        if (stroke is not null && stroke.Equals("none", StringComparison.OrdinalIgnoreCase)) strokeColor = null;
        if (fill is null && stroke is not null)
        {
            // SVG 默认 fill=black，但 bwip 的线段 path 没有闭合面积，填充不会产生像素。
            fillColor = SKColors.Black;
        }
        var strokeWidth = 1.0;
        var sw = Attr(el, "stroke-width");
        if (sw is not null && !double.TryParse(sw, NumberStyles.Float, CultureInfo.InvariantCulture, out strokeWidth))
        {
            error = "invalid stroke-width";
            return null;
        }
        var path = new SKPath();
        var fillRule = Attr(el, "fill-rule");
        if (string.Equals(fillRule, "evenodd", StringComparison.OrdinalIgnoreCase))
        {
            path.FillType = SKPathFillType.EvenOdd;
        }
        if (!TryBuildPath(d, path, out error))
        {
            path.Dispose();
            return null;
        }
        return new SvgPathShape
        {
            Path = path,
            Fill = fillColor == SKColors.Transparent ? null : fillColor,
            Stroke = strokeColor,
            StrokeWidth = Math.Max(0, strokeWidth),
        };
    }

    private static bool TryBuildPath(string d, SKPath path, out string? error)
    {
        error = null;
        var tokens = NumberOrCommand.Matches(d).Select(m => m.Value).ToList();
        var i = 0;
        var cmd = '\0';
        double cx = 0, cy = 0, sx = 0, sy = 0;
        var seenMove = false;

        double Num() => double.Parse(tokens[i++], CultureInfo.InvariantCulture);
        bool Has(int n) => i + n <= tokens.Count;

        while (i < tokens.Count)
        {
            if (tokens[i].Length == 1 && char.IsLetter(tokens[i][0]))
            {
                cmd = tokens[i][0];
                i++;
                if (cmd is 'Z' or 'z')
                {
                    if (!seenMove)
                    {
                        error = "Z before M";
                        return false;
                    }
                    path.Close();
                    cx = sx;
                    cy = sy;
                    cmd = '\0';
                    continue;
                }
            }
            else if (cmd == '\0')
            {
                error = $"number without command at token {i}";
                return false;
            }

            var upper = char.ToUpperInvariant(cmd);
            var rel = char.IsLower(cmd);
            switch (upper)
            {
                case 'M':
                {
                    if (!Has(2)) { error = "M requires 2 numbers"; return false; }
                    var x = Num();
                    var y = Num();
                    if (rel) { x += cx; y += cy; }
                    path.MoveTo((float)x, (float)y);
                    cx = sx = x;
                    cy = sy = y;
                    seenMove = true;
                    cmd = rel ? 'l' : 'L';
                    break;
                }
                case 'L':
                {
                    if (!Has(2)) { error = "L requires 2 numbers"; return false; }
                    var x = Num();
                    var y = Num();
                    if (rel) { x += cx; y += cy; }
                    path.LineTo((float)x, (float)y);
                    cx = x;
                    cy = y;
                    break;
                }
                case 'H':
                {
                    if (!Has(1)) { error = "H requires 1 number"; return false; }
                    var x = Num();
                    if (rel) x += cx;
                    path.LineTo((float)x, (float)cy);
                    cx = x;
                    break;
                }
                case 'V':
                {
                    if (!Has(1)) { error = "V requires 1 number"; return false; }
                    var y = Num();
                    if (rel) y += cy;
                    path.LineTo((float)cx, (float)y);
                    cy = y;
                    break;
                }
                case 'Q':
                {
                    if (!Has(4)) { error = "Q requires 4 numbers"; return false; }
                    var qx = Num();
                    var qy = Num();
                    var x = Num();
                    var y = Num();
                    if (rel) { qx += cx; qy += cy; x += cx; y += cy; }
                    path.QuadTo((float)qx, (float)qy, (float)x, (float)y);
                    cx = x;
                    cy = y;
                    break;
                }
                case 'C':
                {
                    if (!Has(6)) { error = "C requires 6 numbers"; return false; }
                    var x1 = Num();
                    var y1 = Num();
                    var x2 = Num();
                    var y2 = Num();
                    var x = Num();
                    var y = Num();
                    if (rel) { x1 += cx; y1 += cy; x2 += cx; y2 += cy; x += cx; y += cy; }
                    path.CubicTo((float)x1, (float)y1, (float)x2, (float)y2, (float)x, (float)y);
                    cx = x;
                    cy = y;
                    break;
                }
                default:
                    error = $"unsupported path command: {cmd}";
                    return false;
            }
        }
        return true;
    }

    /// <summary>绘制到 mm 盒；svg 的 preserveAspectRatio=none 拉伸铺满，否则 contain。</summary>
    public static void Draw(
        SKCanvas canvas,
        SvgDoc doc,
        double xMm,
        double yMm,
        double wMm,
        double hMm,
        double pxPerMm,
        bool? forceFill = null)
    {
        var boxX = (float)(xMm * pxPerMm);
        var boxY = (float)(yMm * pxPerMm);
        var boxW = (float)(wMm * pxPerMm);
        var boxH = (float)(hMm * pxPerMm);
        if (boxW <= 0 || boxH <= 0) return;

        var fill = forceFill ?? doc.Stretch;
        float sx;
        float sy;
        float dx;
        float dy;
        if (fill)
        {
            sx = boxW / (float)doc.ViewW;
            sy = boxH / (float)doc.ViewH;
            dx = boxX;
            dy = boxY;
        }
        else
        {
            var s = Math.Min(boxW / (float)doc.ViewW, boxH / (float)doc.ViewH);
            sx = sy = s;
            dx = boxX + (boxW - (float)doc.ViewW * s) / 2;
            dy = boxY + (boxH - (float)doc.ViewH * s) / 2;
        }

        canvas.Save();
        canvas.ClipRect(new SKRect(boxX, boxY, boxX + boxW, boxY + boxH));
        canvas.Translate(dx, dy);
        canvas.Scale(sx, sy);
        foreach (var shape in doc.Paths)
        {
            if (shape.Fill is { } fc)
            {
                using var paint = new SKPaint
                {
                    Color = fc,
                    IsAntialias = !doc.CrispEdges,
                    Style = SKPaintStyle.Fill,
                };
                canvas.DrawPath(shape.Path, paint);
            }
            if (shape.Stroke is { } sc && shape.StrokeWidth > 0)
            {
                using var paint = new SKPaint
                {
                    Color = sc,
                    IsAntialias = !doc.CrispEdges,
                    Style = SKPaintStyle.Stroke,
                    StrokeWidth = (float)shape.StrokeWidth,
                    StrokeCap = SKStrokeCap.Butt,
                    StrokeJoin = SKStrokeJoin.Miter,
                };
                canvas.DrawPath(shape.Path, paint);
            }
        }
        canvas.Restore();
    }

    /// <summary>与 native-renderer images.ts svgAspect 一致。</summary>
    public static double? Aspect(string svg)
    {
        var vb = Regex.Match(svg, @"viewBox\s*=\s*[""']([^""']*)[""']", RegexOptions.IgnoreCase);
        if (!vb.Success) return null;
        var nums = Regex.Split(vb.Groups[1].Value.Trim(), @"[\s,]+")
            .Select(s => double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out var v) ? v : double.NaN)
            .ToArray();
        if (nums.Length != 4 || nums.Any(double.IsNaN) || !(nums[2] > 0) || !(nums[3] > 0)) return null;
        return nums[2] / nums[3];
    }

    public static bool IsStretch(string svg) =>
        Regex.IsMatch(svg, @"preserveAspectRatio\s*=\s*[""']\s*none\s*[""']", RegexOptions.IgnoreCase);

    public static (double W, double H)? IntrinsicBox(string svg)
    {
        var vb = Regex.Match(svg, @"viewBox\s*=\s*[""']([^""']*)[""']", RegexOptions.IgnoreCase);
        if (!vb.Success) return null;
        var nums = Regex.Split(vb.Groups[1].Value.Trim(), @"[\s,]+")
            .Select(s => double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out var v) ? v : double.NaN)
            .ToArray();
        if (nums.Length != 4 || nums.Any(double.IsNaN) || !(nums[2] > 0) || !(nums[3] > 0)) return null;
        return (nums[2], nums[3]);
    }

    private static bool NameIs(XElement el, string localName) =>
        el.Name.LocalName.Equals(localName, StringComparison.OrdinalIgnoreCase);

    private static string? Attr(XElement el, string localName) =>
        el.Attributes().FirstOrDefault(a => a.Name.LocalName.Equals(localName, StringComparison.OrdinalIgnoreCase))?.Value;

    private static bool TryParseViewBox(string value, out double w, out double h)
    {
        w = h = 0;
        var parts = Regex.Split(value.Trim(), @"[\s,]+");
        if (parts.Length != 4) return false;
        if (!double.TryParse(parts[2], NumberStyles.Float, CultureInfo.InvariantCulture, out w)) return false;
        if (!double.TryParse(parts[3], NumberStyles.Float, CultureInfo.InvariantCulture, out h)) return false;
        return w > 0 && h > 0;
    }

    private static bool TryParseLength(string? value, out double v)
    {
        v = 0;
        if (string.IsNullOrWhiteSpace(value)) return false;
        var m = Regex.Match(value, @"^\s*(\d+(?:\.\d+)?)\s*(px)?\s*$", RegexOptions.IgnoreCase);
        return m.Success && double.TryParse(m.Groups[1].Value, NumberStyles.Float, CultureInfo.InvariantCulture, out v) && v > 0;
    }
}
