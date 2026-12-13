namespace Nivrox.Providers;

// ============================================================================
// Server providers: where a new VPS comes from. The console asks the chosen
// provider for a reachable machine (an existing one, or one it creates through
// the provider's API), then bootstraps it the same way for every provider.
//
// To add a provider (Hetzner Cloud, DigitalOcean, Scaleway…):
//   1. Implement IServerProvider in a new class in this folder.
//   2. Register it in Program.cs: builder.Services.AddSingleton<IServerProvider, MyProvider>();
//   3. Read its API token from configuration (e.g. HETZNER_TOKEN in /opt/nivrox/.env)
//      and return IsConfigured = false while it's missing.
// See Providers/README.md for a worked example.
// ============================================================================

public interface IServerProvider
{
    /// <summary>Stable id, e.g. "manual", "hetzner".</summary>
    string Id { get; }
    string DisplayName { get; }
    string Description { get; }
    bool IsConfigured { get; }

    /// <summary>Logo name in the Dashboard Icons set, e.g. "hetzner"; null for none.</summary>
    string? IconSlug => null;

    /// <summary>True if the provider can create (and delete) servers itself.</summary>
    bool CanCreateServers { get; }

    /// <summary>Choices for the "new server" form (empty for providers that don't create servers).</summary>
    Task<ProviderOptions> GetOptionsAsync(CancellationToken ct = default);

    /// <summary>
    /// Returns a machine the console can SSH into as root. A creating provider orders the
    /// server here (installing <see cref="NewServerRequest.ProvisioningPublicKey"/> as its
    /// root key) and returns as soon as it has an IP; the console keeps retrying SSH while it boots.
    /// </summary>
    Task<ProvisionTarget> PrepareAsync(NewServerRequest request, CancellationToken ct = default);

    /// <summary>Deletes the server at the provider. Providers that can't, do nothing.</summary>
    Task DeleteAsync(string serverName, CancellationToken ct = default);
}

public sealed record ProviderChoice(string Id, string Label);

public sealed record ProviderOptions(
    IReadOnlyList<ProviderChoice> Locations,
    IReadOnlyList<ProviderChoice> Sizes,
    IReadOnlyList<ProviderChoice> Images)
{
    public static readonly ProviderOptions None = new([], [], []);
}

public sealed record NewServerRequest
{
    public required string Name { get; init; }
    public required string ProvisioningPublicKey { get; init; }

    // providers that create servers
    public string? Location { get; init; }
    public string? Size { get; init; }
    public string? Image { get; init; }

    // the manual provider (an existing VPS)
    public string? Host { get; init; }
    public int Port { get; init; } = 22;
    public string? RootPassword { get; init; }
}

/// <summary>How to reach the machine. WaitSeconds &gt; 0 means "still booting, keep retrying SSH".</summary>
public sealed record ProvisionTarget(string Host, int Port, string? RootPassword, int WaitSeconds);
