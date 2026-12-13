using System.Security.Claims;
using Nivrox.Core;

namespace Nivrox.Api;

/// <summary>One part of a page: its data, or why it is missing. One broken backend never breaks a whole response.</summary>
public sealed record Section<T>(T? Data, string? Error, bool Configured = true)
{
    public static Section<T> NotConfigured { get; } = new(default, null, false);
}

public static class Sections
{
    public static async Task<Section<T>> Load<T>(Func<Task<T>> load)
    {
        try { return new Section<T>(await load(), null); }
        catch (Exception e) { return new Section<T>(default, e.Message); }
    }

    /// <summary>Loads from the configured integration of a capability; NotConfigured when there is none.</summary>
    public static Task<Section<T>> From<TCap, T>(this IntegrationHub hub, Func<TCap, Task<T>> load)
        where TCap : class, IIntegration =>
        hub.Get<TCap>() is { } cap ? Load(() => load(cap)) : Task.FromResult(Section<T>.NotConfigured);
}

/// <summary>Runs a change, records it in the audit log and turns the outcome into an HTTP result.</summary>
public sealed class Changes(AuditLog audit)
{
    public async Task<IResult> Run<T>(ClaimsPrincipal user, string action, string target, Func<Task<T>> change, string? detail = null)
    {
        var name = user.Identity?.Name ?? "?";
        try
        {
            var result = await change();
            await audit.WriteAsync(name, action, target, true, detail);
            return Results.Ok(result);
        }
        catch (ArgumentException e)
        {
            await audit.WriteAsync(name, action, target, false, e.Message);
            return Results.Problem(e.Message, statusCode: StatusCodes.Status400BadRequest);
        }
        catch (Exception e)
        {
            await audit.WriteAsync(name, action, target, false, e.Message);
            return Results.Problem(e.Message, statusCode: StatusCodes.Status502BadGateway);
        }
    }

    public Task<IResult> Run(ClaimsPrincipal user, string action, string target, Func<Task> change, string? detail = null) =>
        Run(user, action, target, async () => { await change(); return new { ok = true }; }, detail);
}

/// <summary>
/// CSRF defence for the JSON API on top of SameSite=Strict: a mutation must carry X-NCC: 1, a header a
/// cross-site form cannot set and a cross-site fetch cannot send without a CORS preflight (which we never allow).
/// </summary>
public sealed class RequireNccHeader : IEndpointFilter
{
    public const string Header = "X-NCC";

    public ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var req = context.HttpContext.Request;
        var safe = HttpMethods.IsGet(req.Method) || HttpMethods.IsHead(req.Method) || HttpMethods.IsOptions(req.Method);
        if (!safe && req.Headers[Header] != "1")
            return ValueTask.FromResult<object?>(Results.Problem("Missing X-NCC header.", statusCode: StatusCodes.Status403Forbidden));
        return next(context);
    }
}
