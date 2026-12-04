using System.Text.Json;

namespace OpenPrint.Render.Api.Http;

/// <summary>带稳定错误码的 API 异常；错误体与 native-renderer 契约一致。</summary>
public sealed class ApiException : Exception
{
    public int StatusCode { get; }
    public string Code { get; }
    public int? RetryAfterSeconds { get; }

    public ApiException(int statusCode, string code, string message, int? retryAfterSeconds = null)
        : base(message)
    {
        StatusCode = statusCode;
        Code = code;
        RetryAfterSeconds = retryAfterSeconds;
    }
}

public static class ApiErrors
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
    };

    public static async Task WriteAsync(
        HttpContext context,
        int statusCode,
        string code,
        string message,
        string? requestId = null,
        int? retryAfterSeconds = null)
    {
        if (context.Response.HasStarted) return;

        context.Response.Clear();
        context.Response.StatusCode = statusCode;
        context.Response.ContentType = "application/json; charset=utf-8";
        context.Response.Headers.CacheControl = "no-store";
        if (statusCode == StatusCodes.Status401Unauthorized)
        {
            context.Response.Headers.WWWAuthenticate = "HMAC";
        }
        if (retryAfterSeconds is not null)
        {
            context.Response.Headers.RetryAfter = retryAfterSeconds.Value.ToString();
        }
        if (!string.IsNullOrEmpty(requestId))
        {
            context.Response.Headers["X-Request-Id"] = requestId;
        }

        var payload = new
        {
            error = new
            {
                code,
                message,
                requestId,
            },
        };
        var bytes = JsonSerializer.SerializeToUtf8Bytes(payload, JsonOpts);
        context.Response.ContentLength = bytes.Length;
        try
        {
            await context.Response.Body.WriteAsync(bytes, context.RequestAborted);
        }
        catch (OperationCanceledException)
        {
            // 客户端已断开：没有可写的响应。
        }
    }

    public static Task WriteAsync(HttpContext context, ApiException exception, string? requestId = null)
        => WriteAsync(
            context,
            exception.StatusCode,
            exception.Code,
            exception.Message,
            requestId,
            exception.RetryAfterSeconds);
}
