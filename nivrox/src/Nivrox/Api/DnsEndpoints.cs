using System.Net;
using System.Net.Sockets;
using System.Security.Claims;
using System.Text.RegularExpressions;
using Nivrox.Core;

namespace Nivrox.Api;

public sealed record DnsRecordsResponse(DnsZone Zone, IReadOnlyList<DnsRecord> Records, IReadOnlyList<string> InUse);

public sealed record DnsRecordBody(string Type, string Name, string Content, int Ttl, bool Proxied, int? Priority, string? Comment);

public sealed record DnsFixBody(string Host);

/// <summary>The services every DNS change needs, bound by minimal APIs with [AsParameters].</summary>
public sealed record DnsRequest(ClaimsPrincipal User, IntegrationHub Hub, Changes Changes, CancellationToken Ct);

public static partial class DnsEndpoints
{
    private const int AutoTtl = 1;
    private const int MinTtl = 60;
    private const int MaxTtl = 86400;
    private const int MaxTxtLength = 2048;
    private const int MaxCommentLength = 100;
    private const int MaxPriority = 65535;
    private static readonly string[] Types = ["A", "AAAA", "CNAME", "TXT", "MX", "NS"];
    private static readonly string[] Proxiable = ["A", "AAAA", "CNAME"];
    private static readonly string[] StackHosts = ["PANGOLIN_HOST", "DOKPLOY_HOST", "GRAFANA_HOST"];

    public static void MapDnsApi(this RouteGroupBuilder api)
    {
        var dns = api.MapGroup("/dns");
        dns.MapGet("/zones", (IntegrationHub hub, CancellationToken ct) =>
            hub.From<IDnsProvider, IReadOnlyList<DnsZone>>(d => d.GetZonesAsync(ct)));
        dns.MapGet("/zones/{zoneId}/records", RecordsAsync);
        dns.MapPost("/zones/{zoneId}/records", CreateAsync);
        dns.MapPut("/zones/{zoneId}/records/{recordId}", UpdateAsync);
        dns.MapDelete("/zones/{zoneId}/records/{recordId}", DeleteAsync);
        dns.MapGet("/assistant", (DnsAssistant assistant, CancellationToken ct) => Sections.Load(() => assistant.CheckAsync(ct)));
        dns.MapPost("/assistant/fix", (DnsFixBody body, DnsAssistant assistant, [AsParameters] DnsRequest req) =>
            req.Changes.Run(req.User, "dns-autoconfigure", body.Host, () => assistant.FixAsync(body.Host, req.Ct)));
    }

    private static async Task<IResult> RecordsAsync(
        string zoneId, HttpContext ctx, IntegrationHub hub, IConfiguration config, CancellationToken ct)
    {
        if (hub.Get<IDnsProvider>() is not { } dns) return NotConfigured();
        var zone = await FindZone(dns, zoneId, ct);
        if (zone is null) return Results.Problem("Unknown zone.", statusCode: StatusCodes.Status404NotFound);
        var records = await Sections.Load(() => dns.GetRecordsAsync(zone.Id, ct));
        if (records.Error is not null) return Results.Problem(records.Error, statusCode: StatusCodes.Status502BadGateway);
        return Results.Ok(new DnsRecordsResponse(zone, records.Data!, InUse(ctx, config)));
    }

    private static Task<IResult> CreateAsync(string zoneId, DnsRecordBody body, [AsParameters] DnsRequest req) =>
        Change(req, "dns-create", zoneId, body, (dns, zone, input) => dns.CreateRecordAsync(zone.Id, input, req.Ct));

    private static Task<IResult> UpdateAsync(string zoneId, string recordId, DnsRecordBody body, [AsParameters] DnsRequest req) =>
        Change(req, "dns-update", zoneId, body, (dns, zone, input) =>
        {
            RequireRecordId(recordId);
            return dns.UpdateRecordAsync(zone.Id, recordId, input, req.Ct);
        });

    private static async Task<IResult> DeleteAsync(string zoneId, string recordId, [AsParameters] DnsRequest req)
    {
        if (req.Hub.Get<IDnsProvider>() is not { } dns) return NotConfigured();
        var zone = await FindZone(dns, zoneId, req.Ct);
        if (zone is null) return Results.Problem("Unknown zone.", statusCode: StatusCodes.Status404NotFound);
        // name the record in the audit log, not just its id
        var records = await Sections.Load(() => dns.GetRecordsAsync(zone.Id, req.Ct));
        var existing = records.Data?.FirstOrDefault(r => r.Id == recordId);
        var target = existing is null ? $"{zone.Name} record {recordId}" : $"{existing.Name} {existing.Type}";
        return await req.Changes.Run(req.User, "dns-delete", target, () =>
        {
            RequireRecordId(recordId);
            return dns.DeleteRecordAsync(zone.Id, recordId, req.Ct);
        }, existing?.Content);
    }

