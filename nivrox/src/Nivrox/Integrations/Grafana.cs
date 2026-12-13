using System.Net.Http.Headers;
using System.Text.Json.Nodes;
using Nivrox.Core;

namespace Nivrox.Integrations;

/// <summary>Firing alerts from Grafana's alertmanager (needs a service-account token with Viewer role).</summary>
public sealed class GrafanaAlerts(IHttpClientFactory http, IConfiguration config) : IAlertSource
{
    public string Name => "Grafana";
    public string IconSlug => "grafana";
    public string Category => "Alerts";
    private string Url => (config["GRAFANA_URL"] ?? "http://grafana:3000").TrimEnd('/');
    public bool IsConfigured => !string.IsNullOrWhiteSpace(config["GRAFANA_TOKEN"]);

    private HttpClient Client()
    {
        var c = http.CreateClient();
        c.Timeout = TimeSpan.FromSeconds(15);
        c.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", config["GRAFANA_TOKEN"]);
        return c;
    }

    public async Task<IReadOnlyList<ActiveAlert>> GetFiringAsync(CancellationToken ct = default)
    {
        using var client = Client();
        var res = await client.GetAsync($"{Url}/api/alertmanager/grafana/api/v2/alerts?active=true&silenced=false&inhibited=false", ct);
        res.EnsureSuccessStatusCode();
        var arr = JsonNode.Parse(await res.Content.ReadAsStringAsync(ct))?.AsArray() ?? new JsonArray();
        return arr.OfType<JsonObject>()
            .Where(a => a["status"]?["state"]?.ToString() == "active")
            .Select(a => new ActiveAlert(
                a["labels"]?["alertname"]?.ToString() ?? "alert",
                a["labels"]?["severity"]?.ToString() ?? "warning",
                a["annotations"]?["summary"]?.ToString() ?? "",
                DateTimeOffset.TryParse(a["startsAt"]?.ToString(), out var t) ? t : null,
                a["labels"]?["instance"]?.ToString() ?? a["labels"]?["node"]?.ToString() ?? a["labels"]?["agent_name"]?.ToString()))
            .OrderBy(a => a.Severity == "critical" ? 0 : 1)
            .ToList();
    }

    public async Task<IntegrationHealth> CheckAsync(CancellationToken ct = default)
    {
        using var client = Client();
        var res = await client.GetAsync($"{Url}/api/health", ct);
        var v = JsonNode.Parse(await res.Content.ReadAsStringAsync(ct))?["version"]?.ToString();
        return new IntegrationHealth(Name, Category, res.IsSuccessStatusCode ? IntegrationState.Ok : IntegrationState.Error, v is null ? null : "v" + v);
    }
}
