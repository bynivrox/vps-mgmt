using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Nivrox.Core;

namespace Nivrox.Integrations;

/// <summary>Apps and compose stacks deployed with Dokploy (API key from Settings → Profile → API/CLI Keys).</summary>
public sealed class DokployPlatform(IHttpClientFactory http, IConfiguration config) : IAppPlatform, IDomainSource
{
    public string Name => "Dokploy";
    public string IconSlug => "dokploy";
    public string Category => "Apps";
    private string Url => (config["DOKPLOY_URL"] ?? "http://dokploy:3000").TrimEnd('/') + "/api";
    public bool IsConfigured => !string.IsNullOrWhiteSpace(config["DOKPLOY_API_KEY"]);

    private sealed record AppNode(AppInfo App, JsonObject Node);

    private HttpClient Client()
    {
        var c = http.CreateClient();
        c.Timeout = TimeSpan.FromSeconds(30);
        c.DefaultRequestHeaders.Add("x-api-key", config["DOKPLOY_API_KEY"]);
        return c;
    }

    private async Task<JsonNode?> GetAsync(string path, CancellationToken ct)
    {
        using var client = Client();
        var res = await client.GetAsync($"{Url}/{path}", ct);
        res.EnsureSuccessStatusCode();
        return JsonNode.Parse(await res.Content.ReadAsStringAsync(ct));
    }

    /// <summary>projects → (environments →) applications / compose. Walks instead of binding to one shape.</summary>
    private static List<AppNode> Apps(JsonNode? root)
    {
        var apps = new List<AppNode>();
        var projects = JsonWalk.FindObjects(root, "projectId")
            .Where(p => p.ContainsKey("name") && !p.ContainsKey("applicationId") && !p.ContainsKey("composeId"));
        foreach (var project in projects)
        {
            var projectName = project.Str("name");
            foreach (var a in JsonWalk.FindObjects(project, "applicationId")
                         .Where(a => a.ContainsKey("appName") || a.ContainsKey("applicationStatus")))
            {
                var info = new AppInfo(a.Str("applicationId")!, a.Str("name") ?? a.Str("appName") ?? "?", "application",
                    a.Str("applicationStatus") ?? "unknown", projectName);
                apps.Add(new AppNode(info, a));
            }
            foreach (var c in JsonWalk.FindObjects(project, "composeId")
                         .Where(c => c.ContainsKey("composeStatus") || c.ContainsKey("appName")))
            {
                var info = new AppInfo(c.Str("composeId")!, c.Str("name") ?? c.Str("appName") ?? "?", "compose",
                    c.Str("composeStatus") ?? "unknown", projectName);
                apps.Add(new AppNode(info, c));
            }
        }
        return apps.DistinctBy(a => (a.App.Kind, a.App.Id)).ToList();
    }

    public async Task<IReadOnlyList<AppInfo>> GetAppsAsync(CancellationToken ct = default) =>
        Apps(await GetAsync("project.all", ct)).Select(a => a.App)
            .OrderBy(a => a.Project).ThenBy(a => a.Name).ToList();

    public async Task<IReadOnlyList<DomainUse>> GetDomainsAsync(CancellationToken ct = default)
    {
        var apps = Apps(await GetAsync("project.all", ct));
        var found = apps.SelectMany(a => Domains(a.Node, a.App)).ToList();
        if (found.Count > 0 || apps.Count == 0) return found.DistinctBy(d => (d.Host, d.Owner)).ToList();

        // some Dokploy versions leave domains out of project.all: ask per app instead
        var perApp = await Task.WhenAll(apps.Select(async a =>
        {
            var path = a.App.Kind == "compose"
                ? $"domain.byComposeId?composeId={Uri.EscapeDataString(a.App.Id)}"
                : $"domain.byApplicationId?applicationId={Uri.EscapeDataString(a.App.Id)}";
            return Domains(await GetAsync(path, ct), a.App);
        }));
        return perApp.SelectMany(d => d).DistinctBy(d => (d.Host, d.Owner)).ToList();
    }

    private IEnumerable<DomainUse> Domains(JsonNode? node, AppInfo app) =>
        JsonWalk.FindObjects(node, "domainId")
            .Select(d => d.Str("host"))
            .Where(h => !string.IsNullOrWhiteSpace(h))
            .Select(h => new DomainUse(h!.Trim().TrimEnd('.').ToLowerInvariant(), Name,
                app.Project is null ? app.Name : $"{app.Project}/{app.Name}"));

    public async Task DeployAsync(AppInfo app, CancellationToken ct = default)
    {
        using var client = Client();
        var res = app.Kind == "compose"
            ? await client.PostAsJsonAsync($"{Url}/compose.deploy", new { composeId = app.Id }, ct)
            : await client.PostAsJsonAsync($"{Url}/application.deploy", new { applicationId = app.Id }, ct);
        res.EnsureSuccessStatusCode();
    }

    public async Task<IntegrationHealth> CheckAsync(CancellationToken ct = default)
    {
        using var client = Client();
        var res = await client.GetAsync($"{Url}/project.all", ct);
        return new IntegrationHealth(Name, Category, res.IsSuccessStatusCode ? IntegrationState.Ok : IntegrationState.Error,
            res.IsSuccessStatusCode ? null : $"HTTP {(int)res.StatusCode} (check DOKPLOY_API_KEY)");
    }
}
