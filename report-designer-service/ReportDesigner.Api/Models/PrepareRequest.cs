using System.Text.Json.Serialization;

namespace ReportDesigner.Api.Models;

public sealed class PrepareRequest
{
    /// <summary>MES 业务单据 ID</summary>
    [JsonPropertyName("reportId")]
    public string ReportId { get; set; } = "";

    /// <summary>报告类型(RawMaterial / FinishedProduct 等)</summary>
    [JsonPropertyName("reportType")]
    public string ReportType { get; set; } = "";

    /// <summary>指定模板 ID, 留空走 auto</summary>
    [JsonPropertyName("templateId")]
    public string? TemplateId { get; set; }

    /// <summary>是否自动触发浏览器打印对话框</summary>
    [JsonPropertyName("autoPrint")]
    public bool AutoPrint { get; set; } = true;
}
