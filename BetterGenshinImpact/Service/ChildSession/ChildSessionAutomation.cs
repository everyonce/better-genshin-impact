using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using BetterGenshinImpact.Helpers;
using BetterGenshinImpact.Service;
using Microsoft.Extensions.Logging;
using BetterGenshinImpact.Service.GameHosting;
using BetterGenshinImpact.Service.Instance;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Win32;

namespace BetterGenshinImpact.Service.ChildSession;

/// <summary>Explicit automation entry points; all UI/session state changes remain on the WPF dispatcher.</summary>
public sealed partial class ChildSessionService
{
    /// <summary>Prevent reconnects or notifications from restoring the host without an explicit show request.</summary>
    private bool _automationKeepMinimized = CommandLineOptions.Instance.AutomationMode;
    /// <summary>One bounded connection/child launch at a time.</summary>
    private Task? _automationStartTask;
    /// <summary>Cancel the currently pending connection without logging off an existing child session.</summary>
    private CancellationTokenSource? _automationStartCancellation;
    /// <summary>Generation and captured operation prevent a queued login callback from adopting new intent.</summary>
    private long _automationStartGeneration;
    /// <summary>Current or last automated launch; mode is never changed while the operation is active.</summary>
    private ChildSessionStartupOperation? _automationStartup;
    /// <summary>The Windows session containing this particular BetterGI instance.</summary>
    private readonly InstanceBootstrap _bootstrap;

    /// <summary>Which account was confirmed by the connected worker.</summary>
    public string? AutomationAccountId { get; private set; }
    /// <summary>Connection identity also protects delayed manual callbacks across disconnect/reconnect.</summary>
    private long _childConnectionGeneration;

    /// <summary>Machine-readable connection/launch result, independent of localized UI status text.</summary>
    public string AutomationState { get; private set; } = "idle";
    /// <summary>Last structured workflow failure; credentials are never included.</summary>
    public string? AutomationError { get; private set; }
    /// <summary>Current/last explicit child startup intent; null means no automated operation has been admitted.</summary>
    public string? AutomationStartupMode => _automationStartup?.Mode;
    /// <summary>Keep transient RDP notifications off the main desktop during a background run.</summary>
    internal bool IsBackgroundConnection => _automationKeepMinimized;

    /// <summary>Whether the host window is currently minimized; query only on the UI dispatcher.</summary>
    public bool IsWindowMinimized => _desktopWindow?.WindowState == WindowState.Minimized;

    /// <summary>Start the real RDP connection and its BetterGI child without blocking the control pipe.</summary>
    public void BeginAutomationStart(string? startupMode = null, string? accountId = null) =>
        BeginAutomationStart(startupMode, accountId, null);

    /// <summary>Start a shortcut through the same single, cancellable operation used by the remote controls.</summary>
    internal void BeginShortcut(CommandLineOptions commandLine) =>
        BeginAutomationStart(ChildSessionStartupOperation.FromAction(commandLine.Action), null, commandLine);

    /// <summary>Reserve this startup before connecting so another request cannot start a second worker.</summary>
    private void BeginAutomationStart(string? startupMode, string? accountId, CommandLineOptions? commandLine)
    {
        ThrowIfDisposed();
        if (!CommandLineOptions.Instance.AutomationMode || !_bootstrap.Context.IsRoot)
            throw new InvalidOperationException("RDP automation requires an explicitly automated primary instance.");
        var mode = startupMode ?? ChildSessionStartupOperation.GameRuntime;
        if (CommandLineOptions.Instance.UpgradeSession is { IsReleased: false } && mode != ChildSessionStartupOperation.ControlEndpoint)
            throw new InvalidOperationException("An upgrade root may start only the existing session's control endpoint.");
        if (!ChildSessionStartupOperation.IsSupported(mode)) throw new ArgumentException("Unsupported child startup mode.");
        if (_automationStartTask is { IsCompleted: false })
        {
            // A Game caller may join an endpoint bootstrap and then explicitly start
            // the child game. Endpoint-only callers must never join a game launch.
            if (_automationStartup?.Matches(mode, accountId, commandLine) != true)
                throw new InvalidOperationException("An incompatible child startup operation is already active.");
            return;
        }
        _automationStartCancellation?.Dispose();
        _automationStartCancellation = new CancellationTokenSource(TimeSpan.FromSeconds(75));
        var startup = new ChildSessionStartupOperation(++_automationStartGeneration, mode, _automationStartCancellation.Token, accountId, commandLine);
        AutomationAccountId = null;
        _automationStartup = startup;
        _automationStartTask = StartAutomationCoreAsync(startup);
    }