    /// <summary>Validates the zone and the record, then runs and audits the change.</summary>
    private static async Task<IResult> Change(
        DnsRequest req, string action, string zoneId, DnsRecordBody body,
        Func<IDnsProvider, DnsZone, DnsRecordInput, Task<DnsRecord>> change)
    {
        if (req.Hub.Get<IDnsProvider>() is not { } dns) return NotConfigured();
        var zone = await FindZone(dns, zoneId, req.Ct);
        if (zone is null) return Results.Problem("Unknown zone.", statusCode: StatusCodes.Status404NotFound);
        var name = FullName(body.Name, zone.Name);
        return await req.Changes.Run(req.User, action, $"{name} {body.Type}",
            () => change(dns, zone, Validate(body, name)), body.Content);
    }

    private static IResult NotConfigured() =>
        Results.Problem("No DNS provider is configured.", statusCode: StatusCodes.Status400BadRequest);

    /// <summary>Only zones the token can list may be read or changed; also guards the id used in the provider URL.</summary>
    private static async Task<DnsZone?> FindZone(IDnsProvider dns, string zoneId, CancellationToken ct) =>
        (await dns.GetZonesAsync(ct)).FirstOrDefault(z => z.Id == zoneId);

    private static void RequireRecordId(string recordId)
    {
        if (!RecordId().IsMatch(recordId)) throw new ArgumentException("Not a record id.");
    }

    /// <summary>"@" is the zone apex; a name without the zone suffix is relative to the zone.</summary>
    private static string FullName(string name, string zone)
    {
        var n = name.Trim().TrimEnd('.').ToLowerInvariant();
        if (n is "" or "@") return zone;
        return n == zone || n.EndsWith("." + zone, StringComparison.Ordinal) ? n : $"{n}.{zone}";
    }

    private static DnsRecordInput Validate(DnsRecordBody body, string name)
    {
        var type = body.Type.Trim().ToUpperInvariant();
        var content = body.Content.Trim();
        if (!Types.Contains(type)) throw new ArgumentException($"Record type must be one of {string.Join(", ", Types)}.");
        if (!RecordName().IsMatch(name))
            throw new ArgumentException("Name: letters, digits, dashes and underscores; * is allowed as the first label.");
        if (body.Ttl != AutoTtl && body.Ttl is < MinTtl or > MaxTtl)
            throw new ArgumentException($"TTL must be Auto or between {MinTtl} and {MaxTtl} seconds.");
        if (body.Proxied && !Proxiable.Contains(type))
            throw new ArgumentException($"Only {string.Join(", ", Proxiable)} records can be proxied.");
        if (body.Comment is { Length: > MaxCommentLength })
            throw new ArgumentException($"Comment: at most {MaxCommentLength} characters.");

        var valid = type switch
        {
            "A" => IPAddress.TryParse(content, out var v4) && v4.AddressFamily == AddressFamily.InterNetwork,
            "AAAA" => IPAddress.TryParse(content, out var v6) && v6.AddressFamily == AddressFamily.InterNetworkV6,
            "TXT" => content.Length is > 0 and <= MaxTxtLength,
            _ => HostName().IsMatch(content.TrimEnd('.')),
        };
        if (!valid) throw new ArgumentException(type switch
        {
            "A" => "Content must be an IPv4 address.",
            "AAAA" => "Content must be an IPv6 address.",
            "TXT" => $"TXT content must be 1 to {MaxTxtLength} characters.",
            _ => "Content must be a host name.",
        });
        if (type == "MX" && body.Priority is not (>= 0 and <= MaxPriority))
            throw new ArgumentException($"MX priority must be between 0 and {MaxPriority}.");

        return new DnsRecordInput(type, name, content, body.Ttl, body.Proxied, body.Priority, body.Comment?.Trim());
    }

    /// <summary>Host names the stack itself depends on: changing their records can lock you out of the console.</summary>
    private static IReadOnlyList<string> InUse(HttpContext ctx, IConfiguration config) =>
        StackHosts.Select(k => config[k]).Append(ctx.Request.Host.Host)
            .Where(h => !string.IsNullOrWhiteSpace(h) && h != "localhost")
            .Select(h => h!.Trim().TrimEnd('.').ToLowerInvariant())
            .Distinct().ToList();

    [GeneratedRegex("^[0-9a-f]{32}$")]
    private static partial Regex RecordId();

    [GeneratedRegex(@"^(\*\.)?([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?)(\.[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?)*$")]
    private static partial Regex RecordName();

    private const string Label = "[A-Za-z0-9_]([A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?";

    [GeneratedRegex(@"^(?=.{1,253}$)" + Label + @"(\." + Label + ")*$")]
    private static partial Regex HostName();
}
