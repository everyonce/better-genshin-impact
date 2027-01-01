using System;
using System.Globalization;
using System.Threading.Tasks;
using BetterGenshinImpact.GameTask.Common.Resin;
using BetterGenshinImpact.Service.I18n;
using BetterGenshinImpact.ViewModel.Resin;
using Xunit;

namespace BetterGenshinImpact.EnglishTest;

/// <summary>Check the count and priority shown to a player planning a domain run.</summary>
public sealed class ResinUsageDisplayTests : IDisposable
{
    /// <summary>Restore the caller's UI language after changing the shared translation service.</summary>
    private readonly CultureInfo _originalCulture = CultureInfo.CurrentUICulture;

    /// <summary>Preserve the default UI culture used by other tests and worker threads.</summary>
    private readonly CultureInfo? _originalThreadCulture = CultureInfo.DefaultThreadCurrentUICulture;

    /// <summary>Use English while the view models format their messages.</summary>
    public ResinUsageDisplayTests()
    {
        I18nService.Instance.ChangeLanguage("en");
    }

    /// <summary>Restore shared localization state so this fixture cannot change later test behavior.</summary>
    public void Dispose()
    {
        I18nService.Instance.ChangeLanguage(_originalCulture.Name);
        CultureInfo.CurrentUICulture = _originalCulture;
        CultureInfo.DefaultThreadCurrentUICulture = _originalThreadCulture;
    }

    /// <summary>A missing count should tell the player what needs attention.</summary>
    [Fact]
    public void EmptyPlanShowsWhatToFillIn()
    {
        var plan = new ResinUsage { Mode = ResinUsageMode.PerType };
        var entry = new ResinUsageEntryViewModel("Domain", ResinCapabilities.Domain, plan, null);

        Assert.Equal("No count has been entered", entry.Problem);
        Assert.Equal(entry.Problem, entry.Summary);
    }

    /// <summary>The summary and editor title should describe the same run.</summary>
    [Fact]
    public void DomainRunShowsRewardCountAndResinPriority()
    {
        var plan = new ResinUsage { Mode = ResinUsageMode.RunCount, RunCount = 6 };
        var entry = new ResinUsageEntryViewModel("Domain", ResinCapabilities.Domain, plan, null);
        var editor = new ResinUsageEditorViewModel(
            "Domain", ResinCapabilities.Domain, plan, _ => Task.FromResult(false));

        Assert.Equal("Claim rewards 6 times · Condensed → Original", entry.Summary);
        Assert.Equal("Resin use · Domain", editor.Title);
    }
}
