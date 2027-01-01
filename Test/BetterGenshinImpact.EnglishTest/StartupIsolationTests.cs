using System;
using Xunit;

namespace BetterGenshinImpact.EnglishTest;

/// <summary>Service lookups from programs that reference BetterGI.</summary>
public sealed class StartupIsolationTests
{
    /// <summary>Reporting an error must work without starting the app.</summary>
    [Fact]
    public void LoggerAndOptionalServicesDoNotStartTheApplication()
    {
        // Check metadata before touching any static members of App.
        var entry = typeof(App).Assembly.EntryPoint;
        Assert.NotNull(entry);
        Assert.Equal("BetterGenshinImpact.Program", entry.DeclaringType?.FullName);
        Assert.True(entry.IsDefined(typeof(STAThreadAttribute), false));

        Assert.NotNull(App.GetLogger<StartupIsolationTests>());
        Assert.Null(App.GetService<IServiceProvider>());
        Assert.Null(App.GetService(typeof(IServiceProvider)));
        Assert.Throws<InvalidOperationException>(() => App.ServiceProvider);
    }
}
