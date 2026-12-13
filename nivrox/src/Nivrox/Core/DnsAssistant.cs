using System.Net;
using System.Net.Sockets;

namespace Nivrox.Core;

public enum DomainDnsStatus { Ok, Missing, Elsewhere, Wildcard, NoZone }

/// <summary>Where new records point: the management VPS, which runs Pangolin's Traefik for every app.</summary>
public sealed record DnsTarget(string? Ipv4, string? Ipv6, string Source);

public sealed record DomainCheck(
    string Host, IReadOnlyList<DomainUse> UsedBy, DomainDnsStatus Status,
    string? ZoneId, string? ZoneName, IReadOnlyList<DnsRecord> Records);

public sealed record DnsAssistantReport(
    bool DnsConfigured, DnsTarget? Target, IReadOnlyList<DomainCheck> Domains, IReadOnlyList<string> Errors);

/// <summary>
/// Finds host names configured in Dokploy or Pangolin that have no DNS record yet, and creates the
/// missing records. The fix is recomputed on the server: a request can only name a host, never a value.
/// </summary>
public sealed class DnsAssistant(IntegrationHub hub, IConfiguration config)
{
    private const int AutoTtl = 1;
    private const int MaxCommentLength = 100;
    private static readonly string[] AddressTypes = ["A", "AAAA", "CNAME"];

    public async Task<DnsAssistantReport> CheckAsync(CancellationToken ct = default)
    {
        var errors = new List<string>();
        var uses = await DomainUsesAsync(errors, ct);
        var hosts = uses.GroupBy(u => u.Host).OrderBy(g => g.Key).ToList();

        if (hub.Get<IDnsProvider>() is not { } dns)
            return new DnsAssistantReport(false, null,
                hosts.Select(g => new DomainCheck(g.Key, g.ToList(), DomainDnsStatus.NoZone, null, null, [])).ToList(), errors);

        var zones = await dns.GetZonesAsync(ct);
        var records = new Dictionary<string, IReadOnlyList<DnsRecord>>();
        foreach (var zone in hosts.Select(g => ZoneOf(g.Key, zones)).OfType<DnsZone>().DistinctBy(z => z.Id))
            records[zone.Id] = await dns.GetRecordsAsync(zone.Id, ct);

        var target = await TargetAsync(dns, zones, records, ct);
        var checks = hosts.Select(g => Check(g.Key, g.ToList(), ZoneOf(g.Key, zones), records, target)).ToList();
        return new DnsAssistantReport(true, target, checks, errors);
    }

    /// <summary>Creates the A (and AAAA) record for a host that Dokploy or Pangolin uses and that has none.</summary>
    public async Task<IReadOnlyList<DnsRecord>> FixAsync(string host, CancellationToken ct = default)
    {
        var name = host.Trim().TrimEnd('.').ToLowerInvariant();
        var dns = hub.Get<IDnsProvider>() ?? throw new ArgumentException("No DNS provider is configured.");
        var report = await CheckAsync(ct);
        var check = report.Domains.FirstOrDefault(d => d.Host == name)
                    ?? throw new ArgumentException($"{name} is not a domain of Dokploy or Pangolin.");
        if (check.Status != DomainDnsStatus.Missing || check.ZoneId is null)
            throw new ArgumentException($"{name} doesn't need a new record ({check.Status}).");
        if (report.Target is not { } target || (target.Ipv4 is null && target.Ipv6 is null))
            throw new InvalidOperationException("Unknown target IP: set DNS_TARGET_IPV4 in /opt/nivrox/.env.");

        var comment = Truncate($"NCC: {string.Join(", ", check.UsedBy.Select(u => $"{u.Source} {u.Owner}"))}");
        var created = new List<DnsRecord>();
        if (target.Ipv4 is { } v4)
            created.Add(await dns.CreateRecordAsync(check.ZoneId, new DnsRecordInput("A", name, v4, AutoTtl, false, null, comment), ct));
        if (target.Ipv6 is { } v6)
            created.Add(await dns.CreateRecordAsync(check.ZoneId, new DnsRecordInput("AAAA", name, v6, AutoTtl, false, null, comment), ct));
        return created;
    }

