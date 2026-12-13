using System.Net;
using System.Security.Claims;
using System.Text.RegularExpressions;
using Nivrox.Core;

namespace Nivrox.Api;

public sealed record OverviewResponse(
    Section<IReadOnlyList<NodeInfo>> Nodes,
    int Online,
    Section<IReadOnlyList<ActiveAlert>> Alerts,
    Section<IReadOnlyList<BanDecision>> Bans,
    Section<IReadOnlyList<SecurityAgent>> SiemAgents,
    Section<IReadOnlyList<LogEntry>> Logins);

public sealed record SecurityResponse(
    Section<IReadOnlyList<BanDecision>> Bans,
    Section<IReadOnlyList<LogEntry>> Fail2ban,
    Section<IReadOnlyList<LogEntry>> SshFailures,
    Section<IReadOnlyList<LogEntry>> SiemAlerts);

public sealed record BanBody(string Ip, string Duration, string? Reason);

public sealed record AppsResponse(
    Section<IReadOnlyList<AppInfo>> Apps,
    Section<IReadOnlyList<GatewaySite>> Sites,
    Section<IReadOnlyList<GatewayResource>> Resources,
    string? DokployUrl,
    string? PangolinUrl);

public sealed record DeployBody(string Id, string Kind);

public sealed record IntegrationRow(string Name, string Category, IntegrationState State, string? Detail, string? IconSlug);

public sealed record IntegrationsResponse(IReadOnlyList<IntegrationRow> Integrations, Section<string> AgentStatus);

public sealed record MeResponse(string User, string IconBaseUrl);

public static partial class ConsoleEndpoints
{
    private const int OverviewLogins = 15;
    private const int SecurityLogLimit = 200;
    private const int MaxReasonLength = 200;
    private const string DefaultIconBase = "https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/svg";
    private static readonly TimeSpan Day = TimeSpan.FromHours(24);

    public static void MapConsoleApi(this RouteGroupBuilder api)
    {
        api.MapGet("/overview", OverviewAsync);
        api.MapGet("/security", SecurityAsync);
        api.MapPost("/bans", BanAsync);
        api.MapDelete("/bans/{ip}", UnbanAsync);
        api.MapGet("/apps", AppsAsync);
        api.MapPost("/apps/deploy", DeployAsync);
        api.MapGet("/integrations", IntegrationsAsync);
        api.MapGet("/audit", async (AuditLog audit) => await audit.ReadLatestAsync());
        api.MapGet("/me", (ClaimsPrincipal user, IConfiguration config) =>
            new MeResponse(user.Identity?.Name ?? "?", config["ICON_BASE_URL"] ?? DefaultIconBase));
    }

    private static async Task<OverviewResponse> OverviewAsync(AgentClient agent, IntegrationHub hub, CancellationToken ct)
    {
        var nodes = Sections.Load(() => agent.GetNodesAsync(ct));
        var metrics = hub.From<IMetricsSource, IReadOnlyDictionary<string, ServerMetrics>>(m => m.GetCurrentAsync(ct));
        var alerts = hub.From<IAlertSource, IReadOnlyList<ActiveAlert>>(a => a.GetFiringAsync(ct));
        var bans = hub.From<IBanManager, IReadOnlyList<BanDecision>>(b => b.GetBansAsync(ct));
        var agents = hub.From<ISecurityPlatform, IReadOnlyList<SecurityAgent>>(s => s.GetAgentsAsync(ct));
        var logins = hub.From<ILogSource, IReadOnlyList<LogEntry>>(
            l => l.QueryAsync(LogKind.SshLogins, Day, limit: OverviewLogins, ct: ct));
        await Task.WhenAll(nodes, metrics, alerts, bans, agents, logins);

        var online = nodes.Result.Data?.Count(n => metrics.Result.Data?.ContainsKey(n.Name) == true) ?? 0;
        return new OverviewResponse(nodes.Result, online, alerts.Result, bans.Result, agents.Result, logins.Result);
    }

    private static async Task<SecurityResponse> SecurityAsync(IntegrationHub hub, CancellationToken ct)
    {
        Task<Section<IReadOnlyList<LogEntry>>> Logs(LogKind kind) =>
            hub.From<ILogSource, IReadOnlyList<LogEntry>>(l => l.QueryAsync(kind, Day, limit: SecurityLogLimit, ct: ct));

        var bans = hub.From<IBanManager, IReadOnlyList<BanDecision>>(b => b.GetBansAsync(ct));
        var f2b = Logs(LogKind.Bans);
        var ssh = Logs(LogKind.SshFailures);
        var siem = Logs(LogKind.SecurityAlerts);
        await Task.WhenAll(bans, f2b, ssh, siem);
        return new SecurityResponse(bans.Result, f2b.Result, ssh.Result, siem.Result);
    }

