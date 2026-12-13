namespace Nivrox.Core;

// ============================================================================
// Integration contracts. Every backend (Prometheus, Dokploy, Pangolin, Wazuh…)
// implements IIntegration plus one or more capability interfaces below. Pages
// only depend on the capabilities, so a backend can be swapped or added by
// writing one class and registering it with services.AddIntegration<T>().
// ============================================================================

public enum IntegrationState { NotConfigured, Ok, Error }

public sealed record IntegrationHealth(string Name, string Category, IntegrationState State, string? Detail = null);

public interface IIntegration
{
    /// <summary>Display name, e.g. "Prometheus".</summary>
    string Name { get; }

    /// <summary>What it is used for, e.g. "Metrics", "Apps", "Access".</summary>
    string Category { get; }

    /// <summary>True when its settings (URL, key…) are present.</summary>
    bool IsConfigured { get; }

    /// <summary>Logo name in the Dashboard Icons set (dashboardicons.com), e.g. "grafana"; null for none.</summary>
    string? IconSlug => null;

    Task<IntegrationHealth> CheckAsync(CancellationToken ct = default);
}

/// <summary>Live and historical machine metrics.</summary>
public interface IMetricsSource : IIntegration
{
    Task<IReadOnlyDictionary<string, ServerMetrics>> GetCurrentAsync(CancellationToken ct = default);
    Task<IReadOnlyList<MetricPoint>> GetSeriesAsync(string server, MetricKind kind, TimeSpan range, CancellationToken ct = default);
}

/// <summary>Searchable logs for the security views.</summary>
public interface ILogSource : IIntegration
{
    Task<IReadOnlyList<LogEntry>> QueryAsync(LogKind kind, TimeSpan range, string? server = null, int limit = 100, CancellationToken ct = default);
}

/// <summary>Alerts that are firing right now.</summary>
public interface IAlertSource : IIntegration
{
    Task<IReadOnlyList<ActiveAlert>> GetFiringAsync(CancellationToken ct = default);
}

/// <summary>Where apps are deployed (Dokploy today; Coolify, Portainer… later).</summary>
public interface IAppPlatform : IIntegration
{
    Task<IReadOnlyList<AppInfo>> GetAppsAsync(CancellationToken ct = default);
    Task DeployAsync(AppInfo app, CancellationToken ct = default);
}

/// <summary>How people reach apps (Pangolin today).</summary>
public interface IAccessGateway : IIntegration
{
    Task<IReadOnlyList<GatewaySite>> GetSitesAsync(CancellationToken ct = default);
    Task<IReadOnlyList<GatewayResource>> GetResourcesAsync(CancellationToken ct = default);
}

/// <summary>SIEM / endpoint security (Wazuh today).</summary>
public interface ISecurityPlatform : IIntegration
{
    Task<IReadOnlyList<SecurityAgent>> GetAgentsAsync(CancellationToken ct = default);
}

/// <summary>IP blocking (CrowdSec today).</summary>
public interface IBanManager : IIntegration
{
    Task<IReadOnlyList<BanDecision>> GetBansAsync(CancellationToken ct = default);
    Task BanAsync(string ip, string duration, string reason, CancellationToken ct = default);
    Task UnbanAsync(string ip, CancellationToken ct = default);
}

/// <summary>Something that serves public host names (Dokploy domains, Pangolin resources); the DNS assistant checks them.</summary>
public interface IDomainSource : IIntegration
{
    Task<IReadOnlyList<DomainUse>> GetDomainsAsync(CancellationToken ct = default);
}

/// <summary>DNS zones and records (Cloudflare today; Hetzner DNS, Route 53… later).</summary>
public interface IDnsProvider : IIntegration
{
    Task<IReadOnlyList<DnsZone>> GetZonesAsync(CancellationToken ct = default);
    Task<IReadOnlyList<DnsRecord>> GetRecordsAsync(string zoneId, CancellationToken ct = default);
    Task<DnsRecord> CreateRecordAsync(string zoneId, DnsRecordInput record, CancellationToken ct = default);
    Task<DnsRecord> UpdateRecordAsync(string zoneId, string recordId, DnsRecordInput record, CancellationToken ct = default);
    Task DeleteRecordAsync(string zoneId, string recordId, CancellationToken ct = default);
}

// ------------------------------------------------------------- shared models

public sealed record ServerMetrics(string Server, double? CpuPct, double? MemPct, double? DiskPct, double? UptimeSeconds);

public enum MetricKind { Cpu, Memory, Disk }

public sealed record MetricPoint(DateTimeOffset Time, double Value);

public enum LogKind { SshLogins, SshFailures, Bans, SecurityAlerts }

public sealed record LogEntry(DateTimeOffset Time, string Server, string Message);

public sealed record ActiveAlert(string Name, string Severity, string Summary, DateTimeOffset? Since, string? Server);

public sealed record AppInfo(string Id, string Name, string Kind, string Status, string? Project);

public sealed record GatewaySite(string Id, string Name, bool Online, string Type);

public sealed record GatewayResource(string Id, string Name, string? Domain, bool? AuthRequired);

public sealed record SecurityAgent(string Id, string Name, string Status, string? Version);

public sealed record BanDecision(long? Id, string Ip, string? Scenario, string? Origin, string? Duration, string? Country);

/// <summary>A host name and where it's configured, e.g. ("shop.example.com", "Dokploy", "webshop").</summary>
public sealed record DomainUse(string Host, string Source, string Owner);

public sealed record DnsZone(string Id, string Name, string Status);

/// <summary>A DNS record. Ttl 1 means automatic; Proxied is null for providers without a proxy.</summary>
public sealed record DnsRecord(
    string Id, string Type, string Name, string Content, int Ttl,
    bool? Proxied, bool Proxiable, int? Priority, string? Comment);

/// <summary>What the console sends to create or change a record (Name is fully qualified).</summary>
public sealed record DnsRecordInput(string Type, string Name, string Content, int Ttl, bool Proxied, int? Priority, string? Comment);
