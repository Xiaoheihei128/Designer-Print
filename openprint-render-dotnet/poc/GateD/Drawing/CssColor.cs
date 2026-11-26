using System.Globalization;
using SkiaSharp;

namespace GateD;

/// <summary>CSS 颜色解析（模板实际使用 #hex / rgba / 少量命名色）。无法解析时返回 fallback。</summary>
public static class CssColor
{
    private static readonly Dictionary<string, SKColor> Named = new(StringComparer.OrdinalIgnoreCase)
    {
        ["transparent"] = SKColors.Transparent,
        ["black"] = SKColors.Black,
        ["white"] = SKColors.White,
        ["red"] = new SKColor(255, 0, 0),
        ["green"] = new SKColor(0, 128, 0),
        ["blue"] = new SKColor(0, 0, 255),
        ["gray"] = new SKColor(128, 128, 128),
        ["grey"] = new SKColor(128, 128, 128),
        ["silver"] = new SKColor(192, 192, 192),
        ["yellow"] = new SKColor(255, 255, 0),
        ["orange"] = new SKColor(255, 165, 0),
        ["purple"] = new SKColor(128, 0, 128),
    };

    public static SKColor Parse(string? value, SKColor fallback)
    {
        if (string.IsNullOrWhiteSpace(value)) return fallback;
        var s = value.Trim();
        if (Named.TryGetValue(s, out var named)) return named;
        if (s.StartsWith('#')) return ParseHex(s, fallback);
        if (s.StartsWith("rgb", StringComparison.OrdinalIgnoreCase)) return ParseRgb(s, fallback);
        return fallback;
    }

    public static bool IsTransparent(string? value)
    {
        var s = value?.Trim();
        if (string.IsNullOrEmpty(s)) return true;
        if (s.Equals("transparent", StringComparison.OrdinalIgnoreCase)) return true;
        return s.StartsWith('#') && s.Length is 5 or 9 && ParseHex(s, SKColors.Black).Alpha == 0;
    }

    private static SKColor ParseHex(string s, SKColor fallback)
    {
        var h = s[1..];
        static int Hex(string v) => int.Parse(v, NumberStyles.HexNumber, CultureInfo.InvariantCulture);
        try
        {
            return h.Length switch
            {
                3 => new SKColor((byte)(Hex(h[..1]) * 17), (byte)(Hex(h[1..2]) * 17), (byte)(Hex(h[2..3]) * 17)),
                4 => new SKColor((byte)(Hex(h[..1]) * 17), (byte)(Hex(h[1..2]) * 17), (byte)(Hex(h[2..3]) * 17), (byte)(Hex(h[3..4]) * 17)),
                6 => new SKColor((byte)Hex(h[..2]), (byte)Hex(h[2..4]), (byte)Hex(h[4..6])),
                8 => new SKColor((byte)Hex(h[..2]), (byte)Hex(h[2..4]), (byte)Hex(h[4..6]), (byte)Hex(h[6..8])),
                _ => fallback,
            };
        }
        catch
        {
            return fallback;
        }
    }

    private static SKColor ParseRgb(string s, SKColor fallback)
    {
        var open = s.IndexOf('(');
        var close = s.LastIndexOf(')');
        if (open < 0 || close <= open) return fallback;
        var parts = s[(open + 1)..close]
            .Split([',', '/', ' '], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (parts.Length < 3) return fallback;
        try
        {
            static byte Channel(string raw)
            {
                return raw.EndsWith('%')
                    ? (byte)Math.Round(Math.Clamp(double.Parse(raw[..^1], CultureInfo.InvariantCulture) * 2.55, 0, 255))
                    : (byte)Math.Clamp(double.Parse(raw, CultureInfo.InvariantCulture), 0, 255);
            }
            var a = parts.Length >= 4
                ? (byte)Math.Round(Math.Clamp(
                    parts[3].EndsWith('%')
                        ? double.Parse(parts[3][..^1], CultureInfo.InvariantCulture) / 100
                        : double.Parse(parts[3], CultureInfo.InvariantCulture), 0, 1) * 255)
                : (byte)255;
            return new SKColor(Channel(parts[0]), Channel(parts[1]), Channel(parts[2]), a);
        }
        catch
        {
            return fallback;
        }
    }
}
