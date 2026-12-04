using System.Globalization;

namespace OpenPrint.Render.Api;

/// <summary>
/// 宿主配置。所有安全相关默认值都是 fail-closed：
/// - HMAC 密钥缺失或 &lt;32 字符 → 拒绝启动；
/// - bundle / font-map / 四个字体文件缺失 → 拒绝启动；
/// - 只监听 loopback（默认 127.0.0.1:18500）。
/// </summary>
public sealed class HostOptions
{
    public required string HmacSecret { get; init; }
    public required string Urls { get; init; }
    public required string FontDir { get; init; }
    public required string FontMapPath { get; init; }
    public required string BundlePath { get; init; }
    public string? BundleSha256Expected { get; init; }

    public bool Enabled { get; init; }
    public long MaxBodyBytes { get; init; }
    public long AuthMaxSkewMs { get; init; }

    public int PreviewTimeoutMs { get; init; }
    public int PreviewDebounceMs { get; init; }
    public int RenderTimeoutMs { get; init; }
    public int PreviewConcurrency { get; init; }
    public int RenderConcurrency { get; init; }
    public int PreviewQueueCapacity { get; init; }
    public int RenderQueueCapacity { get; init; }

    public int PreviewCacheTtlMs { get; init; }
    public int PreviewCacheMaxEntries { get; init; }
    public long PreviewCacheMaxBytes { get; init; }
    public int RenderCacheTtlMs { get; init; }
    public int RenderCacheMaxEntries { get; init; }
    public long RenderCacheMaxBytes { get; init; }

    private static readonly string[] RequiredFontFiles =
    [
        "NotoSansCJKsc-Regular.otf",
        "NotoSansCJKsc-Bold.otf",
        "NotoSerifCJKsc-Regular.otf",
        "NotoSerifCJKsc-Bold.otf",
    ];

    public static HostOptions Load(string contentRoot, string[] args)
    {
        _ = args;

        var secret = Environment.GetEnvironmentVariable("OPENPRINT_HMAC_SECRET");
        if (string.IsNullOrWhiteSpace(secret) || secret.Length < 32)
        {
            throw new InvalidOperationException(
                "OPENPRINT_HMAC_SECRET 缺失或过短（要求 ≥32 字符）。禁止匿名启动。");
        }

        var urls = Environment.GetEnvironmentVariable("OPENPRINT_URLS");
        if (string.IsNullOrWhiteSpace(urls)) urls = "http://127.0.0.1:18500";

        var fontDir = ResolveFontDir(contentRoot);
        var fontMap = ResolveFile(
            "OPENPRINT_FONT_MAP",
            contentRoot,
            "runtime/font-map.json",
            "poc/gate-d/font-map.json");
        var bundle = ResolveFile(
            "OPENPRINT_LAYOUT_BUNDLE",
            contentRoot,
            "runtime/layout/layout.bundle.js",
            "poc/gate-a/dist/layout.bundle.js");

        var bundleHash = Environment.GetEnvironmentVariable("OPENPRINT_LAYOUT_BUNDLE_SHA256");
        if (string.IsNullOrWhiteSpace(bundleHash))
        {
            var sidecar = Path.Combine(Path.GetDirectoryName(bundle)!, "layout.bundle.sha256");
            if (File.Exists(sidecar))
            {
                bundleHash = File.ReadAllText(sidecar).Trim();
            }
        }
        if (!string.IsNullOrWhiteSpace(bundleHash) && bundleHash.Length != 64)
        {
            throw new InvalidOperationException("OPENPRINT_LAYOUT_BUNDLE_SHA256 必须是 64 位 hex");
        }

        return new HostOptions
        {
            HmacSecret = secret,
            Urls = urls,
            FontDir = fontDir,
            FontMapPath = fontMap,
            BundlePath = bundle,
            BundleSha256Expected = string.IsNullOrWhiteSpace(bundleHash) ? null : bundleHash.ToLowerInvariant(),

            Enabled = ReadBool("OPENPRINT_RENDER_ENABLED", fallback: true),
            MaxBodyBytes = ReadLong("OPENPRINT_MAX_BODY_BYTES", 8L * 1024 * 1024, 1024, 64L * 1024 * 1024),
            AuthMaxSkewMs = ReadLong("OPENPRINT_AUTH_MAX_SKEW_MS", 5L * 60 * 1000, 1000, 60L * 60 * 1000),

            PreviewTimeoutMs = ReadInt("OPENPRINT_PREVIEW_TIMEOUT_MS", 5_000, 200, 120_000),
            PreviewDebounceMs = ReadInt("OPENPRINT_PREVIEW_DEBOUNCE_MS", 350, 0, 5_000),
            RenderTimeoutMs = ReadInt("OPENPRINT_RENDER_TIMEOUT_MS", 15_000, 200, 120_000),
            PreviewConcurrency = ReadInt("OPENPRINT_PREVIEW_CONCURRENCY", 1, 1, 8),
            RenderConcurrency = ReadInt("OPENPRINT_RENDER_CONCURRENCY", 2, 1, 8),
            PreviewQueueCapacity = ReadInt("OPENPRINT_PREVIEW_QUEUE", 64, 1, 4096),
            RenderQueueCapacity = ReadInt("OPENPRINT_RENDER_QUEUE", 64, 1, 4096),

            PreviewCacheTtlMs = ReadInt("OPENPRINT_PREVIEW_CACHE_TTL_MS", 60_000, 0, 24 * 60 * 60 * 1000),
            PreviewCacheMaxEntries = ReadInt("OPENPRINT_PREVIEW_CACHE_MAX_ENTRIES", 64, 0, 4096),
            PreviewCacheMaxBytes = ReadLong("OPENPRINT_PREVIEW_CACHE_MAX_BYTES", 64L * 1024 * 1024, 0, 2L * 1024 * 1024 * 1024),
            RenderCacheTtlMs = ReadInt("OPENPRINT_RENDER_CACHE_TTL_MS", 300_000, 0, 24 * 60 * 60 * 1000),
            RenderCacheMaxEntries = ReadInt("OPENPRINT_RENDER_CACHE_MAX_ENTRIES", 128, 0, 4096),
            RenderCacheMaxBytes = ReadLong("OPENPRINT_RENDER_CACHE_MAX_BYTES", 256L * 1024 * 1024, 0, 4L * 1024 * 1024 * 1024),
        };
    }

