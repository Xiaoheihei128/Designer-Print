using System.Net;
using System.Net.Http;
using System.Text.RegularExpressions;
using SkiaSharp;

namespace GateD;

/// <summary>
/// 图片/内联 SVG 绘制 + 来源白名单。
///
/// 与 Node 的差异（计划 §4.3 要求，属于安全增强而非绘制差异）：
/// - 拒绝 file:/裸路径/blob:（两侧一致）；
/// - data:image/[png|jpeg|gif|webp|svg+xml] 限大小；
/// - http(s) 逐跳校验主机白名单 + 私网/环回/链路本地 SSRF 拒绝，限制重定向/超时/字节数。
/// Gate D 的像素对照只使用 data: 图片，http 路径由策略测试覆盖。
/// </summary>
public sealed class ImageRenderer
{
    public const int MaxImageBytes = 10 * 1024 * 1024;
    private const int MaxRedirects = 3;
    /// <summary>与 native-renderer images.ts 一致：2× 288dpi 超采样后交给绘图端缩放。</summary>
    private const double SvgHintPxPerMm = 288.0 / 25.4 * 2;
    private const int SvgMaxSide = 4096;

    private readonly HashSet<string> _allowedHosts;
    private readonly HttpClient? _httpClient;
    private readonly FontRegistry? _svgFonts;
    private readonly Dictionary<string, SKImage?> _images = new();
    private readonly Dictionary<string, string?> _imageErrors = new();
    private readonly Dictionary<string, SvgDoc?> _svgs = new();
    private readonly Dictionary<string, string?> _svgErrors = new();
    private readonly Dictionary<(string Svg, int W, int H), SKImage?> _svgRasters = new();
    private readonly Dictionary<(SKImage Src, float L, float T, float R, float B), AreaRaster?> _areaCache = new();