    private static Task<IResult> BanAsync(BanBody body, ClaimsPrincipal user, IntegrationHub hub, Changes changes, CancellationToken ct)
    {
        var ip = body.Ip.Trim();
        var reason = (body.Reason ?? "").Trim();
        return changes.Run(user, "ban-ip", ip, async () =>
        {
            var manager = hub.Get<IBanManager>() ?? throw new ArgumentException("No ban manager is configured.");
            if (!IPAddress.TryParse(ip, out _)) throw new ArgumentException("Enter a valid IPv4 or IPv6 address.");
            if (!Duration().IsMatch(body.Duration)) throw new ArgumentException("Duration looks like 4h, 24h or 7d.");
            if (reason.Length > MaxReasonLength) throw new ArgumentException($"Reason: at most {MaxReasonLength} characters.");
            await manager.BanAsync(ip, body.Duration, reason, ct);
        }, $"{body.Duration} {reason}");
    }

    private static Task<IResult> UnbanAsync(string ip, ClaimsPrincipal user, IntegrationHub hub, Changes changes, CancellationToken ct) =>
        changes.Run(user, "unban-ip", ip, async () =>
        {
            var manager = hub.Get<IBanManager>() ?? throw new ArgumentException("No ban manager is configured.");
            if (!IPAddress.TryParse(ip, out _)) throw new ArgumentException("Not an IP address.");
            await manager.UnbanAsync(ip, ct);
        });

    private static async Task<AppsResponse> AppsAsync(IntegrationHub hub, IConfiguration config, CancellationToken ct)
    {
        var apps = hub.From<IAppPlatform, IReadOnlyList<AppInfo>>(p => p.GetAppsAsync(ct));
        var sites = hub.From<IAccessGateway, IReadOnlyList<GatewaySite>>(g => g.GetSitesAsync(ct));
        var resources = hub.From<IAccessGateway, IReadOnlyList<GatewayResource>>(g => g.GetResourcesAsync(ct));
        await Task.WhenAll(apps, sites, resources);
        return new AppsResponse(apps.Result, sites.Result, resources.Result, Link(config, "DOKPLOY_HOST"), Link(config, "PANGOLIN_HOST"));
    }

    /// <summary>Deploys only an app the platform itself lists, so a request can't name arbitrary ids.</summary>
    private static async Task<IResult> DeployAsync(
        DeployBody body, ClaimsPrincipal user, IntegrationHub hub, Changes changes, CancellationToken ct)
    {
        if (hub.Get<IAppPlatform>() is not { } platform)
            return Results.Problem("No app platform is configured.", statusCode: StatusCodes.Status400BadRequest);
        var apps = await Sections.Load(() => platform.GetAppsAsync(ct));
        var app = apps.Data?.FirstOrDefault(a => a.Id == body.Id && a.Kind == body.Kind);
        if (app is null)
            return Results.Problem(apps.Error ?? "Unknown app.", statusCode: StatusCodes.Status404NotFound);
        return await changes.Run(user, "deploy", $"{app.Project}/{app.Name}", () => platform.DeployAsync(app, ct));
    }

    private static async Task<IntegrationsResponse> IntegrationsAsync(IntegrationHub hub, AgentClient agent, CancellationToken ct)
    {
        var health = hub.CheckAllAsync(ct);
        var status = Sections.Load(() => agent.GetStatusTextAsync(ct));
        await Task.WhenAll(health, status);

        var agentRow = new IntegrationRow("Host agent", "Servers, firewall, provisioning",
            agent.IsConfigured ? IntegrationState.Ok : IntegrationState.Error,
            agent.IsConfigured ? null : "socket or AGENT_TOKEN missing. Is nivrox-agent running?", null);
        var slugs = hub.All.ToDictionary(i => i.Name, i => i.IconSlug);
        var rows = health.Result.Select(h => new IntegrationRow(h.Name, h.Category, h.State, h.Detail, slugs.GetValueOrDefault(h.Name)));
        return new IntegrationsResponse([agentRow, .. rows], status.Result);
    }

    private static string? Link(IConfiguration config, string key) =>
        string.IsNullOrWhiteSpace(config[key]) ? null : $"https://{config[key]}";

    [GeneratedRegex("^[0-9]{1,4}[smhd]$")]
    private static partial Regex Duration();
}
