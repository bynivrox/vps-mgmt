using System.Net.Http.Headers;
using System.Text;
using System.Text.Json.Nodes;
using Nivrox.Core;

namespace Nivrox.Integrations;

/// <summary>Wazuh agents from the Wazuh server API (port 55000 on the SIEM VPS, over WireGuard).</summary>
public sealed class WazuhSecurity(IHttpClientFactory http, IConfiguration config) : ISecurityPlatform
{
    public const string HttpClientName = "wazuh";   // self-signed certificate: see Program.cs
    public string Name => "Wazuh";
    public string IconSlug => "wazuh";
    public string Category => "SIEM";
    private string Url => (config["WAZUH_API_URL"] ?? "").TrimEnd('/');
    public bool IsConfigured => !string.IsNullOrWhiteSpace(config["WAZUH_API_URL"]) && !string.IsNullOrWhiteSpace(config["WAZUH_API_PASSWORD"]);

    private string? _token;
    private DateTimeOffset _tokenExpires;
    private readonly SemaphoreSlim _lock = new(1, 1);

    private async Task<string> Token(CancellationToken ct)
    {
        await _lock.WaitAsync(ct);
        try
        {
            if (_token is not null && DateTimeOffset.UtcNow < _tokenExpires) return _token;
            using var client = http.CreateClient(HttpClientName);
            var basic = Convert.ToBase64String(Encoding.UTF8.GetBytes($"{config["WAZUH_API_USER"] ?? "wazuh"}:{config["WAZUH_API_PASSWORD"]}"));
            using var req = new HttpRequestMessage(HttpMethod.Post, $"{Url}/security/user/authenticate");
            req.Headers.Authorization = new AuthenticationHeaderValue("Basic", basic);
            var res = await client.SendAsync(req, ct);
            res.EnsureSuccessStatusCode();
            _token = JsonNode.Parse(await res.Content.ReadAsStringAsync(ct))?["data"]?["token"]?.ToString()
                     ?? throw new InvalidOperationException("Wazuh returned no token");
            _tokenExpires = DateTimeOffset.UtcNow.AddMinutes(10);   // Wazuh tokens last 15 minutes by default
            return _token;
        }
        finally { _lock.Release(); }
    }

    public async Task<IReadOnlyList<SecurityAgent>> GetAgentsAsync(CancellationToken ct = default)
    {
        using var client = http.CreateClient(HttpClientName);
        using var req = new HttpRequestMessage(HttpMethod.Get, $"{Url}/agents?limit=500&select=id,name,status,version");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", await Token(ct));
        var res = await client.SendAsync(req, ct);
        res.EnsureSuccessStatusCode();
        var items = JsonNode.Parse(await res.Content.ReadAsStringAsync(ct))?["data"]?["affected_items"]?.AsArray() ?? new JsonArray();
        return items.OfType<JsonObject>()
            .Select(a => new SecurityAgent(a.Str("id") ?? "", a.Str("name") ?? "?", a.Str("status") ?? "unknown", a.Str("version")))
            .OrderBy(a => a.Name).ToList();
    }

    public async Task<IntegrationHealth> CheckAsync(CancellationToken ct = default)
    {
        await Token(ct);
        return new IntegrationHealth(Name, Category, IntegrationState.Ok);
    }
}
