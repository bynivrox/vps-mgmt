using System.Collections.Concurrent;
using System.Net;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;

namespace Nivrox.Auth;

/// <summary>
/// Second lock behind Pangolin SSO: one admin account whose password hash lives in .env
/// (CONSOLE_ADMIN_USER / CONSOLE_ADMIN_HASH, format pbkdf2-sha256$iterations$salt$hash).
/// </summary>
public static class LoginEndpoints
{
    private static readonly ConcurrentDictionary<string, (int Fails, DateTimeOffset Until)> Throttle = new();

    public static void MapLogin(this WebApplication app)
    {
        app.MapGet("/login", (HttpContext ctx, string? error) =>
                Results.Content(Page(error is not null), "text/html; charset=utf-8"))
            .AllowAnonymous();

        app.MapPost("/auth/login", async (HttpContext ctx, IConfiguration config, ILoggerFactory logs) =>
            {
                var log = logs.CreateLogger("Login");
                // the form is plain server-rendered HTML: instead of an antiforgery
                // token we require a same-origin request; the cookie is SameSite=Strict as well.
                var origin = ctx.Request.Headers.Origin.ToString();
                // an unparseable Origin (including "null" from sandboxed or privacy-stripped requests) is refused
                if (!string.IsNullOrEmpty(origin) &&
                    (!Uri.TryCreate(origin, UriKind.Absolute, out var originUri) ||
                     !string.Equals(originUri.Host, ctx.Request.Host.Host, StringComparison.OrdinalIgnoreCase)))
                    return Results.BadRequest();

                var ip = ctx.Connection.RemoteIpAddress?.ToString() ?? "?";
                if (Throttle.TryGetValue(ip, out var t) && t.Fails >= 5 && t.Until > DateTimeOffset.UtcNow)
                    return Results.Redirect("/login?error=locked");

                var form = await ctx.Request.ReadFormAsync();
                var user = form["username"].ToString();
                var password = form["password"].ToString();
                var expectedUser = config["CONSOLE_ADMIN_USER"] ?? "admin";
                var ok = CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(user), Encoding.UTF8.GetBytes(expectedUser))
                         & Verify(password, config["CONSOLE_ADMIN_HASH"]);
                if (!ok)
                {
                    Throttle.AddOrUpdate(ip, _ => (1, DateTimeOffset.UtcNow.AddMinutes(15)),
                        (_, old) => (old.Fails + 1, DateTimeOffset.UtcNow.AddMinutes(15)));
                    log.LogWarning("Failed console login for {User} from {Ip}", user, ip);
                    await Task.Delay(Random.Shared.Next(400, 900));
                    return Results.Redirect("/login?error=1");
                }
                Throttle.TryRemove(ip, out _);
                log.LogInformation("Console login for {User} from {Ip}", user, ip);
                var identity = new ClaimsIdentity([new Claim(ClaimTypes.Name, user)], CookieAuthenticationDefaults.AuthenticationScheme);
                await ctx.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme, new ClaimsPrincipal(identity));
                return Results.Redirect("/");
            })
            .AllowAnonymous()
            .DisableAntiforgery();

        app.MapGet("/auth/logout", async (HttpContext ctx) =>
        {
            await ctx.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            return Results.Redirect("/login");
        });
    }

    public static bool Verify(string password, string? stored)
    {
        var parts = stored?.Split('$');
        if (parts is not { Length: 4 } || parts[0] != "pbkdf2-sha256" || !int.TryParse(parts[1], out var iterations)) return false;
        try
        {
            var salt = Convert.FromBase64String(parts[2]);
            var expected = Convert.FromBase64String(parts[3]);
            var actual = Rfc2898DeriveBytes.Pbkdf2(Encoding.UTF8.GetBytes(password), salt, iterations, HashAlgorithmName.SHA256, expected.Length);
            return CryptographicOperations.FixedTimeEquals(actual, expected);
        }
        catch (FormatException) { return false; }
    }

    private static string Page(bool error) => $$"""
        <!DOCTYPE html>
        <html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
        <title>Sign in · NCC</title>
        <style>
          :root { color-scheme: light dark; --bg:#fafafa; --card:#fff; --fg:#09090b; --muted:#71717a; --border:#e4e4e7;
                  --primary:#0038c9; --primary-fg:#ffffff; --ring:#4d86ff; }
          @media (prefers-color-scheme: dark) {
            :root { --bg:#09090b; --card:#18181b; --fg:#fafafa; --muted:#a1a1aa; --border:#27272a;
                    --primary:#4d86ff; --primary-fg:#001233; --ring:#4d86ff; } }
          * { box-sizing:border-box; }
          body { margin:0; min-height:100vh; display:grid; place-items:center; background:var(--bg); color:var(--fg);
                 font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
          form { background:var(--card); border:1px solid var(--border); padding:1.5rem; border-radius:4px;
                 width:min(360px, 92vw); box-shadow:0 1px 2px rgba(0,0,0,.05); display:grid; gap:1rem; }
          .brand { display:flex; align-items:center; gap:.6rem; }
          .mark { width:2rem; height:2rem; background:var(--primary); color:var(--primary-fg);
                  display:grid; place-items:center; font-weight:600; border-radius:3px; font-size:.75rem; letter-spacing:.02em; }
          h1 { font-size:1rem; margin:0; font-weight:600; }
          p.sub { margin:.15rem 0 0; font-size:.85rem; color:var(--muted); }
          label { display:grid; gap:.4rem; font-size:.875rem; font-weight:500; }
          input { height:2.25rem; border-radius:3px; padding:0 .75rem; border:1px solid var(--border); font-size:.875rem;
                  background:transparent; color:inherit; }
          input:focus { outline:none; border-color:var(--ring); box-shadow:0 0 0 3px color-mix(in srgb, var(--ring) 40%, transparent); }
          button { height:2.25rem; border-radius:3px; border:0; background:var(--primary); color:var(--primary-fg);
                   font-size:.875rem; font-weight:500; cursor:pointer; }
          button:hover { opacity:.9; }
          .err { color:#dc2626; border-radius:3px; font-size:.85rem; margin:0; padding:.6rem .75rem; border:1px solid #dc262655; }
        </style></head>
        <body><form method="post" action="/auth/login">
          <div class="brand"><div class="mark">NCC</div>
            <div><h1>Nivrox Cloud Console</h1><p class="sub">Sign in to continue</p></div></div>
          {{(error ? "<p class=\"err\">Wrong username or password, or too many attempts. Try again later.</p>" : "")}}
          <label>Username<input name="username" autocomplete="username" required autofocus></label>
          <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
          <button type="submit">Sign in</button>
        </form></body></html>
        """;
}