    private async Task<List<DomainUse>> DomainUsesAsync(List<string> errors, CancellationToken ct)
    {
        var results = await Task.WhenAll(hub.GetAll<IDomainSource>().Select(async source =>
        {
            try { return await source.GetDomainsAsync(ct); }
            catch (Exception e)
            {
                lock (errors) errors.Add($"{source.Name}: {e.Message}");
                return (IReadOnlyList<DomainUse>)[];
            }
        }));
        return results.SelectMany(r => r).Where(u => u.Host.Contains('.')).ToList();
    }

    private static DomainCheck Check(
        string host, IReadOnlyList<DomainUse> usedBy, DnsZone? zone,
        Dictionary<string, IReadOnlyList<DnsRecord>> records, DnsTarget? target)
    {
        if (zone is null) return new DomainCheck(host, usedBy, DomainDnsStatus.NoZone, null, null, []);
        var all = records.GetValueOrDefault(zone.Id) ?? [];
        var own = all.Where(r => r.Name == host && AddressTypes.Contains(r.Type)).ToList();
        DomainDnsStatus status;
        if (own.Count == 0)
        {
            var wildcard = host == zone.Name ? null : "*." + host[(host.IndexOf('.') + 1)..];
            own = all.Where(r => r.Name == wildcard && AddressTypes.Contains(r.Type)).ToList();
            status = own.Count > 0 ? DomainDnsStatus.Wildcard : DomainDnsStatus.Missing;
        }
        else
        {
            var targets = new[] { target?.Ipv4, target?.Ipv6 }.OfType<string>().ToList();
            var pointsHome = targets.Count == 0 || own.Any(r => r.Type == "CNAME" || targets.Contains(r.Content));
            status = pointsHome ? DomainDnsStatus.Ok : DomainDnsStatus.Elsewhere;
        }
        return new DomainCheck(host, usedBy, status, zone.Id, zone.Name, own);
    }

    /// <summary>The most specific zone that contains the host (sub.example.com before example.com).</summary>
    private static DnsZone? ZoneOf(string host, IReadOnlyList<DnsZone> zones) =>
        zones.Where(z => host == z.Name || host.EndsWith("." + z.Name, StringComparison.Ordinal))
            .MaxBy(z => z.Name.Length);

    private async Task<DnsTarget?> TargetAsync(
        IDnsProvider dns, IReadOnlyList<DnsZone> zones, Dictionary<string, IReadOnlyList<DnsRecord>> records, CancellationToken ct)
    {
        var v4 = Ip(config["DNS_TARGET_IPV4"], AddressFamily.InterNetwork);
        var v6 = Ip(config["DNS_TARGET_IPV6"], AddressFamily.InterNetworkV6);
        if (v4 is not null || v6 is not null) return new DnsTarget(v4, v6, "DNS_TARGET_IPV4/IPV6 setting");

        var pangolin = config["PANGOLIN_HOST"]?.Trim().TrimEnd('.').ToLowerInvariant();
        if (string.IsNullOrEmpty(pangolin)) return null;

        if (ZoneOf(pangolin, zones) is { } zone)
        {
            if (!records.TryGetValue(zone.Id, out var zoneRecords))
                records[zone.Id] = zoneRecords = await dns.GetRecordsAsync(zone.Id, ct);
            var own = zoneRecords.Where(r => r.Name == pangolin).ToList();
            v4 = own.FirstOrDefault(r => r.Type == "A")?.Content;
            v6 = own.FirstOrDefault(r => r.Type == "AAAA")?.Content;
            if (v4 is not null || v6 is not null) return new DnsTarget(v4, v6, $"same as {pangolin}");
        }

        try
        {
            var addresses = await Dns.GetHostAddressesAsync(pangolin, ct);
            v4 = addresses.FirstOrDefault(a => a.AddressFamily == AddressFamily.InterNetwork)?.ToString();
            v6 = addresses.FirstOrDefault(a => a.AddressFamily == AddressFamily.InterNetworkV6)?.ToString();
            return v4 is null && v6 is null ? null : new DnsTarget(v4, v6, $"{pangolin} resolves to it");
        }
        catch (SocketException) { return null; }
    }

    private static string? Ip(string? value, AddressFamily family) =>
        IPAddress.TryParse(value?.Trim(), out var ip) && ip.AddressFamily == family ? ip.ToString() : null;

    private static string Truncate(string s) => s.Length <= MaxCommentLength ? s : s[..(MaxCommentLength - 1)] + "…";
}