    public ImageRenderer(
        HttpClient? httpClient = null,
        IEnumerable<string>? allowedHosts = null,
        FontRegistry? svgFonts = null)
    {
        _httpClient = httpClient;
        _svgFonts = svgFonts;
        _allowedHosts = (allowedHosts ?? (Environment.GetEnvironmentVariable("IMAGE_ALLOWED_HOSTS") ?? "")
                .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            .Select(s => s.Trim().ToLowerInvariant())
            .Where(s => s.Length > 0)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
    }

    public int LoadedImageCount => _images.Count;

    public static bool IsDataImageMimeAllowed(string mime)
    {
        return mime.ToLowerInvariant() switch
        {
            "image/png" or "image/jpeg" or "image/jpg" or "image/gif" or "image/webp" or "image/svg+xml" => true,
            _ => false,
        };
    }

    /// <summary>策略判定（不做网络/DNS 请求；DNS 在真正加载前校验）。</summary>
    public bool IsAllowed(string src, out string reason)
    {
        reason = "";
        var trimmed = src.Trim();
        if (trimmed.Length == 0)
        {
            reason = "empty";
            return false;
        }
        if (trimmed.StartsWith('<')) return true;
        var data = Regex.Match(trimmed, @"^data:([^;,]+);base64,", RegexOptions.IgnoreCase);
        if (data.Success)
        {
            if (IsDataImageMimeAllowed(data.Groups[1].Value)) return true;
            reason = $"data mime not allowed: {data.Groups[1].Value}";
            return false;
        }
        if (trimmed.StartsWith("data:", StringComparison.OrdinalIgnoreCase))
        {
            reason = "data URL must be base64 image/*";
            return false;
        }
        if (!Uri.TryCreate(trimmed, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            reason = "only inline SVG / data:image / http(s) are allowed";
            return false;
        }
        return HostAllowed(uri, out reason);
    }

    private bool HostAllowed(Uri uri, out string reason)
    {
        reason = "";
        if (_allowedHosts.Count > 0)
        {
            var host = uri.Host.ToLowerInvariant();
            var hostPort = uri.IsDefaultPort ? host : $"{host}:{uri.Port}";
            if (!_allowedHosts.Contains(host) && !_allowedHosts.Contains(hostPort))
            {
                reason = $"host not in IMAGE_ALLOWED_HOSTS: {host}";
                return false;
            }
        }
        var literal = uri.Host.Trim('[', ']');
        if (IPAddress.TryParse(literal, out var ip))
        {
            if (IsPrivateOrLocal(ip))
            {
                reason = $"private/loopback address rejected: {ip}";
                return false;
            }
        }
        return true;
    }

    public static bool IsPrivateOrLocal(IPAddress ip)
    {
        if (IPAddress.IsLoopback(ip)) return true;
        if (ip.IsIPv6LinkLocal || ip.IsIPv6SiteLocal || ip.IsIPv6Multicast) return true;
        if (ip.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork)
        {
            var b = ip.GetAddressBytes();
            // 0/8, 10/8, 100.64/10 (CGNAT), 127/8, 169.254/16, 172.16/12, 192.168/16, 224/4, 240/4
            if (b[0] == 0 || b[0] == 10 || b[0] == 127) return true;
            if (b[0] == 100 && b[1] >= 64 && b[1] <= 127) return true;
            if (b[0] == 169 && b[1] == 254) return true;
            if (b[0] == 172 && b[1] >= 16 && b[1] <= 31) return true;
            if (b[0] == 192 && b[1] == 168) return true;
            if (b[0] >= 224) return true;
        }
        else
        {
            var b = ip.GetAddressBytes();
            if (b.Length == 16 && (b[0] & 0xfe) == 0xfc) return true; // fc00::/7 unique local
        }
        return false;
    }

    /// <summary>在 (x,y,w,h) mm 盒里绘制；失败返回 false（调用方画占位符）。</summary>
    public bool Draw(
        SKCanvas canvas,
        string src,
        double xMm,
        double yMm,
        double wMm,
        double hMm,
        string fit,
        double pxPerMm,
        out string? error)
    {
        error = null;
        var trimmed = src.Trim();
        if (!IsAllowed(trimmed, out var reason))
        {
            error = reason;
            return false;
        }
        if (trimmed.StartsWith('<'))
        {
            var doc = GetSvg(trimmed, out error);
            if (doc is null) return false;
            // Node：内联 SVG 先栅格化（2×288dpi，按盒宽超采样）再 drawImage 缩放；
            // 条码/QR 的柔和边缘来自这一层过采样+降采样，必须照做，否则墨迹分布对不上。
            var raster = GetSvgRaster(trimmed, doc, wMm, out error);
            if (raster is null) return false;
            var dumpDir = Environment.GetEnvironmentVariable("OPENPRINT_DUMP_SVG_RASTER");
            if (!string.IsNullOrEmpty(dumpDir))
            {
                Directory.CreateDirectory(dumpDir);
                File.AppendAllText(
                    Path.Combine(dumpDir, "svgdraw.txt"),
                    $"{xMm:F6} {yMm:F6} {wMm:F6} {hMm:F6} {pxPerMm:F6} {raster.Width}x{raster.Height} vb={doc.ViewW}x{doc.ViewH}\n");
            }
            var stretch = SvgMini.IsStretch(trimmed);
            var (frx, fry, frw, frh) = FitRect(raster.Width, raster.Height, wMm, hMm, stretch ? "fill" : "contain");
            DrawBitmapBox(canvas, raster, xMm + frx, yMm + fry, frw, frh, xMm, yMm, wMm, hMm, pxPerMm);
            return true;
        }
        var image = GetImage(trimmed, out error);
        if (image is null) return false;
        var iw = image.Width;
        var ih = image.Height;
        var (rx, ry, rw, rh) = FitRect(iw, ih, wMm, hMm, fit);
        DrawBitmapBox(canvas, image, xMm + rx, yMm + ry, rw, rh, xMm, yMm, wMm, hMm, pxPerMm);
        return true;
    }

    /// <summary>与 Node drawImageInBox 一致：裁剪到盒，缩放绘制（Cairo good filter）。</summary>
    private void DrawBitmapBox(
        SKCanvas canvas,
        SKImage image,
        double xMm,
        double yMm,
        double wMm,
        double hMm,
        double clipXMm,
        double clipYMm,
        double clipWMm,
        double clipHMm,
        double pxPerMm)
    {
        var boxX = (float)(clipXMm * pxPerMm);
        var boxY = (float)(clipYMm * pxPerMm);
        var boxW = (float)(clipWMm * pxPerMm);
        var boxH = (float)(clipHMm * pxPerMm);
        var dst = new SKRect(
            (float)(xMm * pxPerMm),
            (float)(yMm * pxPerMm),
            (float)((xMm + wMm) * pxPerMm),
            (float)((yMm + hMm) * pxPerMm));

        // Snapshot 出来的 SKImage 没有 mipmap；Node 的 Cairo good filter 是「按目标像素格做面积平均」
        // （pixman 在缩小倍数 >1 时把采样核放大到源像素足迹）。必须单遍、且与目标像素格同相位，
        // 否则「整数格 box + 分数位置双线性」两遍采样会额外糊一圈。
        var drawImage = image;
        var dstWPx = dst.Width;
        var dstHPx = dst.Height;
        if (dstWPx > 0 && dstHPx > 0 &&
            (image.Width > dstWPx * 0.98 || image.Height > dstHPx * 0.98))
        {
            var area = RenderAreaSampled(image, dst);
            if (area is not null)
            {
                canvas.Save();
                canvas.ClipRect(new SKRect(boxX, boxY, boxX + boxW, boxY + boxH));
                using var areaPaint = new SKPaint { IsAntialias = true };
                // 第一段：按目标矩形锚定的面积平均；第二段：双线性只做小数位移（与 pixman 同构）。
                var w = area.Image.Width;
                var h = area.Image.Height;
                canvas.DrawImage(
                    area.Image,
                    new SKRect(0, 0, w, h),
                    new SKRect(area.X, area.Y, area.X + w, area.Y + h),
                    new SKSamplingOptions(SKFilterMode.Linear),
                    areaPaint);
                canvas.Restore();
                return;
            }
        }

        canvas.Save();
        canvas.ClipRect(new SKRect(boxX, boxY, boxX + boxW, boxY + boxH));
        using var paint = new SKPaint { IsAntialias = true };
        canvas.DrawImage(
            drawImage,
            new SKRect(0, 0, drawImage.Width, drawImage.Height),
            dst,
            new SKSamplingOptions(SKFilterMode.Linear, SKMipmapMode.Linear),
            paint);
        canvas.Restore();
    }

    private sealed record AreaRaster(SKImage Image, float X, float Y);

    /// <summary>
    /// 复刻 pixman 两段式：先以「目标矩形锚定的像素格」做面积平均（第 j 格 = 源 [j·s,(j+1)·s]），
    /// 再由真实坐标的小数位移决定双线性插值；超出源边界的部分按透明计入（alpha &lt; 1）。
    /// 只用面积平均会丢失小数位移带来的额外柔化，条码/QR 的淡边分布会对不上。
    /// </summary>
    private AreaRaster? RenderAreaSampled(SKImage src, SKRect dst)
    {
        var key = (src, dst.Left, dst.Top, dst.Right, dst.Bottom);
        if (_areaCache.TryGetValue(key, out var cached)) return cached;
        AreaRaster? result = null;
        try
        {
            var srcInfo = new SKImageInfo(src.Width, src.Height, SKColorType.Rgba8888, SKAlphaType.Premul);
            using var srcBmp = new SKBitmap(srcInfo);
            if (src.ReadPixels(srcInfo, srcBmp.GetPixels(), srcInfo.RowBytes, 0, 0))
            {
                var sw = srcInfo.Width;
                var sh = srcInfo.Height;
                var srcSpan = srcBmp.GetPixelSpan();
                var ow = Math.Max(1, (int)Math.Ceiling(dst.Width - 1e-4));
                var oh = Math.Max(1, (int)Math.Ceiling(dst.Height - 1e-4));
                var sx = src.Width / (double)dst.Width;
                var sy = src.Height / (double)dst.Height;
                var dstInfo = new SKImageInfo(ow, oh, SKColorType.Rgba8888, SKAlphaType.Premul);
                using var dstBmp = new SKBitmap(dstInfo);
                var dstSpan = dstBmp.GetPixelSpan();
                for (var ty = 0; ty < oh; ty++)
                {
                    var v0 = ty * sy;
                    var v1 = v0 + sy;
                    for (var tx = 0; tx < ow; tx++)
                    {
                        var u0 = tx * sx;
                        var u1 = u0 + sx;
                        SampleArea(srcSpan, srcInfo.RowBytes, sw, sh, u0, v0, u1, v1,
                            out var r, out var g, out var b, out var a);
                        var d = ty * dstInfo.RowBytes + tx * 4;
                        dstSpan[d] = r;
                        dstSpan[d + 1] = g;
                        dstSpan[d + 2] = b;
                        dstSpan[d + 3] = a;
                    }
                }
                var bytes = dstSpan.ToArray();
                var img = SKImage.FromPixelCopy(dstInfo, bytes, dstInfo.RowBytes);
                if (img is not null) result = new AreaRaster(img, dst.Left, dst.Top);
            }
        }
        catch
        {
            result = null;
        }
        if (_areaCache.Count > 128)
        {
            foreach (var v in _areaCache.Values) v?.Image.Dispose();
            _areaCache.Clear();
        }
        _areaCache[key] = result;
        return result;
    }

    private static void SampleArea(
        ReadOnlySpan<byte> src,
        int stride,
        int sw,
        int sh,
        double u0,
        double v0,
        double u1,
        double v1,
        out byte r,
        out byte g,
        out byte b,
        out byte a)
    {
        r = g = b = a = 0;
        // 归一化用完整足迹（包括源之外的透明区），保证边缘像素 alpha < 1。
        var full = (u1 - u0) * (v1 - v0);
        if (full <= 0) return;
        var cx0 = Math.Max(0, u0);
        var cy0 = Math.Max(0, v0);
        var cx1 = Math.Min(sw, u1);
        var cy1 = Math.Min(sh, v1);
        if (cx1 <= cx0 || cy1 <= cy0) return;
        var x0 = (int)Math.Floor(cx0);
        var x1 = (int)Math.Ceiling(cx1);
        var y0 = (int)Math.Floor(cy0);
        var y1 = (int)Math.Ceiling(cy1);
        double sr = 0, sg = 0, sb = 0, sa = 0;
        for (var y = y0; y < y1; y++)
        {
            var wy = Math.Min(y + 1, cy1) - Math.Max(y, cy0);
            if (wy <= 0) continue;
            var rowOff = y * stride;
            for (var x = x0; x < x1; x++)
            {
                var wx = Math.Min(x + 1, cx1) - Math.Max(x, cx0);
                if (wx <= 0) continue;
                var wgt = wx * wy;
                var off = rowOff + x * 4;
                sr += src[off] * wgt;
                sg += src[off + 1] * wgt;
                sb += src[off + 2] * wgt;
                sa += src[off + 3] * wgt;
            }
        }
        r = (byte)Math.Clamp((int)Math.Round(sr / full, MidpointRounding.AwayFromZero), 0, 255);
        g = (byte)Math.Clamp((int)Math.Round(sg / full, MidpointRounding.AwayFromZero), 0, 255);
        b = (byte)Math.Clamp((int)Math.Round(sb / full, MidpointRounding.AwayFromZero), 0, 255);
        a = (byte)Math.Clamp((int)Math.Round(sa / full, MidpointRounding.AwayFromZero), 0, 255);
    }

    /// <summary>
    /// 复刻 images.ts withSvgSize + librsvg 栅格化：
    ///   targetMax = max(boxMmW,1) × (2×288dpi/25.4)，scale = max(1, min(4096/maxDim, targetMax/maxDim))。
    /// </summary>
    private SKImage? GetSvgRaster(string svg, SvgDoc doc, double boxWMm, out string? error)
    {
        error = null;
        var maxDim = Math.Max(doc.ViewW, doc.ViewH);
        if (!(maxDim > 0)) { error = "invalid SVG dimensions"; return null; }
        var targetMax = Math.Max(boxWMm, 1) * SvgHintPxPerMm;
        var scale = Math.Max(1.0, Math.Min(SvgMaxSide / maxDim, targetMax / maxDim));
        var w = Math.Max(1, (int)Math.Round(doc.ViewW * scale, MidpointRounding.AwayFromZero));
        var h = Math.Max(1, (int)Math.Round(doc.ViewH * scale, MidpointRounding.AwayFromZero));
        var key = (svg, w, h);
        if (_svgRasters.TryGetValue(key, out var cached))
        {
            if (cached is null) error = "SVG raster failed";
            return cached;
        }
        try
        {
            var info = new SKImageInfo(w, h, SKColorType.Rgba8888, SKAlphaType.Premul);
            using var surface = SKSurface.Create(info);
            if (surface is null) { error = "SVG raster surface failed"; return null; }
            surface.Canvas.Clear(SKColors.Transparent);
            SvgMini.Draw(
                surface.Canvas,
                doc,
                0,
                0,
                doc.ViewW,
                doc.ViewH,
                w / doc.ViewW,
                forceFill: true,
                drawText: _svgFonts is null ? null : DrawSvgText);
            var dumpDir = Environment.GetEnvironmentVariable("OPENPRINT_DUMP_SVG_RASTER");
            if (!string.IsNullOrEmpty(dumpDir))
            {
                using var img = surface.Snapshot();
                using var data = img.Encode(SKEncodedImageFormat.Png, 100);
                Directory.CreateDirectory(dumpDir);
                File.WriteAllBytes(Path.Combine(dumpDir, $"raster-{w}x{h}.png"), data.ToArray());
            }
            var image = surface.Snapshot();
            if (_svgRasters.Count > 64)
            {
                foreach (var img in _svgRasters.Values) img?.Dispose();
                _svgRasters.Clear();
            }
            _svgRasters[key] = image;
            return image;
        }
        catch (Exception ex)
        {
            error = ex.Message;
            _svgRasters[key] = null;
            return null;
        }
    }

    /// <summary>
    /// SVG &lt;text&gt;（二维码 showText caption）：canvas 已变换到 viewBox 坐标系，
    /// dpi 取 72 使 fontPx 与 SVG user unit 1:1；y 为 alphabetic 基线。
    /// </summary>
    private void DrawSvgText(SKCanvas canvas, SvgTextShape t)
    {
        if (_svgFonts is null || string.IsNullOrEmpty(t.Text) || t.Fill.Alpha == 0) return;
        var width = _svgFonts.MeasureLine(t.Text, t.FontSize, t.FontFamily, t.Bold, 72);
        var x = t.X - (t.Anchor == "middle" ? width / 2 : t.Anchor == "end" ? width : 0);
        _svgFonts.DrawText(canvas, t.Text, t.FontSize, t.FontFamily, t.Bold, t.Fill, x, t.Y, 72);
    }

    public static (double X, double Y, double W, double H) FitRect(
        double iw,
        double ih,
        double boxW,
        double boxH,
        string fit)
    {
        if (iw <= 0 || ih <= 0) return (0, 0, boxW, boxH);
        if (fit == "fill") return (0, 0, boxW, boxH);
        if (fit == "none") return (0, 0, iw, ih);
        var scale = fit == "cover" ? Math.Max(boxW / iw, boxH / ih) : Math.Min(boxW / iw, boxH / ih);
        var w = iw * scale;
        var h = ih * scale;
        return ((boxW - w) / 2, (boxH - h) / 2, w, h);
    }

    private SvgDoc? GetSvg(string svg, out string? error)
    {
        if (_svgs.TryGetValue(svg, out var cached))
        {
            error = _svgErrors.GetValueOrDefault(svg);
            return cached;
        }
        var doc = SvgMini.TryGet(svg, out error);
        if (_svgs.Count > 128) _svgs.Clear();
        _svgs[svg] = doc;
        _svgErrors[svg] = error;
        return doc;
    }

    private SKImage? GetImage(string src, out string? error)
    {
        if (_images.TryGetValue(src, out var cached))
        {
            error = _imageErrors.GetValueOrDefault(src);
            return cached;
        }
        try
        {
            var bytes = LoadImageBytes(src, out var mime, out error);
            if (bytes is null)
            {
                error ??= "image load failed";
                Cache(src, null, error);
                return null;
            }
            if (mime == "image/svg+xml")
            {
                var svgText = System.Text.Encoding.UTF8.GetString(bytes);
                var doc = SvgMini.TryGet(svgText, out var svgError);
                if (doc is null)
                {
                    error = svgError;
                    Cache(src, null, error);
                    return null;
                }
                var w = Math.Max(1, (int)Math.Ceiling(doc.ViewW));
                var h = Math.Max(1, (int)Math.Ceiling(doc.ViewH));
                var info = new SKImageInfo(w, h, SKColorType.Rgba8888, SKAlphaType.Premul);
                using var surface = SKSurface.Create(info);
                surface.Canvas.Clear(SKColors.Transparent);
                SvgMini.Draw(
                    surface.Canvas,
                    doc,
                    0,
                    0,
                    doc.ViewW,
                    doc.ViewH,
                    1.0,
                    drawText: _svgFonts is null ? null : DrawSvgText);
                var image = surface.Snapshot();
                Cache(src, image, null);
                return image;
            }
            var bitmap = SKBitmap.Decode(bytes);
            if (bitmap is null)
            {
                error = "bitmap decode failed";
                Cache(src, null, error);
                return null;
            }
            var img = SKImage.FromBitmap(bitmap);
            bitmap.Dispose();
            Cache(src, img, null);
            return img;
        }
        catch (Exception ex)
        {
            error = ex.Message;
            Cache(src, null, error);
            return null;
        }
    }

    private void Cache(string src, SKImage? image, string? error)
    {
        if (_images.Count > 200)
        {
            foreach (var img in _images.Values) img?.Dispose();
            _images.Clear();
            _imageErrors.Clear();
        }
        _images[src] = image;
        _imageErrors[src] = error;
    }

    private byte[]? LoadImageBytes(string src, out string? mime, out string? error)
    {
        error = null;
        mime = null;
        var data = Regex.Match(src, @"^data:([^;,]+);base64,(.*)$", RegexOptions.IgnoreCase | RegexOptions.Singleline);
        if (data.Success)
        {
            mime = data.Groups[1].Value.ToLowerInvariant();
            if (!IsDataImageMimeAllowed(mime))
            {
                error = $"data mime not allowed: {mime}";
                return null;
            }
            if (data.Groups[2].Value.Length > MaxImageBytes / 3 * 4 + 16)
            {
                error = "data image too large";
                return null;
            }
            try
            {
                var bytes = Convert.FromBase64String(data.Groups[2].Value);
                if (bytes.Length > MaxImageBytes)
                {
                    error = "data image too large";
                    return null;
                }
                return bytes;
            }
            catch (FormatException)
            {
                error = "invalid base64 image";
                return null;
            }
        }

        if (_httpClient is null)
        {
            error = "http image loading not configured";
            return null;
        }
        var uri = new Uri(src);
        for (var hop = 0; hop <= MaxRedirects; hop++)
        {
            if (!HostAllowed(uri, out var hostError))
            {
                error = hostError;
                return null;
            }
            var ips = Dns.GetHostAddresses(uri.Host);
            if (ips.Length == 0)
            {
                error = $"DNS resolved no address: {uri.Host}";
                return null;
            }
            if (ips.Any(IsPrivateOrLocal))
            {
                error = $"DNS resolves to private/loopback: {uri.Host}";
                return null;
            }
            using var req = new HttpRequestMessage(HttpMethod.Get, uri);
            using var resp = _httpClient.Send(req, HttpCompletionOption.ResponseHeadersRead);
            if ((int)resp.StatusCode is >= 300 and < 400)
            {
                var location = resp.Headers.Location;
                if (location is null)
                {
                    error = "redirect without Location";
                    return null;
                }
                uri = location.IsAbsoluteUri ? location : new Uri(uri, location);
                continue;
            }
            if (!resp.IsSuccessStatusCode)
            {
                error = $"http {(int)resp.StatusCode}";
                return null;
            }
            var contentType = resp.Content.Headers.ContentType?.MediaType?.ToLowerInvariant();
            if (contentType is null || !IsDataImageMimeAllowed(contentType))
            {
                error = $"unsupported content-type: {contentType ?? "none"}";
                return null;
            }
            using var stream = resp.Content.ReadAsStream();
            using var ms = new MemoryStream();
            var buffer = new byte[81920];
            int read;
            while ((read = stream.Read(buffer, 0, buffer.Length)) > 0)
            {
                if (ms.Length + read > MaxImageBytes)
                {
                    error = "http image too large";
                    return null;
                }
                ms.Write(buffer, 0, read);
            }
            mime = contentType;
            return ms.ToArray();
        }
        error = "too many redirects";
        return null;
    }

    /// <summary>段级 svg 的渲染尺寸（port of images.ts svgPartBox）。</summary>
    public static (double W, double H) SvgPartBox(RenderPartDto p, double innerW, double maxH)
    {
        var d = p.Meta?.Display;
        var cw = p.Meta?.ComputedW;
        var ch = p.Meta?.ComputedH;
        // 固定行高/合并单元格归一化后的钳制尺寸必须最优先，保证合并组里的二维码/条码不撑高行。
        var clampW = p.Meta?.ClampedW;
        var clampH = p.Meta?.ClampedH;
        double? w = null;
        double? h = null;
        if (clampW is not null || clampH is not null)
        {
            w = clampW;
            h = clampH;
        }
        else if (d?.WidthMm is not null && d.HeightMm is not null)
        {
            w = d.WidthMm.Value;
            h = d.HeightMm.Value;
        }
        else if (cw is not null && ch is not null)
        {
            w = cw.Value;
            h = ch.Value;
        }
        else if (d?.WidthMm is not null) w = d.WidthMm.Value;
        else if (d?.HeightMm is not null) h = d.HeightMm.Value;

        if (w is null && h is null)
        {
            var box = SvgMini.IntrinsicBox(p.Svg ?? "");
            if (box is not null)
            {
                w = box.Value.W;
                h = box.Value.H;
            }
        }
        if (w is null && h is not null)
        {
            var aspect = SvgMini.Aspect(p.Svg ?? "") ?? 1;
            w = h.Value * aspect;
        }
        if (h is null && w is not null)
        {
            var aspect = SvgMini.Aspect(p.Svg ?? "") ?? 1;
            h = w.Value / aspect;
        }
        if (w is not null) w = Math.Min(w.Value, innerW);
        if (h is not null && !(h > 0)) h = maxH;
        return (w ?? innerW, h ?? maxH);
    }
}
