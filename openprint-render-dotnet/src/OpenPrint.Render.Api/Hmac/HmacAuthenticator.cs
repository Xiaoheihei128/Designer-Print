using System.Collections.Concurrent;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Primitives;

namespace OpenPrint.Render.Api.Hmac;

public sealed record AuthResult(bool Ok, string Code, string Message)
{
    public static readonly AuthResult Success = new(true, "", "");
    public static AuthResult Fail(string code, string message) => new(false, code, message);
}

/// <summary>
/// 与 native-renderer/src/server/auth.ts 逐项一致的 HMAC 校验：
///   X-OpenPrint-Signature = lower(hex(HMAC-SHA256(secret,
///       ts + "\n" + nonce + "\n" + lower(hex(SHA256(rawBody))))))
/// 时间窗 ±5 分钟；nonce 一次性（窗口内重放拒绝）。没有匿名模式。
/// </summary>
public sealed class HmacAuthenticator
{
    public const string TimestampHeader = "X-OpenPrint-Timestamp";
    public const string NonceHeader = "X-OpenPrint-Nonce";
    public const string SignatureHeader = "X-OpenPrint-Signature";

    private static readonly Regex TimestampRe = new(@"^\d{13}$", RegexOptions.Compiled | RegexOptions.CultureInvariant);
    private static readonly Regex NonceRe = new(@"^[A-Za-z0-9_.:-]{8,128}$", RegexOptions.Compiled | RegexOptions.CultureInvariant);

    private readonly byte[] _secretBytes;
    private readonly long _maxSkewMs;
    private readonly ConcurrentDictionary<string, long> _nonces = new(StringComparer.Ordinal);
    private long _nextPruneAtMs;

    public HmacAuthenticator(HostOptions options)
    {
        _secretBytes = Encoding.UTF8.GetBytes(options.HmacSecret);
        _maxSkewMs = options.AuthMaxSkewMs;
    }

    public AuthResult Verify(HttpRequest request, ReadOnlySpan<byte> body)
    {
        var timestamp = GetHeader(request, TimestampHeader);
        var nonce = GetHeader(request, NonceHeader);
        var signature = GetHeader(request, SignatureHeader);
        if (timestamp is null || nonce is null || signature is null)
        {
            return AuthResult.Fail("AUTH_REQUIRED", "缺少签名头（BFF 必须签名，禁止匿名访问）");
        }

        if (!TimestampRe.IsMatch(timestamp))
        {
            return AuthResult.Fail("AUTH_INVALID", "时间戳格式非法（要求 epoch 毫秒）");
        }
        if (!NonceRe.IsMatch(nonce))
        {
            return AuthResult.Fail("AUTH_INVALID", "nonce 格式非法");
        }

        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (!long.TryParse(timestamp, NumberStyles.None, CultureInfo.InvariantCulture, out var ts))
        {
            return AuthResult.Fail("AUTH_INVALID", "时间戳格式非法（要求 epoch 毫秒）");
        }
        if (Math.Abs(now - ts) > _maxSkewMs)
        {
            return AuthResult.Fail(
                "AUTH_EXPIRED",
                $"时间戳超出允许窗口 ±{Math.Round(_maxSkewMs / 1000d, MidpointRounding.AwayFromZero)}s");
        }

        var expected = ComputeSignature(_secretBytes, timestamp, nonce, BodyHashHex(body));
        if (!FixedTimeHexEquals(expected, signature.ToLowerInvariant()))
        {
            return AuthResult.Fail("AUTH_INVALID", "签名不匹配");
        }

        PruneExpired(now);
        var expiresAt = ts + _maxSkewMs;
        while (true)
        {
            if (_nonces.TryGetValue(nonce, out var seen))
            {
                if (seen >= now)
                {
                    return AuthResult.Fail("AUTH_REPLAY", "nonce 已被使用（重放拒绝）");
                }
                if (_nonces.TryUpdate(nonce, expiresAt, seen)) return AuthResult.Success;
                continue;
            }
            if (_nonces.TryAdd(nonce, expiresAt)) return AuthResult.Success;
        }
    }

    public static string BodyHashHex(ReadOnlySpan<byte> body)
        => Convert.ToHexString(SHA256.HashData(body)).ToLowerInvariant();

    public static string ComputeSignature(byte[] secretBytes, string timestamp, string nonce, string bodyHashHex)
    {
        var message = Encoding.UTF8.GetBytes(timestamp + "\n" + nonce + "\n" + bodyHashHex);
        return Convert.ToHexString(HMACSHA256.HashData(secretBytes, message)).ToLowerInvariant();
    }

    public static string Sign(string secret, string timestamp, string nonce, ReadOnlySpan<byte> body)
        => ComputeSignature(Encoding.UTF8.GetBytes(secret), timestamp, nonce, BodyHashHex(body));

    private static string? GetHeader(HttpRequest request, string name)
    {
        if (!request.Headers.TryGetValue(name, out StringValues values) || values.Count == 0) return null;
        return values[0];
    }

    private static bool FixedTimeHexEquals(string expectedHex, string actualHex)
    {
        if (expectedHex.Length != actualHex.Length || expectedHex.Length == 0) return false;
        try
        {
            var expected = Convert.FromHexString(expectedHex);
            var actual = Convert.FromHexString(actualHex);
            return expected.Length == actual.Length &&
                   CryptographicOperations.FixedTimeEquals(expected, actual);
        }
        catch (FormatException)
        {
            return false;
        }
    }

    private void PruneExpired(long now)
    {
        if (Interlocked.Read(ref _nextPruneAtMs) > now) return;
        Interlocked.Exchange(ref _nextPruneAtMs, now + 60_000);
        foreach (var pair in _nonces)
        {
            if (pair.Value < now) _nonces.TryRemove(pair.Key, out _);
        }
    }
}
