using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Nivrox.Core;

namespace Nivrox.Integrations;

/// <summary>
/// DNS zones and records through Cloudflare's API v4. Create an API token with only
/// Zone → DNS → Edit and Zone → Zone → Read, limited to the zones NCC should manage.
/// </summary>
public sealed class CloudflareDns(IHttpClientFactory http, IConfiguration config) : IDnsProvider
{
    public const string HttpClientName = "cloudflare";
    public const string BaseUrl = "https://api.cloudflare.com/client/v4/";
    private const int ZonesPerPage = 50;
    private const int RecordsPerPage = 500;
    private const int MaxPages = 40;

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
    };

    public string Name => "Cloudflare";
    public string IconSlug => "cloudflare";
    public string Category => "DNS";
    public bool IsConfigured => !string.IsNullOrWhiteSpace(config["CLOUDFLARE_API_TOKEN"]);

    private HttpClient Client => http.CreateClient(HttpClientName);

    private sealed record CfError(int Code, string Message);
    private sealed record CfPageInfo(int Page, int TotalPages);
    private sealed record CfEnvelope<T>(bool Success, CfError[]? Errors, T? Result, CfPageInfo? ResultInfo);
    private sealed record CfZone(string Id, string Name, string Status);
    private sealed record CfRecord(
        string Id, string Type, string Name, string Content, int Ttl,
        bool? Proxied, bool? Proxiable, int? Priority, string? Comment);
    private sealed record CfRecordBody(string Type, string Name, string Content, int Ttl, bool? Proxied, int? Priority, string? Comment);

    /// <summary>Reads Cloudflare's envelope; its error messages become the exception text the console shows.</summary>
    private static async Task<CfEnvelope<T>> Read<T>(HttpResponseMessage res, CancellationToken ct)
    {
        CfEnvelope<T>? body = null;
        try { body = await res.Content.ReadFromJsonAsync<CfEnvelope<T>>(Json, ct); }
        catch (JsonException) { }
        if (res.IsSuccessStatusCode && body is { Success: true }) return body;

        var message = body?.Errors is { Length: > 0 } errors
            ? string.Join("; ", errors.Select(e => $"{e.Message} ({e.Code})"))
            : $"Cloudflare returned {(int)res.StatusCode} {res.ReasonPhrase}";
        // 400/404/409 are about the request itself; auth and server errors are about the integration
        throw res.StatusCode is HttpStatusCode.BadRequest or HttpStatusCode.NotFound or HttpStatusCode.Conflict
            ? new ArgumentException(message)
            : new InvalidOperationException(message);
    }

    private async Task<List<T>> GetAllPages<T>(string path, int perPage, CancellationToken ct)
    {
        var items = new List<T>();
        for (var page = 1; page <= MaxPages; page++)
        {
            var sep = path.Contains('?') ? '&' : '?';
            var env = await Read<List<T>>(await Client.GetAsync($"{path}{sep}page={page}&per_page={perPage}", ct), ct);
            items.AddRange(env.Result ?? []);
            if (env.ResultInfo is null || page >= env.ResultInfo.TotalPages) break;
        }
        return items;
    }

    private static DnsRecord Map(CfRecord r) =>
        new(r.Id, r.Type, r.Name, r.Content, r.Ttl, r.Proxied, r.Proxiable ?? false, r.Priority, r.Comment);

    private static CfRecordBody Body(DnsRecordInput r) =>
        new(r.Type, r.Name, r.Content, r.Ttl, r.Proxied, r.Type == "MX" ? r.Priority : null,
            string.IsNullOrWhiteSpace(r.Comment) ? null : r.Comment);

    private static string Zone(string zoneId) => $"zones/{Uri.EscapeDataString(zoneId)}/dns_records";

    public async Task<IReadOnlyList<DnsZone>> GetZonesAsync(CancellationToken ct = default) =>
        (await GetAllPages<CfZone>("zones", ZonesPerPage, ct))
            .Select(z => new DnsZone(z.Id, z.Name, z.Status))
            .OrderBy(z => z.Name)
            .ToList();

    public async Task<IReadOnlyList<DnsRecord>> GetRecordsAsync(string zoneId, CancellationToken ct = default) =>
        (await GetAllPages<CfRecord>(Zone(zoneId), RecordsPerPage, ct))
            .Select(Map)
            .OrderBy(r => r.Name).ThenBy(r => r.Type)
            .ToList();

    public async Task<DnsRecord> CreateRecordAsync(string zoneId, DnsRecordInput record, CancellationToken ct = default) =>
        Map((await Read<CfRecord>(await Client.PostAsJsonAsync(Zone(zoneId), Body(record), Json, ct), ct)).Result!);

    public async Task<DnsRecord> UpdateRecordAsync(string zoneId, string recordId, DnsRecordInput record, CancellationToken ct = default)
    {
        var url = $"{Zone(zoneId)}/{Uri.EscapeDataString(recordId)}";
        return Map((await Read<CfRecord>(await Client.PutAsJsonAsync(url, Body(record), Json, ct), ct)).Result!);
    }

    public async Task DeleteRecordAsync(string zoneId, string recordId, CancellationToken ct = default) =>
        await Read<JsonElement>(await Client.DeleteAsync($"{Zone(zoneId)}/{Uri.EscapeDataString(recordId)}", ct), ct);

    public async Task<IntegrationHealth> CheckAsync(CancellationToken ct = default)
    {
        var zones = await GetZonesAsync(ct);
        const int shown = 3;
        var names = string.Join(", ", zones.Take(shown).Select(z => z.Name)) + (zones.Count > shown ? "…" : "");
        var detail = zones.Count == 0
            ? "token works, but it can see no zones"
            : $"{zones.Count} zone{(zones.Count == 1 ? "" : "s")}: {names}";
        return new IntegrationHealth(Name, Category, IntegrationState.Ok, detail);
    }
}
