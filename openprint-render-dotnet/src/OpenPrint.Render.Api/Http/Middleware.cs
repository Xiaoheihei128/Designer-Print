using System.Buffers;

namespace OpenPrint.Render.Api.Http;

/// <summary>
/// 读取并缓存原始请求体。HMAC 必须对**原始字节**验签，端点后续也只能解析这份字节。
/// 超过上限直接 413 BODY_TOO_LARGE，不进入鉴权/渲染。
/// </summary>
public sealed class RawBodyMiddleware
{
    public const string ItemKey = "OpenPrint.RawBody";

    private readonly RequestDelegate _next;
    private readonly HostOptions _options;

    public RawBodyMiddleware(RequestDelegate next, HostOptions options)
    {
        _next = next;
        _options = options;
    }

    public async Task InvokeAsync(HttpContext context)
    {
        if (context.Request.ContentLength is { } declared && declared > _options.MaxBodyBytes)
        {
            await ApiErrors.WriteAsync(
                context,
                StatusCodes.Status413PayloadTooLarge,
                "BODY_TOO_LARGE",
                $"请求体超过 {_options.MaxBodyBytes} 字节");
            return;
        }

        var initialCapacity = context.Request.ContentLength is > 0 and <= 256 * 1024
            ? (int)context.Request.ContentLength.Value
            : 16 * 1024;
        using var buffer = new MemoryStream(initialCapacity);
        var rented = ArrayPool<byte>.Shared.Rent(16 * 1024);
        try
        {
            while (true)
            {
                var read = await context.Request.Body.ReadAsync(rented, context.RequestAborted);
                if (read <= 0) break;
                if (buffer.Length + read > _options.MaxBodyBytes)
                {
                    await ApiErrors.WriteAsync(
                        context,
                        StatusCodes.Status413PayloadTooLarge,
                        "BODY_TOO_LARGE",
                        $"请求体超过 {_options.MaxBodyBytes} 字节");
                    return;
                }
                buffer.Write(rented, 0, read);
            }
        }
        catch (BadHttpRequestException ex)
        {
            await ApiErrors.WriteAsync(
                context,
                StatusCodes.Status413PayloadTooLarge,
                "BODY_TOO_LARGE",
                ex.Message);
            return;
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(rented);
        }

        context.Items[ItemKey] = buffer.ToArray();
        await _next(context);
    }
}

/// <summary>所有端点（含 /healthz）强制 HMAC；没有任何匿名分支。</summary>
public sealed class HmacMiddleware
{
    private readonly RequestDelegate _next;
    private readonly Hmac.HmacAuthenticator _authenticator;

    public HmacMiddleware(RequestDelegate next, Hmac.HmacAuthenticator authenticator)
    {
        _next = next;
        _authenticator = authenticator;
    }

    public async Task InvokeAsync(HttpContext context)
    {
        var body = context.Items.TryGetValue(RawBodyMiddleware.ItemKey, out var value) && value is byte[] bytes
            ? bytes
            : [];

        var auth = _authenticator.Verify(context.Request, body);
        if (!auth.Ok)
        {
            await ApiErrors.WriteAsync(context, StatusCodes.Status401Unauthorized, auth.Code, auth.Message);
            return;
        }

        await _next(context);
    }
}

/// <summary>兜底异常 → JSON 500；不把堆栈/模板内容回给调用方。</summary>
public sealed class ErrorHandlingMiddleware
{
    private readonly RequestDelegate _next;
    private readonly ILogger<ErrorHandlingMiddleware> _logger;

    public ErrorHandlingMiddleware(RequestDelegate next, ILogger<ErrorHandlingMiddleware> logger)
    {
        _next = next;
        _logger = logger;
    }

    public async Task InvokeAsync(HttpContext context)
    {
        try
        {
            await _next(context);
        }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested)
        {
            // 客户端断开，无需响应。
        }
        catch (Exception ex)
        {
            _logger.LogError(
                ex,
                "unhandled {Method} {Path}",
                context.Request.Method,
                context.Request.Path.Value);
            await ApiErrors.WriteAsync(
                context,
                StatusCodes.Status500InternalServerError,
                "INTERNAL",
                "服务内部错误");
        }
    }
}
