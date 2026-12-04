using System.Text.Json;
using OpenPrint.Render.Api.Http;

namespace OpenPrint.Render.Api.Contracts;

public sealed record TemplateIssue(string Code, string Path, string Message);

/// <summary>
/// 发布期能力校验（native-renderer/src/capability/validate.ts 的 C# 移植）：
/// - 结构：document/type/page/sections；
/// - 控件类型：richtext / chart / math / signature 拒绝；
/// - 表格列/默认/单元格样式：fontFamily / italic 拒绝；
/// - rowSpan 跨段（表头/数据/静态尾行）或超出网格 → 拒绝；数据模板行的 rowSpan 引擎降为 1，不拒绝。
///
/// 网格行数与段划分按 layout-engine/table-cells.ts 的 buildDesignGrid 规则推导：
/// 数据表 = headerRows + 1 数据样例 + staticRows；布局网格 = headerRows + designRows（由
/// designRows / cells 行数 / 控件高度依次兜底，至少 1 行）。与 Node 不一致时以 Node 为准。
/// </summary>
public static class TemplateValidator
{
    private static readonly HashSet<string> UnsupportedControlTypes = new(StringComparer.Ordinal)
    {
        "richtext", "chart", "math", "signature",
    };

    private static readonly Dictionary<string, string> UnsupportedLabels = new(StringComparer.Ordinal)
    {
        ["richtext"] = "富文本",
        ["chart"] = "图表",
        ["math"] = "数学公式",
        ["signature"] = "电子签名",
    };

    private enum GridSegment
    {
        Header,
        Data,
        Static,
        Body,
    }

