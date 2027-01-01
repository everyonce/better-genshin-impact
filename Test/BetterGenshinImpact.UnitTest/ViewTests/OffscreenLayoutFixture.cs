using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using BetterGenshinImpact.Core.Config;

namespace BetterGenshinImpact.UnitTest.ViewTests;

/// <summary>Serializes process-wide WPF resources and binding trace listeners.</summary>
[CollectionDefinition(nameof(OffscreenLayoutCollection), DisableParallelization = true)]
public sealed class OffscreenLayoutCollection : ICollectionFixture<OffscreenLayoutFixture> { }

/// <summary>
/// WPF permits one Application per process, even after shutdown. Both layout fixtures use the same
/// software-only STA, embedded translations and plain Application without starting BetterGI.
/// </summary>
public sealed class OffscreenLayoutFixture : IAsyncLifetime
{
    /// <summary>Publishes the STA dispatcher only after application resources are ready.</summary>
    private readonly TaskCompletionSource<(Dispatcher Ui, string Root)> _ready = new(TaskCreationOptions.RunContinuationsAsynchronously);

    /// <summary>Reports shutdown and cleanup failures to the test that owns the application.</summary>
    private readonly TaskCompletionSource _stopped = new(TaskCreationOptions.RunContinuationsAsynchronously);

    /// <summary>Starts the software rendering thread without loading App.xaml.</summary>
    public async Task InitializeAsync()
    {
        var thread = new Thread(() =>
        {
            try
            {
                RunDispatcher();
                _stopped.TrySetResult();
            }
            catch (Exception error)
            {
                _ready.TrySetException(error);
                _stopped.TrySetException(error);
            }
        }) { IsBackground = true, Name = "Off-screen WPF layout" };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        await _ready.Task.WaitAsync(TimeSpan.FromSeconds(30));
    }

    /// <summary>Own one plain Application and restore rendering, paths and diagnostics on its original STA.</summary>
    private void RunDispatcher()
    {
        Assert.Null(Application.Current);
        var originalPath = Global.StartUpPath;
        var originalMode = RenderOptions.ProcessRenderMode;
        var root = Path.Combine(Path.GetTempPath(), $"BetterGI-Layout-{Guid.NewGuid():N}");
        var trace = PresentationTraceSources.DataBindingSource;
        var originalLevel = trace.Switch.Level;
        using var errors = new BindingErrors();
        Application? application = null;
        try
        {
            // I18nService checks User/I18n on first use: redirect before loading any view or markup extension.
            Global.StartUpPath = root;
            Assert.False(Directory.Exists(root));
            RenderOptions.ProcessRenderMode = RenderMode.SoftwareOnly;
            trace.Listeners.Add(errors);
            trace.Switch.Level = SourceLevels.Error;
            application = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
            // Only the same WPF-UI theme/control dictionaries used by App.xaml; no application constructor.
            // Typed references load WPF-UI before its compiled resource dictionaries are resolved.
            application.Resources.MergedDictionaries.Add(new Wpf.Ui.Markup.ThemesDictionary
            {
                Theme = Wpf.Ui.Appearance.ApplicationTheme.Dark
            });
            application.Resources.MergedDictionaries.Add(new Wpf.Ui.Markup.ControlsDictionary());
            _ready.TrySetResult((application.Dispatcher, root));
            Dispatcher.Run();
            Assert.True(errors.Text.Length == 0, errors.Text);
        }
        finally
        {
            // Restore shared diagnostics even when template construction, binding or layout fails.
            trace.Listeners.Remove(errors);
            trace.Switch.Level = originalLevel;
            Global.StartUpPath = originalPath;
            RenderOptions.ProcessRenderMode = originalMode;
            if (Application.Current == application)
                application?.Shutdown();
        }
    }

    /// <summary>Runs the assertions on the STA and checks that they opened no windows or store.</summary>
    internal async Task CheckAsync(Action<string> check)
    {
        var (ui, root) = await _ready.Task;
        await ui.InvokeAsync(() =>
        {
            check(root);
            Assert.Empty(Application.Current.Windows.Cast<Window>());
            Assert.Equal(RenderMode.SoftwareOnly, RenderOptions.ProcessRenderMode);
            Assert.False(Directory.Exists(root));
        }).Task.WaitAsync(TimeSpan.FromSeconds(30));
    }

    /// <summary>Waits for all thread-local cleanup before another collection can start.</summary>
    public async Task DisposeAsync()
    {
        var (ui, _) = await _ready.Task;
        await ui.InvokeAsync(() => Application.Current.Shutdown()).Task.WaitAsync(TimeSpan.FromSeconds(30));
        ui.BeginInvokeShutdown(DispatcherPriority.ApplicationIdle);
        await _stopped.Task.WaitAsync(TimeSpan.FromSeconds(30));
    }

    /// <summary>Collects WPF binding errors only while this isolated test owns the trace listener.</summary>
    private sealed class BindingErrors : TraceListener
    {
        /// <summary>Binding diagnostics produced on the dedicated STA.</summary>
        private readonly StringBuilder _text = new();
        /// <summary>Retained error text for the assertion.</summary>
        public string Text => _text.ToString();
        /// <inheritdoc />
        public override void Write(string? message) => _text.Append(message);
        /// <inheritdoc />
        public override void WriteLine(string? message) => _text.AppendLine(message);
    }
}
