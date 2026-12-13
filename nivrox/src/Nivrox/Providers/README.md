# Adding a server provider

A provider answers one question: **"give me a machine I can SSH into as root."**
Everything after that (WireGuard, hardening, firewall, monitoring, SIEM agent) is the same
for every provider and is done by the host agent.

## Steps

1. Create `Providers/HetznerServerProvider.cs` implementing `IServerProvider`.
2. Register it in `Program.cs`:
   ```csharp
   builder.Services.AddSingleton<IServerProvider, HetznerServerProvider>();
   ```
3. Put its token in `/opt/nivrox/.env` (e.g. `HETZNER_TOKEN=...`) and run
   `cd /opt/nivrox && docker compose up -d --build`.

The "Add server" page lists every registered provider. A provider whose `IsConfigured` is false is shown as disabled.

## Example outline (Hetzner Cloud)

Check the endpoints against Hetzner's API documentation before relying on this.

```csharp
public sealed class HetznerServerProvider(IHttpClientFactory http, IConfiguration config) : IServerProvider
{
    public string Id => "hetzner";
    public string DisplayName => "Hetzner Cloud";
    public string Description => "Creates a new Hetzner Cloud server and bootstraps it.";
    public bool IsConfigured => !string.IsNullOrWhiteSpace(config["HETZNER_TOKEN"]);
    public bool CanCreateServers => true;

    public async Task<ProviderOptions> GetOptionsAsync(CancellationToken ct = default)
    {
        // GET /v1/locations, /v1/server_types, /v1/images?type=system
        // map them to ProviderChoice(id, label) lists
    }

    public async Task<ProvisionTarget> PrepareAsync(NewServerRequest r, CancellationToken ct = default)
    {
        // 1. POST /v1/ssh_keys with r.ProvisioningPublicKey (or reuse an existing key with the same fingerprint)
        // 2. POST /v1/servers { name = r.Name, server_type = r.Size, location = r.Location,
        //                       image = r.Image, ssh_keys = [keyId] }
        // 3. read public_net.ipv4.ip from the response
        return new ProvisionTarget(ipv4, 22, RootPassword: null, WaitSeconds: 300);
    }

    public async Task DeleteAsync(string serverName, CancellationToken ct = default)
    {
        // GET /v1/servers?name=serverName → DELETE /v1/servers/{id}
    }
}
```

## Adding an integration (metrics, apps, access, SIEM, bans)

Implement `IIntegration` plus the capability interface it provides (`IMetricsSource`,
`ILogSource`, `IAlertSource`, `IAppPlatform`, `IAccessGateway`, `ISecurityPlatform` or
`IBanManager`, all in `Core/Abstractions.cs`). Then register it:

```csharp
builder.Services.AddIntegration<CoolifyPlatform>();
```

Pages use the first *configured* integration of each capability, so you can register a new one next to the old one and switch between them by changing `.env`.
