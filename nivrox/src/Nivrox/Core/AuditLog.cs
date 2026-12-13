using System.Text.Json;

namespace Nivrox.Core;

public sealed record AuditEntry(DateTimeOffset Time, string User, string Action, string Target, bool Ok, string? Detail);

/// <summary>Append-only record of every change made from the console (JSON lines in /data).</summary>
public sealed class AuditLog(IConfiguration config)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly SemaphoreSlim _lock = new(1, 1);
    private string PathName => Path.Combine(config["DATA_DIR"] ?? "/data", "audit.jsonl");

    public async Task WriteAsync(string user, string action, string target, bool ok, string? detail = null)
    {
        var line = JsonSerializer.Serialize(new AuditEntry(DateTimeOffset.UtcNow, user, action, target, ok, detail), Json);
        await _lock.WaitAsync();
        try { await File.AppendAllTextAsync(PathName, line + Environment.NewLine); }
        finally { _lock.Release(); }
    }

    public async Task<IReadOnlyList<AuditEntry>> ReadLatestAsync(int max = 300)
    {
        if (!File.Exists(PathName)) return [];
        var lines = await File.ReadAllLinesAsync(PathName);
        return Enumerable.Reverse(lines).Take(max)  // Enumerable.Reverse: in C# 14, array.Reverse() binds to the in-place span version
            .Select(l => { try { return JsonSerializer.Deserialize<AuditEntry>(l, Json); } catch { return null; } })
            .OfType<AuditEntry>()
            .ToList();
    }
}