    private static string ResolveFontDir(string contentRoot)
    {
        var explicitDir = Environment.GetEnvironmentVariable("OPENPRINT_FONT_DIR");
        if (!string.IsNullOrWhiteSpace(explicitDir))
        {
            var dir = Path.GetFullPath(explicitDir, contentRoot);
            EnsureFonts(dir);
            return dir;
        }

        foreach (var dir in SearchUpwards(contentRoot, "runtime/fonts")
                     .Concat(SearchUpwards(AppContext.BaseDirectory, "runtime/fonts")))
        {
            if (Directory.Exists(dir))
            {
                EnsureFonts(dir);
                return dir;
            }
        }

        throw new InvalidOperationException(
            "字体目录不存在。设置 OPENPRINT_FONT_DIR，或在 runtime/fonts/ 放置四个 Noto CJK 字体。");
    }

    private static void EnsureFonts(string dir)
    {
        if (!Directory.Exists(dir)) throw new InvalidOperationException($"字体目录不存在: {dir}");
        var missing = RequiredFontFiles.Where(f => !File.Exists(Path.Combine(dir, f))).ToList();
        if (missing.Count > 0)
        {
            throw new InvalidOperationException(
                $"字体缺失（FONT_SETUP_FAILED）: {string.Join(", ", missing)}");
        }
        if (!File.Exists(Path.Combine(dir, "manifest.json")))
        {
            throw new InvalidOperationException($"字体清单缺失: {Path.Combine(dir, "manifest.json")}");
        }
    }

    private static string ResolveFile(string envName, string contentRoot, params string[] relativeCandidates)
    {
        var explicitPath = Environment.GetEnvironmentVariable(envName);
        if (!string.IsNullOrWhiteSpace(explicitPath))
        {
            var full = Path.GetFullPath(explicitPath, contentRoot);
            if (!File.Exists(full)) throw new InvalidOperationException($"{envName} 指向的文件不存在: {full}");
            return full;
        }

        foreach (var root in new[] { contentRoot, Directory.GetCurrentDirectory(), AppContext.BaseDirectory })
        {
            foreach (var relative in relativeCandidates)
            {
                foreach (var candidate in SearchUpwards(root, relative))
                {
                    if (File.Exists(candidate)) return Path.GetFullPath(candidate);
                }
            }
        }

        throw new InvalidOperationException(
            $"找不到 {relativeCandidates[0]}。设置 {envName}，或从 openprint-render-dotnet/ 目录启动。");
    }

    private static IEnumerable<string> SearchUpwards(string start, string relative)
    {
        DirectoryInfo? dir;
        try
        {
            dir = new DirectoryInfo(Path.GetFullPath(string.IsNullOrWhiteSpace(start) ? "." : start));
        }
        catch
        {
            yield break;
        }

        while (dir is not null)
        {
            yield return Path.Combine(dir.FullName, relative);
            dir = dir.Parent;
        }
    }

    private static int ReadInt(string name, int fallback, int min, int max)
    {
        var raw = Environment.GetEnvironmentVariable(name);
        if (string.IsNullOrWhiteSpace(raw)) return fallback;
        if (!int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var value))
        {
            throw new InvalidOperationException($"{name} 必须是整数，实际为 {raw}");
        }
        return Math.Clamp(value, min, max);
    }

    private static long ReadLong(string name, long fallback, long min, long max)
    {
        var raw = Environment.GetEnvironmentVariable(name);
        if (string.IsNullOrWhiteSpace(raw)) return fallback;
        if (!long.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var value))
        {
            throw new InvalidOperationException($"{name} 必须是整数，实际为 {raw}");
        }
        return Math.Clamp(value, min, max);
    }

    private static bool ReadBool(string name, bool fallback)
    {
        var raw = Environment.GetEnvironmentVariable(name);
        if (string.IsNullOrWhiteSpace(raw)) return fallback;
        return raw.Trim().ToLowerInvariant() switch
        {
            "1" or "true" or "yes" or "on" => true,
            "0" or "false" or "no" or "off" => false,
            _ => throw new InvalidOperationException($"{name} 必须是 true/false，实际为 {raw}"),
        };
    }
}
