using Microsoft.AspNetCore.Components;
using Microsoft.AspNetCore.Components.Authorization;
using MudBlazor;
using Nivrox.Core;

namespace Nivrox.Components.Shared;

/// <summary>Base for pages: current user, audit trail and error reporting in one place.</summary>
public abstract class ConsolePage : ComponentBase
{
    [CascadingParameter] private Task<AuthenticationState>? AuthState { get; set; }
    [Inject] protected AuditLog Audit { get; set; } = default!;
    [Inject] protected ISnackbar Snackbar { get; set; } = default!;
    [Inject] protected IntegrationHub Hub { get; set; } = default!;

    protected async Task<string> UserAsync() =>
        AuthState is null ? "?" : (await AuthState).User.Identity?.Name ?? "?";

    /// <summary>Runs a change, records it in the audit log and shows the outcome.</summary>
    protected async Task<bool> ChangeAsync(string action, string target, Func<Task> change, string? success = null)
    {
        var user = await UserAsync();
        try
        {
            await change();
            await Audit.WriteAsync(user, action, target, true);
            if (success is not null) Snackbar.Add(success, Severity.Success);
            return true;
        }
        catch (Exception e)
        {
            await Audit.WriteAsync(user, action, target, false, e.Message);
            Snackbar.Add($"{action} failed: {e.Message}", Severity.Error);
            return false;
        }
    }

    /// <summary>Loads data; returns the error message instead of throwing so one broken backend can't break a page.</summary>
    protected static async Task<(T? Value, string? Error)> TryLoad<T>(Func<Task<T>> load)
    {
        try { return (await load(), null); }
        catch (Exception e) { return (default, e.Message); }
    }

    /// <summary>Like TryLoad, from the configured integration of a capability; (null, null) when none is configured.</summary>
    protected Task<(T? Value, string? Error)> LoadFrom<TCap, T>(Func<TCap, Task<T>> load) where TCap : class, IIntegration =>
        Hub.Get<TCap>() is { } cap ? TryLoad(() => load(cap)) : Task.FromResult<(T? Value, string? Error)>((default, null));
}
