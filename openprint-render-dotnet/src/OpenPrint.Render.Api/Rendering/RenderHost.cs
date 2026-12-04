using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using OpenPrint.Render.Api.Http;

namespace OpenPrint.Render.Api.Rendering;

public sealed record HostHealth(
    bool Ok,
    bool Enabled,
    string RendererVersion,
    string LayoutSpecVersion,
    string BundleSha256,
    string FontDir,
    string FontProfileHash,
    string FontManifestProfileHash,
    IReadOnlyList<string> FontFiles,
    (int Queued, int Running, int Waiting, int Capacity) Preview,
    (int Queued, int Running, int Waiting, int Capacity) Render,
    (int Entries, long Bytes) PreviewCache,
    (int Entries, long Bytes) RenderCache);

/// <summary>
/// 进程级渲染宿主：启动时完成 bundle/font/manifest 校验，之后只分派请求。
/// 没有浏览器/worker 回退；任一校验失败直接拒绝启动。
/// </summary>
public sealed class RenderHost : IAsyncDisposable
{
    private static readonly JsonSerializerOptions ManifestJson = new()
    {
        PropertyNameCaseInsensitive = true,
    };

    private readonly HostOptions _options;
    private readonly ILogger<RenderHost> _logger;
    private readonly LayoutScript _script;
    private readonly PreviewScheduler _previewScheduler;
    private readonly RenderQueue _renderQueue;
    private readonly RenderCache _previewCache;
    private readonly RenderCache _renderCache;
    private readonly string _fontManifestProfileHash;
    private readonly string _fontProfileHash;
    private readonly string _fontDir;
    private readonly string[] _fontFiles;

    public string BundleSha256 => _script.Sha256;
    public string FontProfileHash => _fontProfileHash;

    public RenderHost(
        HostOptions options,
        LayoutScript script,
        ILogger<RenderHost> logger,
        ILogger<RenderQueue> queueLogger,
        ILogger<PreviewScheduler> previewLogger)
    {
        _options = options;
        _logger = logger;
        _script = script;

        var previewWorkers = new List<RenderWorker>();
        var renderWorkers = new List<RenderWorker>();
        try
        {
            for (var i = 0; i < options.PreviewConcurrency; i++)
            {
                previewWorkers.Add(new RenderWorker(options.FontDir, options.FontMapPath, script));
            }
            for (var i = 0; i < options.RenderConcurrency; i++)
            {
                renderWorkers.Add(new RenderWorker(options.FontDir, options.FontMapPath, script));
            }

            var first = previewWorkers[0];
            _fontDir = first.FontDir;
            _fontProfileHash = first.FontProfileHash;
            _fontFiles = first.FontFiles.ToArray();
            _fontManifestProfileHash = VerifyFontManifest(_fontDir, first.Fonts);
        }
        catch
        {
            foreach (var worker in previewWorkers.Concat(renderWorkers)) worker.Dispose();
            throw;
        }

        _previewCache = new RenderCache(
            options.PreviewCacheTtlMs,
            options.PreviewCacheMaxEntries,
            options.PreviewCacheMaxBytes);
        _renderCache = new RenderCache(
            options.RenderCacheTtlMs,
            options.RenderCacheMaxEntries,
            options.RenderCacheMaxBytes);

        _previewScheduler = new PreviewScheduler(
            previewWorkers,
            options.PreviewDebounceMs,
            options.PreviewTimeoutMs,
            options.PreviewQueueCapacity,
            previewLogger);
        _renderQueue = new RenderQueue("render", renderWorkers, options.RenderQueueCapacity, queueLogger);

        _logger.LogInformation(
            "render host ready: bundle={BundleSha256} fonts={FontCount} fontProfile={FontProfileHash} " +
            "previewWorkers={PreviewWorkers} renderWorkers={RenderWorkers} enabled={Enabled}",
            _script.Sha256,
            _fontFiles.Length,
            _fontProfileHash,
            options.PreviewConcurrency,
            options.RenderConcurrency,
            options.Enabled);
    }

    /// <summary>/render（APP/打印）：独立队列，无会话概念、无去抖、无取代。</summary>
    public async Task<RenderOutput> ExecuteAsync(RenderJob job, CancellationToken requestAborted)
    {
        var cached = _renderCache.TryGet(job.Etag);
        if (cached is not null) return cached;

        var timeout = TimeSpan.FromMilliseconds(_options.RenderTimeoutMs);
        using var timeoutCts = new CancellationTokenSource(timeout);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(requestAborted, timeoutCts.Token);

        try
        {
            var output = await _renderQueue
                .SubmitAsync(job with { DeadlineUtc = DateTime.UtcNow.Add(timeout) }, linked.Token)
                .ConfigureAwait(false);
            _renderCache.Set(output);
            return output;
        }
        catch (OperationCanceledException) when (!requestAborted.IsCancellationRequested)
        {
            throw new ApiException(504, "TIMEOUT", $"出图超时（>{_options.RenderTimeoutMs}ms）");
        }
    }

