using System.Text.Json;
using System.Text.Json.Serialization;

namespace GateD;

/// <summary>LayoutResult 的绘制子集 DTO（字段与 report-designer layout-engine/types.ts 对齐）。</summary>
public sealed class LayoutResultDto
{
    public PageMetricsDto Metrics { get; set; } = new();
    public PageSetupDto Page { get; set; } = new();
    public List<LayoutPageDto> Pages { get; set; } = new();
    public List<LayoutWarningDto>? Warnings { get; set; }
    public string? LayoutSpecVersion { get; set; }
}

public sealed class LayoutWarningDto
{
    public string? Code { get; set; }
    public string? Message { get; set; }
}

public sealed class MarginDto
{
    public double Top { get; set; }
    public double Right { get; set; }
    public double Bottom { get; set; }
    public double Left { get; set; }
}

public sealed class PageMetricsDto
{
    public double PageWidth { get; set; }
    public double PageHeight { get; set; }
    public MarginDto? Margin { get; set; }
    public double ContentWidth { get; set; }
    public double ContentHeight { get; set; }
    public double HeaderHeight { get; set; }
    public double FooterHeight { get; set; }
    public double BodyHeight { get; set; }
}

public sealed class PageSetupDto
{
    public double Width { get; set; }
    public double Height { get; set; }
    public string? Unit { get; set; }
    public string? Orientation { get; set; }
    public MarginDto? Margin { get; set; }
    public string? BackgroundColor { get; set; }
    public WatermarkDto? Watermark { get; set; }
}

public sealed class WatermarkDto
{
    public bool Enabled { get; set; }
    public string? Text { get; set; }
    public string? Color { get; set; }
    public double FontSize { get; set; }
    public double Rotation { get; set; }
    public bool Tile { get; set; }
}

public sealed class GridLineDto
{
    public double Left { get; set; }
    public double Top { get; set; }
    public double Width { get; set; }
    public double Height { get; set; }
    public bool Solid { get; set; }
}

public sealed class LayoutPageDto
{
    public int Index { get; set; }
    public int PageNo { get; set; }
    public List<PlacedNodeDto> Header { get; set; } = new();
    public List<PlacedNodeDto> Body { get; set; } = new();
    public List<PlacedNodeDto> Footer { get; set; } = new();
    public List<GridLineDto>? GridLines { get; set; }
}

public sealed class PlacedNodeDto
{
    public string Kind { get; set; } = "";
    public string Id { get; set; } = "";
    public double Left { get; set; }
    public double Top { get; set; }
    public double Width { get; set; }
    public double Height { get; set; }
    public double? Angle { get; set; }
    public ResolvedContentDto? Content { get; set; }
    public JsonElement Control { get; set; }

    // table
    public List<TableColumnDto>? Columns { get; set; }
    public List<double>? ColumnWidths { get; set; }
    public List<RenderRowDto>? HeaderRows { get; set; }
    public List<RenderRowDto>? Rows { get; set; }
    public List<RenderRowDto>? FooterRows { get; set; }
    public bool? IsLastSlice { get; set; }

    public bool IsTable => Kind == "table";
}

public sealed class ResolvedContentDto
{
    public string Kind { get; set; } = "";
    public string? Text { get; set; }
    public string? Html { get; set; }
    public string? Src { get; set; }
    public string? Svg { get; set; }
    public string? Label { get; set; }
}

public sealed class TableColumnDto
{
    public string? Id { get; set; }
    public string? Title { get; set; }
    public double? Width { get; set; }
    public string? Align { get; set; }
    public string? HeaderAlign { get; set; }
    public double? CellPadding { get; set; }
}

public sealed class RenderRowDto
{
    public string Kind { get; set; } = "data";
    public double Height { get; set; }
    public double? ContentHeight { get; set; }
    public List<RenderCellDto> Cells { get; set; } = new();
    public int? DataIndex { get; set; }
    public string? FooterKind { get; set; }
    public bool? CantSplit { get; set; }
}

public sealed class RenderCellDto
{
    public string Text { get; set; } = "";
    public string? Align { get; set; }
    public int? ColSpan { get; set; }
    public int? RowSpan { get; set; }
    public bool? Consumed { get; set; }
    public bool? HasCode { get; set; }
    public string? Background { get; set; }
    public bool? Bold { get; set; }
    public double? FontSize { get; set; }
    public string? FontFamily { get; set; }
    public bool? Italic { get; set; }
    public bool? Underline { get; set; }
    public string? Color { get; set; }
    public string? Valign { get; set; }
    public string? Diagonal { get; set; }
    /// <summary>wrap（默认）| shrink（固定行高下缩字号单行）| clip（按行高裁切）。</summary>
    public string? TextOverflow { get; set; }
    /// <summary>clip 模式可视高度（mm），行高固定时 = 行高，合并组 = 组高。</summary>
    public double? ClipHeightMm { get; set; }
    public List<RenderPartDto>? Parts { get; set; }
}

public sealed class RenderPartDto
{
    public string Kind { get; set; } = "";
    public string? Text { get; set; }
    public string? Svg { get; set; }
    public string? Src { get; set; }
    public string? Alt { get; set; }
    public PartMetaDto? Meta { get; set; }
}

public sealed class PartMetaDto
{
    public SegmentDisplayDto? Display { get; set; }
    public string? Fit { get; set; }
    public double? ComputedW { get; set; }
    public double? ComputedH { get; set; }
    /// <summary>固定行高/合并单元格归一化后的钳制尺寸（优先于 display/computed）。</summary>
    public double? ClampedW { get; set; }
    public double? ClampedH { get; set; }
    public double? Aspect { get; set; }
    public string? Field { get; set; }
    public string? Value { get; set; }
    public string? FormatKind { get; set; }
    public string? Bcid { get; set; }
    public string? ErrorLevel { get; set; }
}

public sealed class SegmentDisplayDto
{
    public double? WidthMm { get; set; }
    public double? HeightMm { get; set; }
}

public static class JsonHelpers
{
    public static JsonElement Obj(JsonElement parent, string name) =>
        parent.ValueKind == JsonValueKind.Object && parent.TryGetProperty(name, out var v) ? v : default;

    public static string? Str(JsonElement parent, string name)
    {
        var v = Obj(parent, name);
        return v.ValueKind == JsonValueKind.String ? v.GetString() : null;
    }

    public static double? Num(JsonElement parent, string name)
    {
        var v = Obj(parent, name);
        return v.ValueKind == JsonValueKind.Number && v.TryGetDouble(out var d) ? d : null;
    }

    public static bool? Bool(JsonElement parent, string name)
    {
        var v = Obj(parent, name);
        return v.ValueKind switch
        {
            JsonValueKind.True => true,
            JsonValueKind.False => false,
            _ => null,
        };
    }

    public static IEnumerable<JsonElement> Arr(JsonElement parent, string name)
    {
        var v = Obj(parent, name);
        if (v.ValueKind != JsonValueKind.Array) yield break;
        foreach (var item in v.EnumerateArray()) yield return item;
    }
}
