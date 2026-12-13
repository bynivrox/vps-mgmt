using System.Text.Json.Nodes;
using Nivrox.Core;

namespace Nivrox.Integrations;

/// <summary>Security-relevant log lines from Loki (journal, fail2ban, Wazuh alerts).</summary>
public sealed class LokiLogs(IHttpClientFactory http, IConfiguration config) : ILogSource
{
    public string Name => "Loki";
    public string IconSlug => "loki";
    public string Category => "Logs";
    private string Url => (config["LOKI_URL"] ?? "http://loki:3100").TrimEnd('/');
    public bool IsConfigured => !string.Equals(config["LOKI_URL"], "off", StringComparison.OrdinalIgnoreCase);

    private const string Ssh = "{job=\"journal\", unit=~\"ssh.service|sshd.service\"}";

    private static string Query(LogKind kind, string? server)
    {
        var node = server is null ? "" : $", node=\"{server.Replace("\"", "")}\"";
        return kind switch
        {
            LogKind.SshLogins => $"{{job=\"journal\", unit=~\"ssh.service|sshd.service\"{node}}} |= \"Accepted\"",
            LogKind.SshFailures => $"{{job=\"journal\", unit=~\"ssh.service|sshd.service\"{node}}} |~ \"Failed password|Failed publickey|Invalid user\"",
            LogKind.Bans => $"{{job=\"journal\", unit=\"fail2ban.service\"{node}}} |~ \"\\\\] Ban \"",
            LogKind.SecurityAlerts => $"{{job=\"wazuh-alerts\"}} | json | rule_level >= 10" +
                                      (server is null ? "" : $" | agent_name=\"{server.Replace("\"", "")}\"") +
                                      " | line_format \"L{{.rule_level}} {{.agent_name}}: {{.rule_description}}\"",
            _ => Ssh,
        };
    }

    public async Task<IReadOnlyList<LogEntry>> QueryAsync(LogKind kind, TimeSpan range, string? server = null, int limit = 100, CancellationToken ct = default)
    {
        var end = DateTimeOffset.UtcNow;
        var start = end - range;
        var url = $"{Url}/loki/api/v1/query_range?query={Uri.EscapeDataString(Query(kind, server))}" +
                  $"&start={start.ToUnixTimeMilliseconds()}000000&end={end.ToUnixTimeMilliseconds()}000000" +
                  $"&limit={limit}&direction=backward";
        using var client = http.CreateClient();
        client.Timeout = TimeSpan.FromSeconds(20);
        var res = await client.GetAsync(url, ct);
        res.EnsureSuccessStatusCode();
        var json = JsonNode.Parse(await res.Content.ReadAsStringAsync(ct));
        var entries = new List<LogEntry>();
        foreach (var stream in json?["data"]?["result"]?.AsArray() ?? new JsonArray())
        {
            var labels = stream?["stream"];
            var who = labels?["node"]?.ToString() ?? labels?["agent_name"]?.ToString() ?? "?";
            foreach (var v in stream?["values"]?.AsArray() ?? new JsonArray())
            {
                if (!long.TryParse(v?[0]?.ToString(), out var ns)) continue;
                entries.Add(new LogEntry(DateTimeOffset.FromUnixTimeMilliseconds(ns / 1_000_000), who, Trim(v?[1]?.ToString() ?? "")));
            }
        }
        return entries.OrderByDescending(e => e.Time).Take(limit).ToList();
    }

    private static string Trim(string line) => line.Length > 400 ? line[..400] + "…" : line;

    public async Task<IntegrationHealth> CheckAsync(CancellationToken ct = default)
    {
        using var client = http.CreateClient();
        client.Timeout = TimeSpan.FromSeconds(10);
        var res = await client.GetAsync($"{Url}/ready", ct);
        return new IntegrationHealth(Name, Category, res.IsSuccessStatusCode ? IntegrationState.Ok : IntegrationState.Error,
            res.IsSuccessStatusCode ? null : $"HTTP {(int)res.StatusCode}");
    }
}
