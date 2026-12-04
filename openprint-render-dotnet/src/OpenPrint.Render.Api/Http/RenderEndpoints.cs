using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using OpenPrint.Render.Api.Contracts;
using OpenPrint.Render.Api.Rendering;

namespace OpenPrint.Render.Api.Http;

/// <summary>POST /render、POST /preview、GET /healthz。全部位于 HMAC 之后，没有匿名端点。</summary>
public static class RenderEndpoints
{
    private static readonly JsonSerializerOptions HealthJson = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
    };

    public static void Map(
        WebApplication app,
        HostOptions options,
        RenderHost host,
        ILogger logger)
    {
        app.MapGet("/healthz", context => HealthAsync(context, host));

        app.MapPost("/render", context =>
            HandleAsync(context, options, host, preview: false, logger));

        app.MapPost("/preview", context =>
            HandleAsync(context, options, host, preview: true, logger));

        app.MapFallback(context => ApiErrors.WriteAsync(
            context,
            404,
            "NOT_FOUND",
            $"未知端点: {context.Request.Method} {context.Request.Path}"));
    }

    private static async Task HandleAsync(
        HttpContext context,
        HostOptions options,
        RenderHost host,
        bool preview,
        ILogger logger)
    {
        if (!options.Enabled)
        {
            await ApiErrors.WriteAsync(
                context,
                503,
                "DISABLED",
                preview ? "原生预览已停用" : "原生出图已停用");
            return;
        }

        string? requestId = null;
        try
        {
            var body = context.Items.TryGetValue(RawBodyMiddleware.ItemKey, out var raw) && raw is byte[] bytes
                ? bytes
                : [];
            var payload = RenderRequestParser.Parse(body, preview);
            requestId = SafeRequestId(payload.RequestId);

            TemplateValidator.ValidateOrThrow(payload.TemplateJson);

            var etag = BuildEtag(payload, host.BundleSha256, host.FontProfileHash);
            if (EtagMatches(context.Request.Headers.IfNoneMatch.ToString(), etag))
            {
                await WriteNotModified(context, etag, preview, requestId);
                return;
            }

            // 缓存判断统一由 ExecuteAsync / ExecutePreviewAsync 负责：
            // /preview 必须先取代同会话旧请求再查缓存（preview-service.ts 顺序），
            // 端点层提前返回缓存会漏掉取代。
            var job = new RenderJob(
                payload.TemplateJson,
                payload.DataJson,
                payload.Dpi,
                payload.Format,
                payload.Quality,
                payload.PageIndex,
                payload.RequestId,
                etag.StartsWith('"') && etag.EndsWith('"') ? etag[1..^1] : etag,
                etag,
                DateTime.UtcNow);
            var output = preview
                ? await host.ExecutePreviewAsync(job, payload.SessionId!, context.RequestAborted)
                : await host.ExecuteAsync(job, context.RequestAborted);

            await WriteImage(context, output, preview, requestId);
        }
        catch (ApiException ex)
        {
            await ApiErrors.WriteAsync(context, ex, requestId);
        }
        catch (RenderFailureException ex)
        {
            await ApiErrors.WriteAsync(context, ex.StatusCode, ex.Code, ex.Message, requestId);
        }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested)
        {
            // 客户端断开：不写响应。
        }
        catch (OperationCanceledException)
        {
            await ApiErrors.WriteAsync(context, 504, "TIMEOUT", "渲染超时", requestId);
        }
        catch (Exception ex)
        {
            logger.LogError(
                ex,
                "request failed {Method} {Path} requestId={RequestId}",
                context.Request.Method,
                context.Request.Path.Value,
                requestId);
            await ApiErrors.WriteAsync(context, 500, "INTERNAL", "服务内部错误", requestId);
        }
    }

    private static async Task HealthAsync(HttpContext context, RenderHost host)
    {
        var health = host.Health();
        var payload = new
        {
            ok = health.Ok,
            enabled = health.Enabled,
            rendererVersion = health.RendererVersion,
            layoutSpecVersion = health.LayoutSpecVersion,
            bundle = new { sha256 = health.BundleSha256 },
            fonts = new
            {
                fontDir = health.FontDir,
                profileHash = health.FontProfileHash,
                manifestProfileHash = health.FontManifestProfileHash,
                files = health.FontFiles,
            },
            preview = new
            {
                queued = health.Preview.Queued,
                running = health.Preview.Running,
                waiting = health.Preview.Waiting,
                capacity = health.Preview.Capacity,
                cache = new { entries = health.PreviewCache.Entries, bytes = health.PreviewCache.Bytes },
            },
            render = new
            {
                queued = health.Render.Queued,
                running = health.Render.Running,
                waiting = health.Render.Waiting,
                capacity = health.Render.Capacity,
                cache = new { entries = health.RenderCache.Entries, bytes = health.RenderCache.Bytes },
            },
        };

        var bytes = JsonSerializer.SerializeToUtf8Bytes(payload, HealthJson);
        context.Response.StatusCode = StatusCodes.Status200OK;
        context.Response.ContentType = "application/json; charset=utf-8";
        context.Response.ContentLength = bytes.Length;
        context.Response.Headers.CacheControl = "no-store";
        await context.Response.Body.WriteAsync(bytes, context.RequestAborted);
    }

    private static async Task WriteImage(
        HttpContext context,
        RenderOutput output,
        bool preview,
        string? requestId)
    {
        var headers = context.Response.Headers;
        context.Response.StatusCode = StatusCodes.Status200OK;
        context.Response.ContentType = output.Mime;
        context.Response.ContentLength = output.Bytes.Length;
        context.Response.Headers.CacheControl = "private, no-cache";
        headers.ETag = output.Etag;
        headers["X-Renderer-Version"] = output.RendererVersion;
        headers["X-Layout-Spec-Version"] = output.LayoutSpecVersion;
        headers["X-Page-Index"] = output.PageIndex.ToString(CultureInfo.InvariantCulture);
        headers["X-Page-No"] = output.PageNo.ToString(CultureInfo.InvariantCulture);
        headers["X-Page-Count"] = output.PageCount.ToString(CultureInfo.InvariantCulture);
        headers["X-Render-Ms"] = ((int)Math.Round(output.TotalMs)).ToString(CultureInfo.InvariantCulture);
        if (preview)
        {
            headers["X-Preview-Cache"] = output.FromCache ? "hit" : "miss";
        }
        else
        {
            headers["X-Render-Channel"] = "print";
            headers["X-Render-Cache"] = output.FromCache ? "hit" : "miss";
        }
        if (!string.IsNullOrEmpty(requestId))
        {
            headers["X-Request-Id"] = requestId;
        }

        await context.Response.Body.WriteAsync(output.Bytes, context.RequestAborted);
    }

    private static Task WriteNotModified(
        HttpContext context,
        string etag,
        bool preview,
        string? requestId)
    {
        var headers = context.Response.Headers;
        context.Response.StatusCode = StatusCodes.Status304NotModified;
        context.Response.Headers.CacheControl = "private, no-cache";
        headers.ETag = etag;
        headers["X-Renderer-Version"] = VersionInfo.RendererVersion;
        headers["X-Layout-Spec-Version"] = VersionInfo.LayoutSpecVersion;
        if (preview)
        {
            headers["X-Preview-Cache"] = "hit";
        }
        else
        {
            headers["X-Render-Channel"] = "print";
            headers["X-Render-Cache"] = "hit";
        }
        if (!string.IsNullOrEmpty(requestId))
        {
            headers["X-Request-Id"] = requestId;
        }
        return Task.CompletedTask;
    }

    private static string BuildEtag(RenderRequestPayload request, string bundleSha256, string fontProfileHash)
    {
        var template = StableJson.CanonicalizeOrRaw(request.TemplateJson);
        var data = StableJson.CanonicalizeOrRaw(request.DataJson);
        var dpi = (request.Dpi ?? 192).ToString("R", CultureInfo.InvariantCulture);
        var quality = (request.Quality ?? 0.92).ToString("R", CultureInfo.InvariantCulture);
        var pageIndex = request.PageIndex?.ToString(CultureInfo.InvariantCulture) ?? "null";
        var format = request.Format ?? "png";
        var key = string.Join(
            '\n',
            VersionInfo.RendererVersion,
            VersionInfo.LayoutSpecVersion,
            bundleSha256,
            fontProfileHash,
            dpi,
            format,
            quality,
            pageIndex,
            template,
            data);
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key))).ToLowerInvariant();
        return $"\"{hash}\"";
    }

    private static bool EtagMatches(string ifNoneMatch, string etag)
    {
        if (string.IsNullOrWhiteSpace(ifNoneMatch)) return false;
        var target = etag.Trim().Trim('"');
        foreach (var part in ifNoneMatch.Split(','))
        {
            var candidate = part.Trim();
            if (candidate.StartsWith("W/", StringComparison.Ordinal)) candidate = candidate[2..];
            candidate = candidate.Trim('"');
            if (string.Equals(candidate, target, StringComparison.Ordinal)) return true;
        }
        return false;
    }

    private static string? SafeRequestId(string? raw)
    {
        if (string.IsNullOrEmpty(raw)) return null;
        var builder = new StringBuilder(Math.Min(raw.Length, 128));
        foreach (var ch in raw)
        {
            if (ch is < ' ' or > '~') return null;
            if (builder.Length >= 128) break;
            builder.Append(ch);
        }
        return builder.Length == 0 ? null : builder.ToString();
    }
}
