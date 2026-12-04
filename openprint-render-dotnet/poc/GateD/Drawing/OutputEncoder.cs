using SkiaSharp;

namespace GateD;

/// <summary>
/// 输出预算与编码 —— 对齐 native-renderer/src/index.ts：
/// 单边 ≤32767px、面积 ≤250MPx、单页字节 ≤20MB、页数 ≤50；
/// 含条码/二维码的模板强制 PNG。
/// </summary>
public static class OutputEncoder
{
    public const int MaxSidePx = 32767;
    public const long MaxAreaPx = 250_000_000;
    public const int MaxBytes = 20 * 1024 * 1024;
    public const int MaxPages = 50;

    public static bool LayoutHasCodes(LayoutResultDto result)
    {
        static bool NodeHas(PlacedNodeDto n)
        {
            if (n.IsTable)
            {
                var rows = new List<RenderRowDto>();
                rows.AddRange(n.HeaderRows ?? []);
                rows.AddRange(n.Rows ?? []);
                rows.AddRange(n.FooterRows ?? []);
                return rows.Any(r => r.Cells.Any(c => (c.Parts ?? []).Any(p => p.Kind == "svg")));
            }
            return n.Content?.Kind == "svg";
        }

        return result.Pages.Any(p =>
            p.Header.Any(NodeHas) || p.Body.Any(NodeHas) || p.Footer.Any(NodeHas));
    }

    public static void AssertOutputBudget(LayoutResultDto result, int dpi, int pageCount)
    {
        if (pageCount > MaxPages)
        {
            throw new GateDRenderException("RENDER_TOO_LARGE", $"页数 {pageCount} 超过上限 {MaxPages}");
        }
        var pxPerMm = dpi / 25.4;
        var w = PageRenderer.JsRound(result.Metrics.PageWidth * pxPerMm);
        var h = PageRenderer.JsRound(result.Metrics.PageHeight * pxPerMm);
        if (w > MaxSidePx || h > MaxSidePx)
        {
            throw new GateDRenderException("RENDER_TOO_LARGE", $"页面 {w}×{h}px 超过单边上限 {MaxSidePx}（dpi={dpi}）");
        }
        if ((long)w * h > MaxAreaPx)
        {
            throw new GateDRenderException("RENDER_TOO_LARGE", $"页面 {w}×{h}px 超过面积上限 250MPx（dpi={dpi}）");
        }
    }

    /// <summary>请求 jpeg 但模板含码 → 强制 png（与 Node 完全一致）。</summary>
    public static string ResolveFormat(string? requested, LayoutResultDto layout)
    {
        var format = string.IsNullOrEmpty(requested) ? "png" : requested;
        return format == "jpeg" && LayoutHasCodes(layout) ? "png" : format;
    }

    public static byte[] Encode(RenderedPage page, string format = "png", int quality = 92)
    {
        using var image = SKImage.FromBitmap(page.Bitmap);
        using var data = format == "jpeg"
            ? image.Encode(SKEncodedImageFormat.Jpeg, Math.Clamp(quality, 1, 100))
            : image.Encode(SKEncodedImageFormat.Png, 100);
        if (data is null) throw new GateDRenderException("RENDER_FAILED", "image encode returned null");
        var bytes = data.ToArray();
        if (bytes.Length > MaxBytes)
        {
            throw new GateDRenderException(
                "RENDER_TOO_LARGE",
                $"单页 {bytes.Length} 字节超过上限 {MaxBytes}（page {page.Index}）");
        }
        return bytes;
    }
}
