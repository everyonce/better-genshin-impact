using System;
using System.Reflection;
using BetterGenshinImpact.Helpers;
using BetterGenshinImpact.Service.Instance;

namespace BetterGenshinImpact;

/// <summary>Entry point for the BetterGI executable.</summary>
internal static class Program
{
    /// <summary>
    /// Check installation, elevation and instance ownership before WPF loads application
    /// resources. Other programs referencing this assembly can use its types without
    /// starting BetterGI or terminating their own process.
    /// </summary>
    [STAThread]
    private static void Main()
    {
        if (Assembly.GetEntryAssembly() != typeof(Program).Assembly)
        {
            throw new InvalidOperationException("Start BetterGI as a separate executable.");
        }

        RuntimeHelper.CheckIntegration();
        RuntimeHelper.EnsureElevated();
        InstanceBootstrap.Initialize();
        App.Main();
    }
}
