using SkiaSharp;
using ZXing;
using ZXing.Common;

namespace GateD;

public sealed record ScanHit(string Text, string Format);

/// <summary>
/// 条码/二维码解码（仅验收用）—— ZXing.Net 0.16.11，从 SKBitmap BGRA 像素构造 Gray8 亮度源。
/// 不参与生产渲染，只用于 Gate D 的可扫性判定。
/// </summary>
public static class ScanDecoder
{
    public static List<ScanHit> DecodeAll(
        SKBitmap bitmap,
        IReadOnlyCollection<BarcodeFormat>? formats = null,
        string characterSet = "UTF-8")
    {
        if (bitmap.ColorType != SKColorType.Bgra8888)
        {
            throw new InvalidOperationException($"unexpected bitmap color type: {bitmap.ColorType}");
        }
        var (bytes, w, h) = ToLuminance(bitmap);
        var source = new RGBLuminanceSource(bytes, w, h, RGBLuminanceSource.BitmapFormat.Gray8);
        var options = new DecodingOptions
        {
            TryHarder = true,
            TryInverted = true,
            PossibleFormats = formats?.ToList(),
        };
        options.Hints[DecodeHintType.CHARACTER_SET] = characterSet;
        var reader = new BarcodeReaderGeneric { AutoRotate = false, Options = options };

        var hits = new List<ScanHit>();
        var multi = reader.DecodeMultiple(source);
        if (multi is { Length: > 0 })
        {
            foreach (var r in multi)
            {
                if (r?.Text is null) continue;
                hits.Add(new ScanHit(r.Text, r.BarcodeFormat.ToString()));
            }
        }
        if (hits.Count == 0)
        {
            var one = reader.Decode(source);
            if (one?.Text is not null)
            {
                hits.Add(new ScanHit(one.Text, one.BarcodeFormat.ToString()));
            }
        }
        return hits
            .GroupBy(x => (x.Text, x.Format))
            .Select(g => g.First())
            .ToList();
    }

    private static (byte[] Bytes, int W, int H) ToLuminance(SKBitmap bitmap)
    {
        var w = bitmap.Width;
        var h = bitmap.Height;
        var rowBytes = bitmap.RowBytes;
        var span = bitmap.GetPixelSpan();
        var bytes = new byte[w * h];
        for (var y = 0; y < h; y++)
        {
            var row = span.Slice(y * rowBytes, rowBytes);
            var dst = y * w;
            for (var x = 0; x < w; x++)
            {
                var i = x * 4;
                var b = row[i];
                var g = row[i + 1];
                var r = row[i + 2];
                bytes[dst + x] = (byte)((b * 114 + g * 587 + r * 299) >> 10);
            }
        }
        return (bytes, w, h);
    }
}
