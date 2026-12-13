using System.Net.Http.Json;
using System.Net.Sockets;
using System.Text.Json;

namespace Nivrox.Core;

// DTOs of the host agent (nivrox/agent/nivrox-agent.py). Both sides are ours.
public sealed record NodeInfo(string Name, string WgIp, string Role, int? HandshakeAgeSeconds, bool Managed, string? Created);
public sealed record JobInfo(string Id, string Kind, string Target, string Status, long StartedUnix, string Log);
public sealed record FirewallInfo(int[] BaseTcp, int[] BaseUdp, int[] ExtraTcp, int[] ExtraUdp, string Ufw);

public sealed record ProvisionRequest
{
    public required string Name { get; init; }
    public required string Host { get; init; }
    public int Port { get; init; } = 22;
    public string? Password { get; init; }
    public bool PublicSsh { get; init; } = true;
    public bool PublicWeb { get; init; } = true;
    public bool Crowdsec { get; init; } = true;
    public bool CopyAdminKeys { get; init; } = true;
    public string[] OpenPorts { get; init; } = [];
    public string[] AllowOn { get; init; } = [];
    public string? NewtId { get; init; }
    public string? NewtSecret { get; init; }
    /// <summary>How long to keep retrying SSH (a provider-created VPS is still booting).</summary>
    public int WaitSeconds { get; init; }
}

public sealed class AgentException(string message) : Exception(message);

/// <summary>Talks to the host agent over its unix socket. All server-level actions go through here.</summary>
public sealed class AgentClient
{
    public const string HttpClientName = "agent";
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly IHttpClientFactory _factory;
    private readonly IConfiguration _config;

    public AgentClient(IHttpClientFactory factory, IConfiguration config)
    {
        _factory = factory;
        _config = config;
    }

    /// <summary>Evaluated on every call: the agent may start after the console.</summary>
    public bool IsConfigured =>
        !string.IsNullOrWhiteSpace(_config["AGENT_TOKEN"]) && File.Exists(SocketPath(_config));

    public static string SocketPath(IConfiguration config) =>
        config["AGENT_SOCKET"] ?? "/var/lib/nivrox/sock/agent.sock";

    /// <summary>HttpClient handler that connects to the unix socket instead of TCP.</summary>
    public static SocketsHttpHandler CreateHandler(string socketPath) => new()
    {
        ConnectCallback = async (_, ct) =>
        {
            var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
            try
            {
                await socket.ConnectAsync(new UnixDomainSocketEndPoint(socketPath), ct);
                return new NetworkStream(socket, ownsSocket: true);
            }
            catch
            {
                socket.Dispose();
                throw;
            }
        }
    };

    private HttpClient Client => _factory.CreateClient(HttpClientName);

    /// <summary>
    /// JSON body with a Content-Length. The agent (Python http.server) can't read chunked bodies, which is what
    /// PostAsJsonAsync sends.
    /// </summary>
    private static ByteArrayContent Body<T>(T value)
    {
        var content = new ByteArrayContent(JsonSerializer.SerializeToUtf8Bytes(value, Json));
        content.Headers.ContentType = new("application/json");
        return content;
    }

    private static async Task<T> Read<T>(HttpResponseMessage res, CancellationToken ct)
    {
        if (!res.IsSuccessStatusCode)
        {
            var err = await res.Content.ReadFromJsonAsync<Dictionary<string, JsonElement>>(Json, ct);
            var msg = err is not null && err.TryGetValue("error", out var e) ? e.GetString() : res.ReasonPhrase;
            throw new AgentException(msg ?? $"agent returned {(int)res.StatusCode}");
        }
        return (await res.Content.ReadFromJsonAsync<T>(Json, ct))!;
    }

    public async Task<IReadOnlyList<NodeInfo>> GetNodesAsync(CancellationToken ct = default) =>
        await Read<List<NodeInfo>>(await Client.GetAsync("nodes", ct), ct);

    public async Task<JobInfo> ProvisionAsync(ProvisionRequest req, CancellationToken ct = default) =>
        await Read<JobInfo>(await Client.PostAsync("nodes/provision", Body(req), ct), ct);

    public async Task<JobInfo> GetJobAsync(string id, CancellationToken ct = default) =>
        await Read<JobInfo>(await Client.GetAsync($"jobs/{Uri.EscapeDataString(id)}", ct), ct);

    public async Task RemoveNodeAsync(string name, CancellationToken ct = default) =>
        await Read<JsonElement>(await Client.DeleteAsync($"nodes/{Uri.EscapeDataString(name)}", ct), ct);

    public async Task<FirewallInfo> GetFirewallAsync(string server, CancellationToken ct = default) =>
        await Read<FirewallInfo>(await Client.GetAsync($"firewall/{Uri.EscapeDataString(server)}", ct), ct);

    public async Task<FirewallInfo> SetFirewallAsync(string server, IEnumerable<int> tcp, IEnumerable<int> udp, CancellationToken ct = default) =>
        await Read<FirewallInfo>(await Client.PutAsync($"firewall/{Uri.EscapeDataString(server)}",
            Body(new { tcp = string.Join(' ', tcp), udp = string.Join(' ', udp) }), ct), ct);

    public async Task<string> GetProvisioningKeyAsync(CancellationToken ct = default) =>
        (await Read<Dictionary<string, string>>(await Client.GetAsync("provisioning-key", ct), ct))["publicKey"];

    public async Task<string> GetStatusTextAsync(CancellationToken ct = default) =>
        (await Read<Dictionary<string, string>>(await Client.GetAsync("status", ct), ct))["text"];

    internal async Task<IReadOnlyList<BanDecision>> GetDecisionsAsync(CancellationToken ct) =>
        await Read<List<BanDecision>>(await Client.GetAsync("crowdsec/decisions", ct), ct);

    internal async Task BanAsync(string ip, string duration, string reason, CancellationToken ct) =>
        await Read<JsonElement>(await Client.PostAsync("crowdsec/decisions", Body(new { ip, duration, reason }), ct), ct);

    internal async Task UnbanAsync(string ip, CancellationToken ct) =>
        await Read<JsonElement>(await Client.DeleteAsync($"crowdsec/decisions?ip={Uri.EscapeDataString(ip)}", ct), ct);
}
