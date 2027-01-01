using System.IO;
using System.Runtime.CompilerServices;
using BetterGenshinImpact.Core.Config;
using BetterGenshinImpact.Service.I18n;

namespace BetterGenshinImpact.UnitTest;

/// <summary>The upstream unit fixtures assert the original UI strings. EnglishTest exercises the fork’s English default.</summary>
internal static class TestLanguage
{
    /// <summary>Select the language once before parallel tests start, independent of the host Windows culture.</summary>
    [ModuleInitializer]
    internal static void UseFixtureLanguage()
    {
        // First use checks User/I18n. Use only embedded translations even if the developer has local language packs.
        var originalPath = Global.StartUpPath;
        try
        {
            Global.StartUpPath = Path.Combine(Path.GetTempPath(), $"BetterGI-UnitTest-{Guid.NewGuid():N}");
            I18nService.Instance.ChangeLanguage("zh-Hans");
        }
        finally
        {
            Global.StartUpPath = originalPath;
        }
    }
}
