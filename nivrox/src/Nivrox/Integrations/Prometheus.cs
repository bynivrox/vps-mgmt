using System.Text.Json.Nodes;
using Nivrox.Core;

namespace Nivrox.Integrations;

/// <summary>Machine metrics from Prometheus (fed by Grafana Alloy on every server).</summary>
public sealed class PrometheusMetrics(IHttpClientFactory http, IConfiguration config) : IMetricsSource
{
    public string Name => "Prometheus";
    public string IconSlug => "prometheus";
    public string Category => "Metrics";
    private string Url => (config["PROMETHEUS_URL"] ?? "http://prometheus:9090").TrimEnd('/');
    public bool IsConfigured => !string.Equals(config["PROMETHEUS_URL"], "off", StringComparison.OrdinalIgnoreCase);

    private const string Cpu = "100 * (1 - avg by (instance) (rate(node_cpu_seconds_total{job=\"node\",mode=\"idle\"}[5m])))";
    private const string Mem = "100 * (1 - node_memory_MemAvailable_bytes{job=\"node\"} / node_memory_MemTotal_bytes{job=\"node\"})";
    private const string Disk = "100 * (1 - node_filesystem_avail_bytes{job=\"node\",mountpoint=\"/\"} / node_filesystem_size_bytes{job=\"node\",mountpoint=\"/\"})";
    private const string Uptime = "time() - node_boot_time_seconds{job=\"node\"}";

    private async Task<JsonNode?> Get(string path, CancellationToken ct)
    {
        using var client = http.CreateClient();
        client.Timeout = TimeSpan.FromSeconds(15);
        var res = await client.GetAsync($"{Url}{path}", ct);
        res.EnsureSuccessStatusCode();
        return JsonNode.Parse(await res.Content.ReadAsStringAsync(ct));
    }

    private async Task<Dictionary<string, double>> Instant(string query, CancellationToken ct)
    {
        var json = await Get($"/api/v1/query?query={Uri.EscapeDataString(query)}", ct);
        var result = new Dictionary<string, double>();
        foreach (var r in json?["data"]?["result"]?.AsArray() ?? new JsonArray())
        {
            var instance = r?["metric"]?["instance"]?.ToString();
            var value = JsonWalk.Num(r?["value"]?[1]?.ToString());
            if (instance is not null && value is not null) result[instance] = value.Value;
        }
        return result;
    }

    public async Task<IReadOnlyDictionary<string, ServerMetrics>> GetCurrentAsync(CancellationToken ct = default)
    {
        var cpu = Instant(Cpu, ct); var mem = Instant(Mem, ct); var disk = Instant(Disk, ct); var up = Instant(Uptime, ct);
        await Task.WhenAll(cpu, mem, disk, up);
        var names = cpu.Result.Keys.Concat(mem.Result.Keys).Concat(disk.Result.Keys).Concat(up.Result.Keys).Distinct();
        return names.ToDictionary(n => n, n => new ServerMetrics(n,
            cpu.Result.TryGetValue(n, out var c) ? c : null,
            mem.Result.TryGetValue(n, out var m) ? m : null,
            disk.Result.TryGetValue(n, out var d) ? d : null,
            up.Result.TryGetValue(n, out var u) ? u : null));
    }

    public async Task<IReadOnlyList<MetricPoint>> GetSeriesAsync(string server, MetricKind kind, TimeSpan range, CancellationToken ct = default)
    {
        var baseQuery = kind switch { MetricKind.Cpu => Cpu, MetricKind.Memory => Mem, _ => Disk };
        // narrow to one server: wrap with a label filter on the result
        var query = $"({baseQuery}) and on(instance) node_boot_time_seconds{{job=\"node\",instance=\"{server.Replace("\"", "")}\"}}";
        var end = DateTimeOffset.UtcNow;
        var start = end - range;
        var step = Math.Max(30, (int)(range.TotalSeconds / 120));
        var json = await Get("/api/v1/query_range?query=" + Uri.EscapeDataString(query) +
                             $"&start={start.ToUnixTimeSeconds()}&end={end.ToUnixTimeSeconds()}&step={step}", ct);
        var series = json?["data"]?["result"]?.AsArray().FirstOrDefault();
        return (series?["values"]?.AsArray() ?? new JsonArray())
            .Select(v => (t: JsonWalk.Num(v?[0]?.ToString()), y: JsonWalk.Num(v?[1]?.ToString())))
            .Where(p => p.t is not null && p.y is not null)
            .Select(p => new MetricPoint(DateTimeOffset.FromUnixTimeMilliseconds((long)(p.t!.Value * 1000)), p.y!.Value))
            .ToList();
    }

    public async Task<IntegrationHealth> CheckAsync(CancellationToken ct = default)
    {
        var json = await Get("/api/v1/status/buildinfo", ct);
        return new IntegrationHealth(Name, Category, IntegrationState.Ok, "v" + json?["data"]?["version"]);
    }
}
