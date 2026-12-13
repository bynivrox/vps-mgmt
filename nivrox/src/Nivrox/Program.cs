using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.HttpOverrides;
using Nivrox.Api;
using Nivrox.Auth;
using Nivrox.Core;
using Nivrox.Integrations;
using Nivrox.Providers;

var builder = WebApplication.CreateBuilder(args);
var dataDir = builder.Configuration["DATA_DIR"] ?? "/data";

builder.Services.ConfigureHttpJsonOptions(o => o.SerializerOptions.Converters.Add(new JsonStringEnumConverter()));
builder.Services.AddProblemDetails();

// --- authentication: Pangolin SSO in front, plus this admin login as a second lock
builder.Services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
    .AddCookie(o =>
    {
        o.LoginPath = "/login";
        o.Cookie.Name = "nivrox";
        o.Cookie.HttpOnly = true;
        o.Cookie.SameSite = SameSiteMode.Strict;
        o.Cookie.SecurePolicy = CookieSecurePolicy.Always;
        o.ExpireTimeSpan = TimeSpan.FromHours(8);
        o.SlidingExpiration = true;
        // the SPA handles 401/403 itself; only page navigations get the redirect to /login
        o.Events.OnRedirectToLogin = ctx => ApiAware(ctx, StatusCodes.Status401Unauthorized);
        o.Events.OnRedirectToAccessDenied = ctx => ApiAware(ctx, StatusCodes.Status403Forbidden);
    });
// everything needs a signed-in user unless an endpoint says AllowAnonymous, the SPA's static files included
builder.Services.AddAuthorizationBuilder()
    .SetFallbackPolicy(new AuthorizationPolicyBuilder().RequireAuthenticatedUser().Build());
builder.Services.AddDataProtection().PersistKeysToFileSystem(new DirectoryInfo(Path.Combine(dataDir, "keys")));

// behind Pangolin's Traefik: trust its X-Forwarded-* headers (the container is only reachable from Docker networks)
builder.Services.Configure<ForwardedHeadersOptions>(o =>
{
    o.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto | ForwardedHeaders.XForwardedHost;
#pragma warning disable ASPDEPR005 // KnownNetworks is superseded in .NET 10 but still works
    o.KnownNetworks.Clear();
#pragma warning restore ASPDEPR005
    o.KnownProxies.Clear();
});

// --- host agent (unix socket) and HTTP clients
builder.Services.AddHttpClient();
builder.Services.AddHttpClient(AgentClient.HttpClientName, c =>
    {
        c.BaseAddress = new Uri("http://agent/");
        c.Timeout = TimeSpan.FromSeconds(150);
        c.DefaultRequestHeaders.Authorization = new("Bearer", builder.Configuration["AGENT_TOKEN"] ?? "");
    })
    .ConfigurePrimaryHttpMessageHandler(() => AgentClient.CreateHandler(AgentClient.SocketPath(builder.Configuration)));
builder.Services.AddHttpClient(WazuhSecurity.HttpClientName, c => c.Timeout = TimeSpan.FromSeconds(20))
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler
    {
        // Wazuh's API uses a self-signed certificate; the connection runs inside WireGuard
        ServerCertificateCustomValidationCallback = HttpClientHandler.DangerousAcceptAnyServerCertificateValidator
    });
builder.Services.AddHttpClient(CloudflareDns.HttpClientName, c =>
{
    c.BaseAddress = new Uri((builder.Configuration["CLOUDFLARE_API_URL"] ?? CloudflareDns.BaseUrl).TrimEnd('/') + "/");
    c.Timeout = TimeSpan.FromSeconds(20);
    c.DefaultRequestHeaders.Authorization = new("Bearer", builder.Configuration["CLOUDFLARE_API_TOKEN"] ?? "");
});
builder.Services.AddSingleton<AgentClient>();
builder.Services.AddSingleton<AuditLog>();
builder.Services.AddSingleton<IntegrationHub>();
builder.Services.AddSingleton<Changes>();
builder.Services.AddSingleton<DnsAssistant>();

// --- integrations: add new backends here (see Providers/README.md)
builder.Services.AddIntegration<PrometheusMetrics>();
builder.Services.AddIntegration<LokiLogs>();
builder.Services.AddIntegration<GrafanaAlerts>();
builder.Services.AddIntegration<DokployPlatform>();
builder.Services.AddIntegration<PangolinGateway>();
builder.Services.AddIntegration<WazuhSecurity>();
builder.Services.AddIntegration<CrowdSecBans>();
builder.Services.AddIntegration<CloudflareDns>();

// --- server providers: add Hetzner, DigitalOcean… here
builder.Services.AddSingleton<IServerProvider, ManualServerProvider>();

var app = builder.Build();

app.UseForwardedHeaders();
if (!app.Environment.IsDevelopment()) app.UseExceptionHandler();
app.Use(async (ctx, next) =>
{
    ctx.Response.Headers["X-Content-Type-Options"] = "nosniff";
    ctx.Response.Headers["X-Frame-Options"] = "DENY";
    // same-origin, not no-referrer: with no-referrer browsers send "Origin: null" on our own form posts,
    // which breaks the login's same-origin check; other sites still get no referrer
    ctx.Response.Headers["Referrer-Policy"] = "same-origin";
    await next();
});
app.UseAuthentication();
app.UseAuthorization();
app.UseDefaultFiles();
app.UseStaticFiles(); // after UseAuthorization, so the fallback policy covers the SPA's files too

app.MapLogin();
app.MapGet("/healthz", () => Results.Ok("ok")).AllowAnonymous();

var api = app.MapGroup("/api").RequireAuthorization().AddEndpointFilter<RequireNccHeader>();
api.MapServerApi();
api.MapConsoleApi();
api.MapDnsApi();
api.MapFallback(() => Results.NotFound());

// in development the SPA is served by Vite (nivrox/web, npm run dev), not from wwwroot: send page requests there
var spaDevServer = app.Environment.IsDevelopment() ? app.Configuration["SPA_DEV_SERVER"] : null;
if (!string.IsNullOrWhiteSpace(spaDevServer))
    app.MapFallback(ctx =>
    {
        ctx.Response.Redirect(spaDevServer.TrimEnd('/') + ctx.Request.Path + ctx.Request.QueryString);
        return Task.CompletedTask;
    }).RequireAuthorization();
else
    app.MapFallbackToFile("index.html").RequireAuthorization();

app.Run();

static Task ApiAware(RedirectContext<CookieAuthenticationOptions> ctx, int status)
{
    if (ctx.Request.Path.StartsWithSegments("/api")) ctx.Response.StatusCode = status;
    else ctx.Response.Redirect(ctx.RedirectUri);
    return Task.CompletedTask;
}
