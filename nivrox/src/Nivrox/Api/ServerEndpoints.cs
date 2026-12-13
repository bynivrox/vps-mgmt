using System.Security.Claims;
using System.Text.RegularExpressions;
using Nivrox.Core;
using Nivrox.Providers;

namespace Nivrox.Api;

public sealed record ServerRow(NodeInfo Node, ServerMetrics? Metrics, string? Siem);

public sealed record ServersResponse(Section<IReadOnlyList<ServerRow>> Servers, string? MetricsError);

public sealed record ServerDetailResponse(
    NodeInfo? Node, ServerMetrics? Now, SecurityAgent? SiemAgent,
    IReadOnlyList<MetricPoint> Cpu, IReadOnlyList<MetricPoint> Memory,
    IReadOnlyList<LogEntry> Logins, IReadOnlyList<LogEntry> Security,
    string? NodeError, string? MetricsError, string? LogsError);

public sealed record NewServerBody
{
    public string Provider { get; init; } = "manual";
    public string Name { get; init; } = "";
    public string? Host { get; init; }
    public int Port { get; init; } = 22;
    public string? RootPassword { get; init; }
    public string? Location { get; init; }
    public string? Size { get; init; }
    public string? Image { get; init; }
    public bool PublicSsh { get; init; } = true;
    public bool PublicWeb { get; init; } = true;
    public bool Crowdsec { get; init; } = true;
    public bool CopyAdminKeys { get; init; } = true;
    public string OpenPorts { get; init; } = "";
    public string? NewtId { get; init; }
    public string? NewtSecret { get; init; }
}

public sealed record ProviderView(
    string Id, string DisplayName, string Description, bool Configured, bool CanCreateServers,
    string? IconSlug, ProviderOptions Options);

public sealed record ProvidersResponse(IReadOnlyList<ProviderView> Providers, Section<string> ProvisioningKey);

public sealed record FirewallBody(int[] Tcp, int[] Udp);

public static partial class ServerEndpoints
{
    private const int DefaultHours = 6;
    private const int DetailLogLimit = 50;
    private const int MaxExtraPorts = 30;
    private const int MaxPort = 65535;
    private static readonly int[] AllowedHours = [DefaultHours, 24, 7 * 24];

    public static void MapServerApi(this RouteGroupBuilder api)
    {
        api.MapGet("/servers", ListAsync);
        api.MapGet("/servers/{name}", DetailAsync);
        api.MapPost("/servers", ProvisionAsync);
        api.MapDelete("/servers/{name}", RemoveAsync);
        api.MapGet("/jobs/{id}", (string id, AgentClient agent, CancellationToken ct) => LoadOrBadGateway(() => agent.GetJobAsync(id, ct)));
        api.MapGet("/providers", ProvidersAsync);
        api.MapGet("/firewall/{server}", (string server, AgentClient agent, CancellationToken ct) =>
            LoadOrBadGateway(() => agent.GetFirewallAsync(server, ct)));
        api.MapPut("/firewall/{server}", SetFirewallAsync);
    }

    private static async Task<IResult> LoadOrBadGateway<T>(Func<Task<T>> load)
    {
        var s = await Sections.Load(load);
        return s.Error is null ? Results.Ok(s.Data) : Results.Problem(s.Error, statusCode: StatusCodes.Status502BadGateway);
    }

    private static async Task<ServersResponse> ListAsync(AgentClient agent, IntegrationHub hub, CancellationToken ct)
    {
        var nodes = Sections.Load(() => agent.GetNodesAsync(ct));
        var metrics = hub.From<IMetricsSource, IReadOnlyDictionary<string, ServerMetrics>>(m => m.GetCurrentAsync(ct));
        var agents = hub.From<ISecurityPlatform, IReadOnlyList<SecurityAgent>>(s => s.GetAgentsAsync(ct));
        await Task.WhenAll(nodes, metrics, agents);

        var siem = (agents.Result.Data ?? []).GroupBy(a => a.Name).ToDictionary(g => g.Key, g => g.First().Status);
        var rows = nodes.Result.Data?.Select(n => new ServerRow(n,
            metrics.Result.Data?.GetValueOrDefault(n.Name),
            siem.GetValueOrDefault(n.Name) ?? (siem.Count == 0 ? null : "no agent"))).ToList();
        return new ServersResponse(new Section<IReadOnlyList<ServerRow>>(rows, nodes.Result.Error), metrics.Result.Error);
    }

