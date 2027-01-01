using System.Windows.Controls;

namespace BetterGenshinImpact.View.Controls;

/// <summary>Hosts the run log and read-only archive in both the plan editor and the history window.</summary>
public partial class PuloniaHistoryTabs : UserControl
{
    /// <summary>Binds to the host's existing history ViewModel.</summary>
    public PuloniaHistoryTabs()
    {
        InitializeComponent();
    }
}