    /// <summary>/preview（设计器）：按 sessionId 串行 + 忙会话去抖 + 新请求取代旧请求。</summary>
    public async Task<RenderOutput> ExecutePreviewAsync(
        RenderJob job,
        string sessionId,
        CancellationToken requestAborted)
    {
        // 与 preview-service.ts 顺序一致：先取代同会话旧请求，再查缓存。
        // 否则缓存命中不会取消旧请求，旧的过期预览仍可能返回 200 覆盖画布。
        _previewScheduler.Supersede(sessionId);
        var cached = _previewCache.TryGet(job.Etag);
        if (cached is not null) return cached;

        var timeout = TimeSpan.FromMilliseconds(_options.PreviewTimeoutMs);
        var output = await _previewScheduler
            .SubmitAsync(sessionId, job with { DeadlineUtc = DateTime.UtcNow.Add(timeout) }, requestAborted)
            .ConfigureAwait(false);
        _previewCache.Set(output);
        return output;
    }

    public HostHealth Health() => new(
        Ok: true,
        Enabled: _options.Enabled,
        RendererVersion: VersionInfo.RendererVersion,
        LayoutSpecVersion: VersionInfo.LayoutSpecVersion,
        BundleSha256: _script.Sha256,
        FontDir: _fontDir,
        FontProfileHash: _fontProfileHash,
        FontManifestProfileHash: _fontManifestProfileHash,
        FontFiles: _fontFiles,
        Preview: _previewScheduler.Stats(),
        Render: _renderQueue.Stats(),
        PreviewCache: _previewCache.Stats(),
        RenderCache: _renderCache.Stats());

    private static string VerifyFontManifest(string fontDir, IReadOnlyList<GateB.SkiaMeasurer.FontFile> loaded)
    {
        var manifestPath = Path.Combine(fontDir, "manifest.json");
        FontManifest? manifest;
        try
        {
            manifest = JsonSerializer.Deserialize<FontManifest>(File.ReadAllText(manifestPath), ManifestJson);
        }
        catch (Exception ex)
        {
            throw new InvalidOperationException($"字体清单解析失败: {manifestPath}: {ex.Message}");
        }

        if (manifest?.Fonts is null || manifest.Fonts.Count != 4)
        {
            throw new InvalidOperationException($"字体清单必须声明 4 个字体: {manifestPath}");
        }

        var loadedByFile = loaded.ToDictionary(f => f.File, StringComparer.Ordinal);
        foreach (var entry in manifest.Fonts)
        {
            if (string.IsNullOrWhiteSpace(entry.File) ||
                string.IsNullOrWhiteSpace(entry.Sha256) ||
                !loadedByFile.TryGetValue(entry.File, out var actual))
            {
                throw new InvalidOperationException($"字体清单条目无法匹配已加载字体: {entry.File}");
            }
            if (!string.Equals(actual.Sha256, entry.Sha256, StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidOperationException(
                    $"字体 SHA-256 不匹配（fail closed）: {entry.File}: 实际 {actual.Sha256}，清单 {entry.Sha256}");
            }
            if (entry.Bytes > 0 && actual.Bytes != entry.Bytes)
            {
                throw new InvalidOperationException(
                    $"字体字节数不匹配（fail closed）: {entry.File}: 实际 {actual.Bytes}，清单 {entry.Bytes}");
            }
            if (!string.IsNullOrWhiteSpace(entry.Family) &&
                !string.Equals(actual.Family, entry.Family, StringComparison.Ordinal))
            {
                throw new InvalidOperationException(
                    $"字体族名不匹配: {entry.File}: 实际 {actual.Family}，清单 {entry.Family}");
            }
            if (!string.IsNullOrWhiteSpace(entry.Weight) &&
                !string.Equals(actual.Weight, entry.Weight, StringComparison.Ordinal))
            {
                throw new InvalidOperationException(
                    $"字重不匹配: {entry.File}: 实际 {actual.Weight}，清单 {entry.Weight}");
            }
        }

        var profileText = string.Concat(manifest.Fonts
            .OrderBy(f => f.File, StringComparer.Ordinal)
            .Select(f => $"{f.File} {f.Sha256}\n"));
        var computed = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(profileText))).ToLowerInvariant();
        if (!string.IsNullOrWhiteSpace(manifest.ProfileHash) &&
            !string.Equals(computed, manifest.ProfileHash, StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException(
                $"字体 profileHash 不匹配（fail closed）：实际 {computed}，清单 {manifest.ProfileHash}");
        }
        return computed;
    }

    public async ValueTask DisposeAsync()
    {
        await _previewScheduler.DisposeAsync();
        await _renderQueue.DisposeAsync();
    }

    private sealed class FontManifest
    {
        public string? ProfileHash { get; set; }
        public List<FontManifestEntry>? Fonts { get; set; }
    }

    private sealed class FontManifestEntry
    {
        public string? File { get; set; }
        public string? Family { get; set; }
        public string? Weight { get; set; }
        public long Bytes { get; set; }
        public string? Sha256 { get; set; }
    }
}
