using Nivrox.Core;

namespace Nivrox.Integrations;

/// <summary>CrowdSec bans on the management VPS, read and changed through the host agent (cscli).</summary>
public sealed class CrowdSecBans(AgentClient agent) : IBanManager
{
    public string Name => "CrowdSec";
    public string IconSlug => "crowdsec";
    public string Category => "Firewall";
    public bool IsConfigured => agent.IsConfigured;

    public Task<IReadOnlyList<BanDecision>> GetBansAsync(CancellationToken ct = default) => agent.GetDecisionsAsync(ct);
    public Task BanAsync(string ip, string duration, string reason, CancellationToken ct = default) => agent.BanAsync(ip, duration, reason, ct);
    public Task UnbanAsync(string ip, CancellationToken ct = default) => agent.UnbanAsync(ip, ct);

    public async Task<IntegrationHealth> CheckAsync(CancellationToken ct = default)
    {
        var bans = await agent.GetDecisionsAsync(ct);
        return new IntegrationHealth(Name, Category, IntegrationState.Ok, $"{bans.Count} active bans");
    }
}
