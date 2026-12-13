using System.Net.Http.Headers;
using System.Text.Json.Nodes;
using Nivrox.Core;

namespace Nivrox.Integrations;

/// <summary>
/// Sites and resources from Pangolin's Integration API (enable it with
/// flags.enable_integration_api; listens on pangolin:3003). Pangolin warns that the API
/// can change between releases, so parsing is tolerant and errors are shown, not thrown.
/// </summary>
public sealed class PangolinGateway(IHttpClientFactory http, IConfiguration config) : IAccessGateway, IDomainSource
{
    public string Name => "Pangolin";
    public string IconSlug => "pangolin";
    public string Category => "Access";
    private string Url => (config["PANGOLIN_API_URL"] ?? "http://pangolin:3003/v1").TrimEnd('/');
    public bool IsConfigured => !string.IsNullOrWhiteSpace(config["PANGOLIN_API_KEY"]);
    private string? _orgId;

    private HttpClient Client()
    {
        var c = http.CreateClient();
        c.Timeout = TimeSpan.FromSeconds(15);
        c.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", config["PANGOLIN_API_KEY"]);
        return c;
    }

    private async Task<JsonNode?> Get(string path, CancellationToken ct)
    {
        using var client = Client();
        var res = await client.GetAsync(Url + path, ct);
        res.EnsureSuccessStatusCode();
        return JsonNode.Parse(await res.Content.ReadAsStringAsync(ct));
    }

    private async Task<string> OrgId(CancellationToken ct)
    {
        if (!string.IsNullOrWhiteSpace(config["PANGOLIN_ORG_ID"])) return config["PANGOLIN_ORG_ID"]!;
        if (_orgId is not null) return _orgId;
        var orgs = await Get("/orgs", ct);
        _orgId = JsonWalk.FindObjects(orgs, "orgId").Select(o => o.Str("orgId")).FirstOrDefault(o => o is not null)
                 ?? throw new InvalidOperationException("no organisation found — set PANGOLIN_ORG_ID");
        return _orgId;
    }

    public async Task<IReadOnlyList<GatewaySite>> GetSitesAsync(CancellationToken ct = default)
    {
        var json = await Get($"/org/{Uri.EscapeDataString(await OrgId(ct))}/sites?limit=1000", ct);
        return JsonWalk.FindObjects(json, "siteId")
            .Select(s => new GatewaySite(s.Str("siteId")!, s.Str("name") ?? s.Str("niceId") ?? "?", s.Bool("online") ?? false, s.Str("type") ?? ""))
            .DistinctBy(s => s.Id).OrderBy(s => s.Name).ToList();
    }

    public async Task<IReadOnlyList<GatewayResource>> GetResourcesAsync(CancellationToken ct = default)
    {
        var json = await Get($"/org/{Uri.EscapeDataString(await OrgId(ct))}/resources?limit=1000", ct);
        return JsonWalk.FindObjects(json, "resourceId")
            .Where(r => r.ContainsKey("name"))
            .Select(r => new GatewayResource(r.Str("resourceId")!, r.Str("name")!, r.Str("fullDomain") ?? r.Str("domain"),
                r.Bool("sso") ?? r.Bool("ssoEnabled")))
            .DistinctBy(r => r.Id).OrderBy(r => r.Name).ToList();
    }

    public async Task<IReadOnlyList<DomainUse>> GetDomainsAsync(CancellationToken ct = default) =>
        (await GetResourcesAsync(ct))
            .Where(r => !string.IsNullOrWhiteSpace(r.Domain))
            .Select(r => new DomainUse(r.Domain!.Trim().TrimEnd('.').ToLowerInvariant(), Name, r.Name))
            .ToList();

    public async Task<IntegrationHealth> CheckAsync(CancellationToken ct = default)
    {
        var org = await OrgId(ct);
        return new IntegrationHealth(Name, Category, IntegrationState.Ok, $"org {org}");
    }
}