    /// <summary>Cancel a pending connection; preserve the Windows session, its game, and logged-in applications.</summary>
    public void CancelAutomationStart()
    {
        _automationStartCancellation?.Cancel();
    }

    /// <summary>Minimize without disconnecting RDP or stealing main-desktop focus.</summary>
    public void MinimizeWindow()
    {
        ThrowIfDisposed();
        _automationKeepMinimized = true;
        ShowDesktopWindow(EnsureDesktopWindow());
        RefreshState("RDP host minimized; connection remains active.");
    }

    /// <summary>Run standard-token work only in the currently connected child session.</summary>
    public Task LaunchStandardCommandAsync(uint expectedSessionId, string executablePath,
        IReadOnlyList<string> arguments, string workingDirectory)
    {
        ThrowIfDisposed();
        RefreshState();
        var actualSessionId = GetRequiredChildSessionId();
        if (!_bootstrap.Context.IsRoot || ConnectedState != 1
            || actualSessionId != expectedSessionId || actualSessionId == _bootstrap.Context.WindowsSessionId)
            throw new InvalidOperationException("The requested connected child session is no longer available.");
        return ChildSessionProcessLauncher.LaunchStandardAsync(actualSessionId, executablePath, arguments, workingDirectory);
    }

    /// <summary>Keep the existing credential UI/authentication flow while reporting failures to automation callers.</summary>
    private async Task StartAutomationCoreAsync(ChildSessionStartupOperation startup)
    {
        var cancellationToken = startup.CancellationToken;
        AutomationState = "connecting";
        AutomationError = null;
        try
        {
            // This per-user RDP client setting retains display updates while minimized.
            // It does not unlock Windows, authenticate, or bypass the server's RDP guard.
            using (var key = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Terminal Server Client"))
                key.SetValue("RemoteDesktop_SuppressWhenMinimized", 2, RegistryValueKind.DWord);
            MinimizeWindow();

            // AccountGameService reserves the account before connecting RDP. A worker started
            // just to serve control commands will never receive a game-open request.
            if (startup.CommandLine is { } cli)
            {
                var runner = _serviceProvider.GetRequiredService<CommandLineRunner>();
                // 调度器接受计划后，它的执行与停止都由调度器管理。不要用启动超时覆盖已接受的状态。
                AutomationAccountId = await runner.RunDesktopShortcutAsync(cli, cancellationToken);
                AutomationState = cli.Action == CommandLineAction.PuloniaRun ? "plan_queued" : "child_launch_dispatched";
                return;
            }

            var games = _serviceProvider.GetRequiredService<Lazy<AccountGameService>>().Value;
            var accountId = await games.OpenAutomatedDesktopAsync(startup.AccountId,
                startup.Mode == ChildSessionStartupOperation.GameRuntime, cancellationToken);
            cancellationToken.ThrowIfCancellationRequested();
            AutomationAccountId = accountId;
            AutomationState = "child_launch_dispatched";
        }
        catch (OperationCanceledException)
        {
            _initialConnectionRetriesRemaining = 0;
            AutomationState = "cancelled";
            AutomationError = "RDP startup was cancelled or exceeded its 75-second deadline.";
        }
        catch (Exception exception)
        {
            AutomationState = "failed";
            AutomationError = exception.GetBaseException().Message;
            _logger.LogWarning(exception, "Automated RDP startup failed");
        }
        finally
        {
            if (!_disposed) RefreshState();
        }
    }

    /// <summary>Reconnections must not restore a host explicitly kept minimized.</summary>
    private void OnAutomationWindowStateChanged(object? sender, EventArgs e)
    {
        if (_automationKeepMinimized && _desktopWindow is { WindowState: not WindowState.Minimized })
            _desktopWindow.WindowState = WindowState.Minimized;
    }
}
