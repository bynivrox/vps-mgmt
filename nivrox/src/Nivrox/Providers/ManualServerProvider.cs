using System.Net;
using System.Text.RegularExpressions;

namespace Nivrox.Providers;

/// <summary>A VPS you already created anywhere: the console only needs its IP and root access.</summary>
public sealed partial class ManualServerProvider : IServerProvider
{
    public string Id => "manual";
    public string DisplayName => "Existing VPS (any provider)";
    public string Description =>
        "Create the VPS at your provider first. Add the provisioning key as its root SSH key, " +
        "or give the root password once (only used for the first login).";
    public bool IsConfigured => true;
    public bool CanCreateServers => false;

    public Task<ProviderOptions> GetOptionsAsync(CancellationToken ct = default) => Task.FromResult(ProviderOptions.None);

    public Task<ProvisionTarget> PrepareAsync(NewServerRequest request, CancellationToken ct = default)
    {
        var host = request.Host?.Trim() ?? "";
        if (!IPAddress.TryParse(host, out _) && !HostName().IsMatch(host))
            throw new ArgumentException("Enter the server's public IP address or hostname.");
        if (request.Port is < 1 or > 65535)
            throw new ArgumentException("SSH port must be between 1 and 65535.");
        return Task.FromResult(new ProvisionTarget(host, request.Port,
            string.IsNullOrEmpty(request.RootPassword) ? null : request.RootPassword, WaitSeconds: 0));
    }

    public Task DeleteAsync(string serverName, CancellationToken ct = default) => Task.CompletedTask;

    [GeneratedRegex(@"^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$")]
    private static partial Regex HostName();
}