    public static void ValidateOrThrow(string templateJson)
    {
        JsonDocument document;
        try
        {
            document = JsonDocument.Parse(templateJson);
        }
        catch (JsonException ex)
        {
            throw new ApiException(422, "TEMPLATE_INVALID", $"模板 JSON 解析失败: {ex.Message}");
        }

        using (document)
        {
            var issues = new List<TemplateIssue>();
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object ||
                !root.TryGetProperty("document", out var doc) ||
                doc.ValueKind != JsonValueKind.Object)
            {
                throw new ApiException(422, "TEMPLATE_INVALID", "缺少 document");
            }

            var type = GetString(doc, "type");
            if (type != "report")
            {
                throw new ApiException(
                    422,
                    "TEMPLATE_INVALID",
                    $"不支持的文档类型: {type ?? "undefined"}");
            }

            if (!doc.TryGetProperty("page", out var page) ||
                page.ValueKind != JsonValueKind.Object ||
                !doc.TryGetProperty("sections", out var sections) ||
                sections.ValueKind != JsonValueKind.Array)
            {
                throw new ApiException(422, "TEMPLATE_INVALID", "缺少 page 或 sections");
            }

            var sectionIndex = 0;
            foreach (var section in sections.EnumerateArray())
            {
                if (section.ValueKind == JsonValueKind.Object &&
                    section.TryGetProperty("components", out var components) &&
                    components.ValueKind == JsonValueKind.Array)
                {
                    VisitComponents(components, $"sections[{sectionIndex}].components", issues);
                }
                sectionIndex++;
            }

            if (issues.Count == 0) return;

            var first = issues[0];
            var code = first.Code == "TEMPLATE_INVALID" ? "TEMPLATE_INVALID" : "TEMPLATE_UNSUPPORTED";
            var path = string.IsNullOrEmpty(first.Path) ? "" : $"{first.Path}: ";
            throw new ApiException(
                422,
                code,
                $"{issues.Count} 项不支持：{path}{first.Message}");
        }
    }

    private static void VisitComponents(JsonElement components, string basePath, List<TemplateIssue> issues)
    {
        var index = 0;
        foreach (var control in components.EnumerateArray())
        {
            var path = $"{basePath}[{index++}]";
            if (control.ValueKind != JsonValueKind.Object) continue;

            var type = GetString(control, "type");
            if (type is not null && UnsupportedControlTypes.Contains(type))
            {
                var label = UnsupportedLabels.TryGetValue(type, out var l) ? l : type;
                issues.Add(new TemplateIssue(
                    "TEMPLATE_UNSUPPORTED",
                    path,
                    $"不支持{label}控件（能力矩阵外）"));
                continue;
            }

            if (type == "table")
            {
                VisitTable(control, path, issues);
            }
            else if (type is "labelgrid" or "zone" &&
                     control.TryGetProperty("children", out var children) &&
                     children.ValueKind == JsonValueKind.Array)
            {
                VisitComponents(children, $"{path}.children", issues);
            }
        }
    }

    private static void VisitTable(JsonElement table, string path, List<TemplateIssue> issues)
    {
        var columns = new List<JsonElement>();
        if (table.TryGetProperty("columns", out var columnsElement) &&
            columnsElement.ValueKind == JsonValueKind.Array)
        {
            columns.AddRange(columnsElement.EnumerateArray());
            for (var i = 0; i < columns.Count; i++)
            {
                if (columns[i].ValueKind == JsonValueKind.Object &&
                    columns[i].TryGetProperty("style", out var style))
                {
                    CheckCellStyle(style, $"{path}.columns[{i}].style", issues);
                }
            }
        }

        if (table.TryGetProperty("options", out var options) &&
            options.ValueKind == JsonValueKind.Object &&
            options.TryGetProperty("defaultCellStyle", out var defaultStyle))
        {
            CheckCellStyle(defaultStyle, $"{path}.options.defaultCellStyle", issues);
        }

        var isData = IsDataTable(table);
        var headerRows = HeaderRowsOf(table, columns);
        var staticRows = isData ? Math.Max(0, GetInt(table, "staticRows") ?? 0) : 0;
        var bodyRows = isData ? 1 : LayoutBodyRows(table, headerRows);
        var rowCount = headerRows + bodyRows + staticRows;
        var colCount = Math.Max(1, columns.Count);

        var rawRows = new List<JsonElement>();
        if (table.TryGetProperty("cells", out var cells) && cells.ValueKind == JsonValueKind.Array)
        {
            rawRows.AddRange(cells.EnumerateArray());
        }

        for (var r = 0; r < rowCount; r++)
        {
            var segment = SegmentOf(isData, headerRows, r);
            JsonElement.ArrayEnumerator? rowCells = null;
            if (r < rawRows.Count && rawRows[r].ValueKind == JsonValueKind.Array)
            {
                rowCells = rawRows[r].EnumerateArray();
            }

            var cellIndex = 0;
            if (rowCells is { } enumerator)
            {
                foreach (var cell in enumerator)
                {
                    CheckGridCell(cell, r, cellIndex, segment, rowCount, headerRows, isData, path, issues);
                    cellIndex++;
                }
            }

            // 网格比原始 cells 宽时，缺失的格子是空白（无 style / rowSpan），无需补检。
        }
    }

    private static void CheckGridCell(
        JsonElement cell,
        int row,
        int column,
        GridSegment segment,
        int rowCount,
        int headerRows,
        bool isData,
        string path,
        List<TemplateIssue> issues)
    {
        if (cell.ValueKind != JsonValueKind.Object || IsBlankCell(cell)) return;
        var cellPath = $"{path}.cells[{row}][{column}]";

        if (cell.TryGetProperty("style", out var style))
        {
            CheckCellStyle(style, $"{cellPath}.style", issues);
        }

        var requestedSpan = GetInt(cell, "rowSpan") ?? 1;
        var span = Math.Max(1, requestedSpan);
        if (span <= 1) return;
        // 数据模板行的 rowSpan 引擎强制降为 1（layout-engine §2.1），不视为跨段。
        if (segment == GridSegment.Data) return;

        var end = row + span - 1;
        if (end >= rowCount)
        {
            issues.Add(new TemplateIssue(
                "TEMPLATE_UNSUPPORTED",
                $"{cellPath}.rowSpan",
                $"rowSpan={span} 超出表格网格（{rowCount} 行），运行期只能截断"));
            return;
        }

        for (var k = row + 1; k <= end; k++)
        {
            var other = SegmentOf(isData, headerRows, k);
            if (other != segment)
            {
                issues.Add(new TemplateIssue(
                    "TEMPLATE_UNSUPPORTED",
                    $"{cellPath}.rowSpan",
                    $"rowSpan 跨段（{SegmentName(segment)} → {SegmentName(other)}，行 {row}..{end}）：表头/数据/静态尾行不能合并"));
                break;
            }
        }
    }

    /// <summary>与 validate.ts 的 isBlankCell 一致：有 style/format/field/expression/segments/text 任一即非空。</summary>
    private static bool IsBlankCell(JsonElement cell)
    {
        if (cell.ValueKind != JsonValueKind.Object) return true;
        if (cell.TryGetProperty("segments", out var segments) &&
            segments.ValueKind == JsonValueKind.Array &&
            segments.GetArrayLength() > 0)
        {
            return false;
        }
        if (cell.TryGetProperty("text", out var text) &&
            text.ValueKind == JsonValueKind.String &&
            !string.IsNullOrWhiteSpace(text.GetString()))
        {
            return false;
        }
        foreach (var name in new[] { "field", "expression", "style", "format" })
        {
            if (cell.TryGetProperty(name, out var value) &&
                value.ValueKind is not (JsonValueKind.Null or JsonValueKind.Undefined))
            {
                return false;
            }
        }
        return true;
    }

    private static GridSegment SegmentOf(bool isData, int headerRows, int row)
    {
        if (row < headerRows) return GridSegment.Header;
        if (isData) return row == headerRows ? GridSegment.Data : GridSegment.Static;
        return GridSegment.Body;
    }

    private static string SegmentName(GridSegment segment) => segment switch
    {
        GridSegment.Header => "header",
        GridSegment.Data => "data",
        GridSegment.Static => "static",
        _ => "body",
    };

    /// <summary>table-cells.ts isDataTable：有非空 dataSource 或非空内嵌 data 数组。</summary>
    private static bool IsDataTable(JsonElement table)
    {
        if (table.TryGetProperty("dataSource", out var dataSource) &&
            dataSource.ValueKind == JsonValueKind.String &&
            !string.IsNullOrWhiteSpace(dataSource.GetString()))
        {
            return true;
        }
        return table.TryGetProperty("data", out var data) &&
               data.ValueKind == JsonValueKind.Array &&
               data.GetArrayLength() > 0;
    }

    /// <summary>table-cells.ts headerRowsOf：显式 headerRows 优先，否则任一列有标题 → 1 行。</summary>
    private static int HeaderRowsOf(JsonElement table, IReadOnlyList<JsonElement> columns)
    {
        if (GetInt(table, "headerRows") is { } explicitRows) return Math.Max(0, explicitRows);
        foreach (var column in columns)
        {
            if (column.ValueKind == JsonValueKind.Object &&
                column.TryGetProperty("title", out var title) &&
                title.ValueKind == JsonValueKind.String &&
                !string.IsNullOrEmpty(title.GetString()))
            {
                return 1;
            }
        }
        return 0;
    }

    /// <summary>table-cells.ts layoutBodyRows：designRows → cells 行数 → 控件高度，至少 1 行。</summary>
    private static int LayoutBodyRows(JsonElement table, int headerRows)
    {
        if (GetInt(table, "designRows") is { } designRows) return Math.Max(0, designRows);

        if (table.TryGetProperty("cells", out var cells) &&
            cells.ValueKind == JsonValueKind.Array &&
            cells.GetArrayLength() > 0)
        {
            return Math.Max(1, cells.GetArrayLength() - headerRows);
        }

        var rowHeight = 8.0;
        if (table.TryGetProperty("options", out var options) &&
            options.ValueKind == JsonValueKind.Object &&
            options.TryGetProperty("rowHeight", out var rowHeightElement) &&
            rowHeightElement.ValueKind == JsonValueKind.Number &&
            rowHeightElement.TryGetDouble(out var configuredRowHeight) &&
            double.IsFinite(configuredRowHeight))
        {
            rowHeight = configuredRowHeight;
        }
        rowHeight = Math.Max(4, rowHeight);

        var height = double.NaN;
        if (table.TryGetProperty("height", out var heightElement) &&
            heightElement.ValueKind == JsonValueKind.Number &&
            heightElement.TryGetDouble(out var configuredHeight))
        {
            height = configuredHeight;
        }
        var bodyHeight = Math.Max(0, height - headerRows * rowHeight);
        var rows = Math.Floor(bodyHeight / rowHeight);
        return double.IsFinite(rows) && rows >= 1 ? (int)rows : 1;
    }

    private static int? GetInt(JsonElement element, string name)
    {
        if (!element.TryGetProperty(name, out var value) || value.ValueKind != JsonValueKind.Number)
        {
            return null;
        }
        if (!value.TryGetDouble(out var number) || !double.IsFinite(number)) return null;
        // JS Math.floor 语义；负数保持负数，由调用方 Math.Max(0, ...)。
        var floored = Math.Floor(number);
        if (floored > int.MaxValue) return int.MaxValue;
        if (floored < int.MinValue) return int.MinValue;
        return (int)floored;
    }

    private static void CheckCellStyle(JsonElement style, string path, List<TemplateIssue> issues)
    {
        if (style.ValueKind != JsonValueKind.Object) return;

        var fontFamily = GetString(style, "fontFamily");
        if (!string.IsNullOrWhiteSpace(fontFamily))
        {
            issues.Add(new TemplateIssue(
                "TEMPLATE_UNSUPPORTED",
                $"{path}.fontFamily",
                "单元格含 fontFamily 自定义字体（决策 A：单元格只使用测量字体）"));
        }

        if (style.TryGetProperty("italic", out var italic) && italic.ValueKind == JsonValueKind.True)
        {
            issues.Add(new TemplateIssue(
                "TEMPLATE_UNSUPPORTED",
                $"{path}.italic",
                "单元格含 italic 斜体（单元格不支持）"));
        }
    }

    private static string? GetString(JsonElement element, string name)
    {
        if (!element.TryGetProperty(name, out var value) || value.ValueKind != JsonValueKind.String)
        {
            return null;
        }
        return value.GetString();
    }
}
