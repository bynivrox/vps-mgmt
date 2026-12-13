namespace Nivrox.Core;

/// <summary>Finds the configured implementation of a capability, if any.</summary>
public sealed class IntegrationHub(IServiceProvider services)
{
    /// <summary>The first configured integration of this capability, or null.</summary>
    public T? Get<T>() where T : class, IIntegration =>
        services.GetServices<T>().FirstOrDefault(i => i.IsConfigured);

    /// <summary>Every configured integration of this capability (e.g. all domain sources).</summary>
    public IReadOnlyList<T> GetAll<T>() where T : class, IIntegration =>
        services.GetServices<T>().Where(i => i.IsConfigured).ToList();

    public IReadOnlyList<IIntegration> All => services.GetServices<IIntegration>().ToList();

    public async Task<IReadOnlyList<IntegrationHealth>> CheckAllAsync(CancellationToken ct = default)
    {
        var checks = All.Select(async i =>
        {
            if (!i.IsConfigured) return new IntegrationHealth(i.Name, i.Category, IntegrationState.NotConfigured);
            try { return await i.CheckAsync(ct); }
            catch (Exception e) { return new IntegrationHealth(i.Name, i.Category, IntegrationState.Error, e.Message); }
        });
        return await Task.WhenAll(checks);
    }
}

public static class IntegrationRegistration
{
    /// <summary>
    /// Registers an integration once and exposes it under IIntegration and every
    /// capability interface it implements (IMetricsSource, IAppPlatform…).
    /// </summary>
    public static IServiceCollection AddIntegration<TImpl>(this IServiceCollection services)
        where TImpl : class, IIntegration
    {
        services.AddSingleton<TImpl>();
        services.AddSingleton<IIntegration>(sp => sp.GetRequiredService<TImpl>());
        foreach (var capability in typeof(TImpl).GetInterfaces()
                     .Where(i => i != typeof(IIntegration) && typeof(IIntegration).IsAssignableFrom(i)))
        {
            services.AddSingleton(capability, sp => sp.GetRequiredService<TImpl>());
        }
        return services;
    }
}