    private static async Task<ServerDetailResponse> DetailAsync(
        string name, int? hours, AgentClient agent, IntegrationHub hub, CancellationToken ct)
    {
        var range = TimeSpan.FromHours(AllowedHours.Contains(hours ?? DefaultHours) ? hours ?? DefaultHours : DefaultHours);
        var nodes = Sections.Load(() => agent.GetNodesAsync(ct));
        var now = hub.From<IMetricsSource, IReadOnlyDictionary<string, ServerMetrics>>(m => m.GetCurrentAsync(ct));
        var cpu = hub.From<IMetricsSource, IReadOnlyList<MetricPoint>>(m => m.GetSeriesAsync(name, MetricKind.Cpu, range, ct));
        var mem = hub.From<IMetricsSource, IReadOnlyList<MetricPoint>>(m => m.GetSeriesAsync(name, MetricKind.Memory, range, ct));
        var logins = hub.From<ILogSource, IReadOnlyList<LogEntry>>(l => l.QueryAsync(LogKind.SshLogins, range, name, DetailLogLimit, ct));
        var bans = hub.From<ILogSource, IReadOnlyList<LogEntry>>(l => l.QueryAsync(LogKind.Bans, range, name, DetailLogLimit, ct));
        var siem = hub.From<ILogSource, IReadOnlyList<LogEntry>>(
            l => l.QueryAsync(LogKind.SecurityAlerts, range, name, DetailLogLimit, ct));
        var agents = hub.From<ISecurityPlatform, IReadOnlyList<SecurityAgent>>(s => s.GetAgentsAsync(ct));
        await Task.WhenAll(nodes, now, cpu, mem, logins, bans, siem, agents);

        var security = (bans.Result.Data ?? []).Concat(siem.Result.Data ?? [])
            .OrderByDescending(e => e.Time).Take(DetailLogLimit).ToList();
        return new ServerDetailResponse(
            nodes.Result.Data?.FirstOrDefault(n => n.Name == name),
            now.Result.Data?.GetValueOrDefault(name),
            agents.Result.Data?.FirstOrDefault(a => a.Name == name),
            cpu.Result.Data ?? [], mem.Result.Data ?? [],
            logins.Result.Data ?? [], security,
            nodes.Result.Error,
            now.Result.Error ?? cpu.Result.Error ?? mem.Result.Error,
            logins.Result.Error ?? bans.Result.Error ?? siem.Result.Error);
    }

    private static async Task<ProvidersResponse> ProvidersAsync(
        IEnumerable<IServerProvider> providers, AgentClient agent, CancellationToken ct)
    {
        var views = new List<ProviderView>();
        foreach (var p in providers)
        {
            var options = p is { IsConfigured: true, CanCreateServers: true }
                ? (await Sections.Load(() => p.GetOptionsAsync(ct))).Data ?? ProviderOptions.None
                : ProviderOptions.None;
            views.Add(new ProviderView(p.Id, p.DisplayName, p.Description, p.IsConfigured, p.CanCreateServers, p.IconSlug, options));
        }
        return new ProvidersResponse(views, await Sections.Load(() => agent.GetProvisioningKeyAsync(ct)));
    }

    private static Task<IResult> ProvisionAsync(NewServerBody body, ClaimsPrincipal user, IEnumerable<IServerProvider> providers,
        AgentClient agent, Changes changes, CancellationToken ct)
    {
        var name = body.Name.Trim();
        return changes.Run(user, "provision-server", name, async () =>
        {
            if (!NodeName().IsMatch(name))
                throw new ArgumentException(
                    "Name: lowercase letters, digits and dashes, up to 31 characters, starting with a letter or digit.");
            var provider = providers.FirstOrDefault(p => p.Id == body.Provider && p.IsConfigured)
                           ?? throw new ArgumentException($"Unknown or unconfigured provider '{body.Provider}'.");
            var key = await agent.GetProvisioningKeyAsync(ct);
            var target = await provider.PrepareAsync(new NewServerRequest
            {
                Name = name, ProvisioningPublicKey = key,
                Location = body.Location, Size = body.Size, Image = body.Image,
                Host = body.Host, Port = body.Port, RootPassword = body.RootPassword,
            }, ct);
            return await agent.ProvisionAsync(new ProvisionRequest
            {
                Name = name, Host = target.Host, Port = target.Port, Password = target.RootPassword,
                WaitSeconds = target.WaitSeconds,
                PublicSsh = body.PublicSsh, PublicWeb = body.PublicWeb, Crowdsec = body.Crowdsec, CopyAdminKeys = body.CopyAdminKeys,
                OpenPorts = body.OpenPorts.Split([' ', ','], StringSplitOptions.RemoveEmptyEntries),
                NewtId = string.IsNullOrWhiteSpace(body.NewtId) ? null : body.NewtId.Trim(),
                NewtSecret = string.IsNullOrWhiteSpace(body.NewtSecret) ? null : body.NewtSecret.Trim(),
            }, ct);
        }, $"provider {body.Provider} host {body.Host}");
    }

    private static Task<IResult> RemoveAsync(string name, ClaimsPrincipal user, AgentClient agent, Changes changes, CancellationToken ct) =>
        changes.Run(user, "remove-server", name, () => agent.RemoveNodeAsync(name, ct));

    private static Task<IResult> SetFirewallAsync(
        string server, FirewallBody body, ClaimsPrincipal user, AgentClient agent, Changes changes, CancellationToken ct)
    {
        var tcp = (body.Tcp ?? []).Distinct().Order().ToArray();
        var udp = (body.Udp ?? []).Distinct().Order().ToArray();
        var detail = $"tcp [{string.Join(' ', tcp)}] udp [{string.Join(' ', udp)}]";
        return changes.Run(user, "firewall", server, () =>
        {
            if (tcp.Concat(udp).Any(p => p is < 1 or > MaxPort) || tcp.Length + udp.Length > MaxExtraPorts)
                throw new ArgumentException($"Ports must be between 1 and {MaxPort}, at most {MaxExtraPorts} in total.");
            return agent.SetFirewallAsync(server, tcp, udp, ct);
        }, detail);
    }

    [GeneratedRegex("^[a-z0-9][a-z0-9-]{0,30}$")]
    private static partial Regex NodeName();
}
