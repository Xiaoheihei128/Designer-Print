using System;
using System.Text.Json;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Configuration;
using ReportDesigner.Api.Models;
using ReportDesigner.Api.Services;

namespace ReportDesigner.Api.Controllers;

[ApiController]
[Route("api/mes/print")]
public sealed class MesPrintController : ControllerBase
{
    private readonly IPrintJobStore _store;
    private readonly IConfiguration _config;

    public MesPrintController(IPrintJobStore store, IConfiguration config)
    {
        _store = store;
        _config = config;
    }

    /// <summary>
    /// 准备打印 —— MES 业务页调用
    ///
    /// 流程:
    ///   1. MES 业务库组装 JSON(此处 mock, 真实场景查 DB)
    ///   2. 存到 jobStore, 拿 jobId
    ///   3. Set-Cookie: mes_print_job=<jobId>
    ///   4. 拼 /print?jobId=xxx 完整 URL 返回
    ///
    /// MES 前端调这个接口, 然后 window.open(url), cookie 自动带过去
    /// </summary>
    [HttpPost("prepare")]
    public async Task<IActionResult> Prepare([FromBody] PrepareRequest req)
    {
        // 1. 组装 JSON —— 这里先用 mock, 真实场景换成查 MES 库
        var json = MockReportService.BuildJson(req.ReportId, req.ReportType);

        // 2. 存 jobStore
        var jobId = await _store.SaveAsync(json, TimeSpan.FromMinutes(5));

        // 3. Set-Cookie: 给新窗口 /print 用
        // SameSite=Lax: window.open 跳转需要带 cookie
        // HttpOnly: 防 XSS
        // Secure: 走 HTTPS
        // Path=/: 全站可见
        Response.Cookies.Append("mes_print_job", jobId, new CookieOptions
        {
            Path = "/",
            HttpOnly = true,
            Secure = Request.IsHttps,  // 开发环境 http 时不强制 Secure
            SameSite = SameSiteMode.Lax,
            MaxAge = TimeSpan.FromMinutes(5),
            IsEssential = true,         // 不需要 GDPR 同意
        });

        // 4. 拼 URL
        var baseUrl = _config["Print:BaseUrl"] ?? $"{Request.Scheme}://{Request.Host}";
        var templateId = string.IsNullOrEmpty(req.TemplateId) ? "auto" : req.TemplateId;
        var url = $"{baseUrl}/print" +
                  $"?mode=preview" +
                  $"&templateId={templateId}" +
                  $"&jobId={jobId}" +
                  $"&autoPrint={req.AutoPrint.ToString().ToLower()}";

        return Ok(new
        {
            jobId,
            url,
            size = json.Length,
            expiresIn = 300,
        });
    }

    /// <summary>
    /// 设计器拉数据 —— /print 路由启动时调这个
    ///
    /// 安全校验: cookie 里的 jobId 必须和 URL 上的 jobId 一致
    /// (防止 A 用户的 jobId 被 B 用户偷走)
    /// </summary>
    [HttpGet("job/{jobId}")]
    public async Task<IActionResult> GetJob(string jobId)
    {
        // 1. 比对 cookie 与 path jobId
        var cookieJobId = Request.Cookies["mes_print_job"];
        if (string.IsNullOrEmpty(cookieJobId))
        {
            return Unauthorized(new
            {
                code = "COOKIE_MISSING",
                message = "浏览器未携带 mes_print_job cookie(可能被禁用或跨域)"
            });
        }

        if (cookieJobId != jobId)
        {
            return Unauthorized(new
            {
                code = "JOB_MISMATCH",
                message = "URL jobId 与 cookie jobId 不匹配"
            });
        }

        // 2. 取一次即焚
        var json = await _store.TakeAsync(jobId);
        if (json is null)
        {
            return NotFound(new
            {
                code = "JOB_NOT_FOUND",
                message = "任务已过期或已被消费(每个 job 只能取一次)"
            });
        }

        // 3. 返回 JSON 字符串(设计器自己 parse)
        return Ok(new
        {
            jobId,
            data = json,
            size = json.Length,
        });
    }

    /// <summary>
    /// 健康检查 —— 监控内存 jobStore 状态
    /// </summary>
    [HttpGet("health")]
    public IActionResult Health()
    {
        int count = _store is MemoryPrintJobStore mem ? mem.Count : -1;
        return Ok(new
        {
            status = "ok",
            storeType = _store.GetType().Name,
            activeJobs = count,
        });
    }
}

/// <summary>
/// 临时的 mock 业务服务 —— 真实场景换成 MES 自己的 DB 查询
/// </summary>
internal static class MockReportService
{
    public static string BuildJson(string reportId, string reportType)
    {
        // 这里演示一条"原料检验报告"的固定数据
        // 真实实现: _db.RawMaterialReports.Where(r => r.Id == reportId)
        var payload = new
        {
            Header = new
            {
                ReportNo = reportId,
                ReportDate = "2026-08-12",
                Inspector = "张伟",
                Approver = "李明",
                SupplierName = "德之馨(上海)",
                SupplierCode = "SUP-2024-001",
                MaterialName = "香叶醇(天然)",
                MaterialCode = "MAT-RA-0021",
                BatchNo = "LOT-2026-08-001",
                Quantity = 50,
                Unit = "kg",
                ProductionDate = "2026-07-15",
                ExpiryDate = "2029-07-14",
                InspectionBasis = "GB/T 15046-2015",
                Result = "合格",
            },
            ReportItems = new[]
            {
                new {
                    AnalysisItem = "外观",
                    TestStandard = "无色至淡黄色透明液体",
                    FinalVal = "符合规定",
                    InspectionResultName = "合格",
                },
                new {
                    AnalysisItem = "香气",
                    TestStandard = "具有玫瑰样甜香",
                    FinalVal = "符合规定",
                    InspectionResultName = "合格",
                },
                new {
                    AnalysisItem = "含量(GC)",
                    TestStandard = "≥98.0%",
                    FinalVal = "99.2%",
                    InspectionResultName = "合格",
                },
            },
            Footer = new
            {
                Conclusion = "本产品经检验,符合标准要求,准予出厂。"
            }
        };

        return JsonSerializer.Serialize(payload);
    }
}
