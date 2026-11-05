using System.Threading.Tasks;

namespace ReportDesigner.Api.Services;

/// <summary>
/// 打印数据临时存储(代替 URL 大数据传参)
///
/// 设计要点:
///   - 内存版: 单进程、零依赖,适合单机部署和开发
///   - 取一次即焚 (Take): 防止重复消费和泄漏
///   - 5 分钟 TTL: 防止 job 堆积占内存
///   - 进程崩溃 = 数据丢失, 生产请升级 Redis 版
/// </summary>
public interface IPrintJobStore
{
    /// <summary>
    /// 保存 JSON,返回 jobId
    /// </summary>
    /// <param name="json">业务 JSON 字符串</param>
    /// <param name="ttl">过期时间(默认 5 分钟)</param>
    Task<string> SaveAsync(string json, TimeSpan? ttl = null);

    /// <summary>
    /// 读取 JSON(取一次即删,防泄漏)
    /// </summary>
    /// <returns>JSON 字符串,过期/不存在/已消费返回 null</returns>
    Task<string?> TakeAsync(string jobId);
}
