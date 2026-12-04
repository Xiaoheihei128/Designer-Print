using System.Text.Json;
using OpenPrint.Render.Api.Http;

namespace OpenPrint.Render.Api.Contracts;

public sealed record RenderRequestPayload(
    string TemplateJson,
    string DataJson,
    double? Dpi,
    string? Format,
    double? Quality,
    int? PageIndex,
    string? SessionId,
    string? RequestId);

/// <summary>
/// 请求体解析 —— 字段规则与 native-renderer/src/server/http.ts 的 parseCommonPayload /
/// parsePayload 对齐；template 既接受对象也接受 JSON 字符串（UMC 传字符串快照）。
/// </summary>
public static class RenderRequestParser
{
    private const int MaxSessionIdLength = 128;
    private const int MaxRequestIdLength = 128;

    public static RenderRequestPayload Parse(ReadOnlyMemory<byte> body, bool requireSession)
    {
        JsonDocument document;
        try
        {
            document = JsonDocument.Parse(body);
        }
        catch (JsonException ex)
        {
            throw new ApiException(400, "BAD_REQUEST", $"请求体不是合法 JSON: {ex.Message}");
        }

        using (document)
        {
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                throw new ApiException(400, "BAD_REQUEST", "请求体必须是 JSON 对象");
            }

            var requestId = OptionalString(root, "requestId", MaxRequestIdLength);
            var sessionId = requireSession
                ? RequiredSessionId(root)
                : OptionalString(root, "sessionId", MaxSessionIdLength, validate: false);

            if (!root.TryGetProperty("template", out var template) ||
                template.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined)
            {
                throw new ApiException(400, "BAD_REQUEST", "template 必填（TemplateData 对象或 JSON 字符串）");
            }

            string templateJson;
            if (template.ValueKind == JsonValueKind.String)
            {
                templateJson = template.GetString() ?? "";
            }
            else if (template.ValueKind == JsonValueKind.Object)
            {
                templateJson = template.GetRawText();
            }
            else
            {
                throw new ApiException(400, "BAD_REQUEST", "template 必须是对象或 JSON 字符串");
            }

            var dataJson = "{}";
            if (root.TryGetProperty("data", out var data) && data.ValueKind != JsonValueKind.Null)
            {
                if (data.ValueKind != JsonValueKind.Object)
                {
                    throw new ApiException(400, "BAD_REQUEST", "data 必须是对象");
                }
                dataJson = data.GetRawText();
            }

            double? dpi = null;
            if (root.TryGetProperty("dpi", out var dpiElement) && dpiElement.ValueKind != JsonValueKind.Null)
            {
                if (dpiElement.ValueKind != JsonValueKind.Number || !dpiElement.TryGetDouble(out var dpiValue))
                {
                    throw new ApiException(400, "BAD_REQUEST", "dpi 必须是数字");
                }
                if (!double.IsFinite(dpiValue))
                {
                    throw new ApiException(400, "BAD_REQUEST", "dpi 必须是有限数字");
                }
                dpi = dpiValue;
            }

            string? format = null;
            if (root.TryGetProperty("format", out var formatElement) && formatElement.ValueKind != JsonValueKind.Null)
            {
                if (formatElement.ValueKind != JsonValueKind.String)
                {
                    throw new ApiException(400, "BAD_REQUEST", "format 只能是 'png' / 'jpeg'");
                }
                format = formatElement.GetString();
                if (format is not ("png" or "jpeg"))
                {
                    throw new ApiException(400, "BAD_REQUEST", "format 只能是 'png' / 'jpeg'");
                }
            }

            double? quality = null;
            if (root.TryGetProperty("quality", out var qualityElement) && qualityElement.ValueKind != JsonValueKind.Null)
            {
                if (qualityElement.ValueKind != JsonValueKind.Number ||
                    !qualityElement.TryGetDouble(out var qualityValue) ||
                    !double.IsFinite(qualityValue) ||
                    qualityValue < 0 ||
                    qualityValue > 1)
                {
                    throw new ApiException(400, "BAD_REQUEST", "quality 必须在 [0,1]");
                }
                quality = qualityValue;
            }

            int? pageIndex = null;
            if (root.TryGetProperty("pageIndex", out var pageElement) && pageElement.ValueKind != JsonValueKind.Null)
            {
                if (pageElement.ValueKind != JsonValueKind.Number ||
                    !pageElement.TryGetInt32(out var pageValue) ||
                    pageValue < 0)
                {
                    throw new ApiException(400, "BAD_REQUEST", "pageIndex 必须是非负整数（0-based）");
                }
                pageIndex = pageValue;
            }

            return new RenderRequestPayload(
                templateJson,
                dataJson,
                dpi,
                format,
                quality,
                pageIndex,
                sessionId,
                requestId);
        }
    }

    private static string RequiredSessionId(JsonElement root)
    {
        if (!root.TryGetProperty("sessionId", out var element) ||
            element.ValueKind != JsonValueKind.String)
        {
            throw new ApiException(400, "BAD_REQUEST", $"sessionId 必填（1..{MaxSessionIdLength} 字符）");
        }
        var sessionId = element.GetString() ?? "";
        if (sessionId.Length is 0 or > MaxSessionIdLength)
        {
            throw new ApiException(400, "BAD_REQUEST", $"sessionId 必填（1..{MaxSessionIdLength} 字符）");
        }
        return sessionId;
    }

    private static string? OptionalString(
        JsonElement root,
        string name,
        int maxLength,
        bool validate = true)
    {
        if (!root.TryGetProperty(name, out var element) || element.ValueKind == JsonValueKind.Null)
        {
            return null;
        }
        if (element.ValueKind != JsonValueKind.String)
        {
            if (!validate) return null;
            throw new ApiException(400, "BAD_REQUEST", $"{name} 必须是不超过 {maxLength} 字符的字符串");
        }
        var value = element.GetString() ?? "";
        if (validate && value.Length > maxLength)
        {
            throw new ApiException(400, "BAD_REQUEST", $"{name} 必须是不超过 {maxLength} 字符的字符串");
        }
        return value;
    }
}
