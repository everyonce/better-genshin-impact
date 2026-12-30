using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Threading;
using BetterGenshinImpact.Core.Config;
using BetterGenshinImpact.Helpers;
using BetterGenshinImpact.View.Windows;
using BetterGenshinImpact.Service.Instance;
using BetterGenshinImpact.Service.Interface;
using BetterGenshinImpact.Service.I18n;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using DrawingRectangle = System.Drawing.Rectangle;
using DrawingSize = System.Drawing.Size;

namespace BetterGenshinImpact.Service.ChildSession;

public sealed partial class ChildSessionService : IDisposable
{
    private static readonly TimeSpan ConnectionTimeout = TimeSpan.FromSeconds(60);
    private const int InitialConnectionRetryCount = 3;
    private const int RdpSettingsReconnectRetryCount = 2;
    private const int ErrorTimeout = 1460;

    private readonly IServiceProvider _serviceProvider;
    private readonly InstanceService _instanceService;
    private readonly ChildSessionConfig _config;
    private readonly ILogger<ChildSessionService> _logger;
    private readonly DispatcherTimer _statusTimer;
    private readonly SemaphoreSlim _launchSemaphore = new(1, 1);
    private readonly CancellationTokenSource _disposeCancellationTokenSource = new();

    private ChildSessionWindow? _desktopWindow;
    private bool _autoLaunchBetterGiPending;
    private bool _autoLaunchBetterGiStarted;
    private TaskCompletionSource<bool>? _connectionAttemptCompletionSource;
    private ChildSessionConnectionFailedEventArgs? _lastConnectionFailure;
    private int _initialConnectionRetriesRemaining;
    private bool _connectionRetryInProgress;
    private RdpSettingChange _pendingRdpSettingChanges;
    private int _rdpSettingsReconnectRetriesRemaining;
    private bool _rdpSettingsReconnectRetryInProgress;
    private bool _statusTickInProgress;
    /// <summary>Measure desktop setup separately from the time spent inside Connect().</summary>
    private readonly Stopwatch _signInTime = new();
    private bool _disposed;
    private string? _lastOperationMessage;
    private IReadOnlyList<ChildSessionEnvironmentCheck.Issue> _environmentIssues = [];

    public event EventHandler? StateChanged;

    public event EventHandler<ChildSessionConnectionFailedEventArgs>? ConnectionFailed;

    public event EventHandler? SystemShortcutsReconnectCompleted;

    public event EventHandler? AudioReconnectCompleted;

    public string StatusText { get; private set; } = T("桌面分身尚未启动");

    public bool IsDesktopVisible => _desktopWindow?.IsVisible == true;

    public int ConnectedState { get; private set; }

    public uint? ChildSessionId { get; private set; }

    public bool SendSystemShortcutsToRemote { get; private set; } = true;

    public bool IsGameMouseModeEnabled => _instanceService.IsGameMouseModeEnabled;

    public bool TopmostEnabled => _config.TopmostEnabled;

    public bool SmartSizingEnabled => _config.SmartSizingEnabled;

    public bool KeepAspectRatio => _config.KeepAspectRatio;

    public bool AudioMuted => _config.AudioMuted;

    public ChildSessionResolution DesktopResolution => NormalizeDesktopResolution(_config.DesktopResolution);

    public bool WatchModeEnabled => _config.WatchModeEnabled;

    /// <summary>Saving a fresh sign-in opts this installation back in for subsequent connections.</summary>
    public void EnableSavedWindowsSignIn()
    {
        _config.UseSavedWindowsSignIn = true;
        if (_desktopWindow is not null) _desktopWindow.RdpHost.UseSavedWindowsSignIn = true;
    }

    public WindowPositionConfig? NormalWindowPosition
    {
        get => _config.NormalWindowPosition;
        set => _config.NormalWindowPosition = value;
    }

    public WindowPositionConfig? SmallWindowPosition
    {
        get => _config.SmallWindowPosition;
        set => _config.SmallWindowPosition = value;
    }

    /// <summary>
    /// 系统是否已安装并启用 RDP Wrapper。它与桌面分身功能不兼容，界面会在启动前据此提示用户。
    /// </summary>
    public bool IsRdpWrapperEnabled()
    {
        return ChildSessionNativeMethods.IsRdpWrapperEnabled();
    }

    /// <summary>
    /// 最近一次启动前环境预检是否发现了可能影响桌面分身的环境设置。
    /// </summary>
    public bool HasEnvironmentIssue => _environmentIssues.Count > 0;

    /// <summary>
    /// 最近一次启动前环境预检的结论文本，供界面提示与问题排查使用。
    /// </summary>
    public string EnvironmentIssueSummary =>
        ChildSessionEnvironmentCheck.BuildSummary(_environmentIssues);

    public bool HasActiveChildSession()
    {
        if (!_instanceService.Context.IsRoot)
        {
            return false;
        }

        RefreshState();
        // A desktop still being created is also busy.
        return ConnectedState == 2 || ChildSessionId is not null;
    }

    public ChildSessionService(
        IServiceProvider serviceProvider,
        InstanceService instanceService,
        IConfigService configService,
        ILogger<ChildSessionService> logger)
    {
        _serviceProvider = serviceProvider;
        _instanceService = instanceService;
        _config = configService.Get().ChildSessionConfig;
        _config.DesktopResolution = NormalizeDesktopResolution(_config.DesktopResolution);
        SendSystemShortcutsToRemote = _config.SendSystemShortcutsToRemote;
        _logger = logger;
        _statusTimer = new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromMilliseconds(500)
        };
        _statusTimer.Tick += OnStatusTimerTick;
        _statusTimer.Start();
        RefreshState();
    }

    /// <summary>
    /// 启动桌面分身：先做一次环境预检，确保 Child Sessions 已启用，然后建立 RDP 连接并等待登录完成。
    /// 已经处于已连接状态时直接返回。
    /// </summary>
    public Task StartAsync() => StartAsync(CancellationToken.None);

    /// <summary>Connect with caller cancellation while retaining the existing no-argument UI command contract.</summary>
    public Task StartAsync(CancellationToken cancellationToken) => StartAsync(cancellationToken, null);

    /// <summary>Capture explicit automation intent only for the connection owned by that operation.</summary>
    private async Task StartAsync(CancellationToken cancellationToken, ChildSessionStartupOperation? startup)
    {
        ThrowIfDisposed();
        RefreshEnvironmentCheck();
        EnsureChildSessionsEnabled();
        RefreshState();

        if (ConnectedState == 1)
        {
            return;
        }

        var completionSource = _connectionAttemptCompletionSource;
        if (completionSource is null || completionSource.Task.IsCompleted)
        {
            completionSource = new TaskCompletionSource<bool>(
                TaskCreationOptions.RunContinuationsAsynchronously);
            _connectionAttemptCompletionSource = completionSource;
            _lastConnectionFailure = null;

            try
            {
                ConnectCore(T("正在启动 BetterGI 桌面分身"), startup);
            }
            catch
            {
                _autoLaunchBetterGiPending = false;
                _initialConnectionRetriesRemaining = 0;
                completionSource.TrySetResult(false);
                _connectionAttemptCompletionSource = null;
                throw;
            }
        }

        using var linkedCancellation = CancellationTokenSource.CreateLinkedTokenSource(
            cancellationToken, _disposeCancellationTokenSource.Token);
        try
        {
            await completionSource.Task.WaitAsync(
                ConnectionTimeout,
                linkedCancellation.Token);
        }
        catch (TimeoutException)
        {
            if (!completionSource.Task.IsCompleted)
            {
                _autoLaunchBetterGiPending = false;
                _initialConnectionRetriesRemaining = 0;
                CompleteConnectionFailure(CreateConnectionTimeoutFailure());
                TryDisconnectRdpHost();
            }
        }
        finally
        {
            if (ReferenceEquals(_connectionAttemptCompletionSource, completionSource))
            {
                _connectionAttemptCompletionSource = null;
            }
        }
    }

    public void ShowWindow()
    {
        ThrowIfDisposed();
        _automationKeepMinimized = false;
        ShowDesktopWindow(EnsureDesktopWindow());
        RefreshState();
    }

    public void HideWindow()
    {
        ThrowIfDisposed();
        _desktopWindow?.Hide();
        RefreshState(T("已隐藏 BetterGI 桌面分身，RDP 连接保持不变"));
    }

    public void ShowChildSessionDesktop()
    {
        ThrowIfDisposed();
        _automationKeepMinimized = false;
        var window = EnsureDesktopWindow();
        ShowDesktopWindow(window);
        window.RdpHost.SendShowDesktopShortcut();
        RefreshState(T("已向 BetterGI 桌面分身发送 Win+D"));
    }

    public void ShowChildSessionTaskView()
    {
        ThrowIfDisposed();
        _automationKeepMinimized = false;
        var window = EnsureDesktopWindow();
        ShowDesktopWindow(window);
        window.RdpHost.SendTaskViewShortcut();
        RefreshState(T("已向 BetterGI 桌面分身发送 Win+Tab"));
    }

    public void SetSmartSizing(bool enabled)
    {
        ThrowIfDisposed();
        EnsureDesktopWindow().RdpHost.SetSmartSizing(enabled);
        _config.SmartSizingEnabled = enabled;
        RefreshState(T(enabled ? "窗口显示模式已切换为自适应" : "窗口显示模式已切换为 1:1"));
    }

    public void SetKeepAspectRatio(bool enabled)
    {
        ThrowIfDisposed();
        _config.KeepAspectRatio = enabled;
        RefreshState(T(enabled ? "桌面分身窗口将保持宽高比" : "桌面分身窗口不再保持宽高比"));
    }

    public bool SetDesktopResolution(ChildSessionResolution resolution)
    {
        ThrowIfDisposed();
        var normalizedResolution = NormalizeDesktopResolution(resolution);
        if (_config.DesktopResolution == normalizedResolution)
        {
            return false;
        }

        _config.DesktopResolution = normalizedResolution;
        var window = EnsureDesktopWindow();
        return ReconnectForRdpSettingChange(
            window,
            RdpSettingChange.DesktopResolution,
            T("桌面分辨率已更改"));
    }

    public static DrawingSize GetDesktopSize(ChildSessionResolution resolution)
    {
        return NormalizeDesktopResolution(resolution) switch
        {
            ChildSessionResolution.Resolution1920x1080 => new DrawingSize(1920, 1080),
            _ => new DrawingSize(2560, 1440)
        };
    }

    public static ChildSessionResolution NormalizeDesktopResolution(ChildSessionResolution resolution)
    {
        return resolution == ChildSessionResolution.Resolution1920x1080
            ? ChildSessionResolution.Resolution1920x1080
            : ChildSessionResolution.Resolution2560x1440;
    }

    public void SetTopmost(bool enabled)
    {
        ThrowIfDisposed();
        _config.TopmostEnabled = enabled;
        RefreshState(T(enabled ? "桌面分身窗口已置顶" : "桌面分身窗口已取消置顶"));
    }

    public bool SetSendSystemShortcutsToRemote(bool enabled)
    {
        ThrowIfDisposed();
        if (SendSystemShortcutsToRemote == enabled)
        {
            return false;
        }

        SendSystemShortcutsToRemote = enabled;
        _config.SendSystemShortcutsToRemote = enabled;
        var window = EnsureDesktopWindow();
        window.RdpHost.SetSendSystemShortcutsToRemote(enabled);
        var target = T(enabled ? "桌面分身" : "本机");
        return ReconnectForRdpSettingChange(
            window,
            RdpSettingChange.SystemShortcuts,
            string.Format(T("系统组合键已改为在{0}生效"), target));
    }

    public bool SetAudioMuted(bool muted)
    {
        ThrowIfDisposed();
        if (AudioMuted == muted)
        {
            return false;
        }

        _config.AudioMuted = muted;
        var window = EnsureDesktopWindow();
        window.RdpHost.SetAudioMuted(muted);
        return ReconnectForRdpSettingChange(
            window,
            RdpSettingChange.Audio,
            T(muted ? "桌面分身声音已关闭" : "桌面分身声音已开启"));
    }

    public void SetGameMouseModeEnabled(bool enabled)
    {
        ThrowIfDisposed();
        _instanceService.SetGameMouseModeEnabled(enabled);
        _config.GameMouseModeEnabled = enabled;
        RefreshState(enabled
            ? T("已切换为游戏鼠标模式")
            : T("已切换为普通鼠标模式"));
    }

    public void SetWatchModeEnabled(bool enabled)
    {
        ThrowIfDisposed();
        _config.WatchModeEnabled = enabled;
        _desktopWindow?.RdpHost.SetInputBlocked(enabled);
        RefreshState(enabled
            ? T("已进入观看模式，本机鼠标和键盘不会进入桌面分身")
            : T("已退出观看模式，可以操作桌面分身"));
    }

    public Task LaunchBetterGiAsync()
    {
        ThrowIfDisposed();
        return LaunchBetterGiCoreAsync(isAutomatic: false);
    }

    public bool IsRelativeMouseForwardingAvailable()
    {
        var window = _desktopWindow;
        return window is not null
               && IsHostWindowEligibleForRelativeMouseCapture(
                   window.IsVisible,
                   window.IsActive,
                   window.WindowState == WindowState.Minimized)
               && window.RdpHost.IsInputWindowFocused();
    }

    internal static bool IsHostWindowEligibleForRelativeMouseCapture(
        bool isVisible,
        bool isActive,
        bool isMinimized)
    {
        return isVisible && isActive && !isMinimized;
    }

    public bool TryGetRelativeMouseCaptureBounds(out DrawingRectangle bounds)
    {
        bounds = DrawingRectangle.Empty;
        if (!IsRelativeMouseForwardingAvailable() || _desktopWindow is null)
        {
            return false;
        }

        var rdpHost = _desktopWindow.RdpHost;
        bounds = rdpHost.RectangleToScreen(rdpHost.ClientRectangle);
        return bounds.Width > 0 && bounds.Height > 0;
    }

    public async Task LaunchExecutableAsync(string executablePath)
    {
        ThrowIfDisposed();
        var childSessionId = GetRequiredChildSessionId();

        await _launchSemaphore.WaitAsync();
        try
        {
            RefreshState(string.Format(T("正在以管理员权限启动 {0}"), System.IO.Path.GetFileName(executablePath)));
            await ChildSessionProcessLauncher.LaunchElevatedAsync(childSessionId, executablePath);
            RefreshState(
                string.Format(T("已在桌面分身（会话 {0}）中以管理员权限启动 {1}"), childSessionId, System.IO.Path.GetFileName(executablePath)));
        }
        finally
        {
            _launchSemaphore.Release();
        }
    }

    /// <summary>
    /// 断开 RDP、注销桌面分身会话并隐藏桌面分身窗口。
    /// </summary>
    /// <param name="expectedSessionId">需要注销的预期会话标识；为空时注销当前桌面分身会话。</param>
    public async Task LogoffAndHideAsync(uint? expectedSessionId = null)
    {
        ThrowIfDisposed();

        await _launchSemaphore.WaitAsync();
        try
        {
            var activeSessionId = ChildSessionNativeMethods.TryGetChildSessionId();
            if (expectedSessionId is { } expected
                && activeSessionId is { } active
                && active != expected)
            {
                throw new InvalidOperationException(
                    $"桌面分身会话已从 {expected} 变更为 {active}，已取消注销操作。");
            }

            // 完成目标会话校验后再取消连接和重试状态，避免旧菜单项影响刚创建的新会话。
            _autoLaunchBetterGiPending = false;
            _initialConnectionRetriesRemaining = 0;
            _pendingRdpSettingChanges = RdpSettingChange.None;
            _rdpSettingsReconnectRetriesRemaining = 0;
            _connectionAttemptCompletionSource?.TrySetResult(false);

            TryDisconnectRdpHost();
            RefreshState(T("正在断开 RDP 并注销 BetterGI 桌面分身"));

            var terminatedSessionId = await Task.Run(() =>
                expectedSessionId is { } targetSessionId
                    ? ChildSessionNativeMethods.TerminateChildSession(targetSessionId)
                    : ChildSessionNativeMethods.TerminateChildSession());
            _desktopWindow?.Hide();
            RefreshState(terminatedSessionId is null
                ? T("当前没有桌面分身会话，桌面分身窗口已隐藏")
                : string.Format(T("桌面分身会话 {0} 已注销，桌面分身窗口已隐藏"), terminatedSessionId.Value));
        }
        finally
        {
            _launchSemaphore.Release();
        }
    }

    public void RefreshState(string? operationMessage = null)
    {
        if (_disposed)
        {
            return;
        }

        if (!string.IsNullOrWhiteSpace(operationMessage))
        {
            _lastOperationMessage = operationMessage;
        }

        try
        {
            var host = _desktopWindow?.RdpHost;
            if (host?.SigningIn == true)
            {
                // Windows may be waiting for this dispatcher while initializing
                // the desktop. Publish "connecting" without another round trip.
                ConnectedState = 2;
                ChildSessionId = null;
                StatusText = T("Waiting for Windows to finish signing in.");
                StateChanged?.Invoke(this, EventArgs.Empty);
                return;
            }

            var enabled = ChildSessionNativeMethods.IsChildSessionsEnabled();
            ChildSessionId = ChildSessionNativeMethods.TryGetChildSessionId();
            ConnectedState = host?.ConnectedState ?? 0;

            var connectionText = ConnectedState switch
            {
                0 => T("未连接"),
                1 => T("已连接"),
                2 => T("正在连接"),
                _ => string.Format(T("未知连接状态 {0}"), ConnectedState)
            };
            var sessionText = ChildSessionId?.ToString() ?? T("None");
            var mainText = _lastOperationMessage ?? connectionText;

            StatusText =
                string.Format(T("{0} | RDP：{1} | 桌面分身会话：{2} | 功能已启用：{3}"), mainText, connectionText, sessionText, enabled);
        }
        catch (Exception exception) when (IsExpectedChildSessionException(exception))
        {
            StatusText = exception.GetBaseException().Message;
        }

        StateChanged?.Invoke(this, EventArgs.Empty);
    }

    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        _automationStartCancellation?.Cancel();
        _statusTimer.Stop();
        _statusTimer.Tick -= OnStatusTimerTick;
        _disposeCancellationTokenSource.Cancel();
        _autoLaunchBetterGiPending = false;
        _connectionAttemptCompletionSource?.TrySetCanceled();
        _connectionAttemptCompletionSource = null;
        _initialConnectionRetriesRemaining = 0;
        _pendingRdpSettingChanges = RdpSettingChange.None;
        _rdpSettingsReconnectRetriesRemaining = 0;

        if (_desktopWindow is not null)
        {
            _desktopWindow.IsVisibleChanged -= OnDesktopWindowVisibilityChanged;
            _desktopWindow.StateChanged -= OnAutomationWindowStateChanged;
            _desktopWindow.RdpHost.ConnectionFailed -= OnRdpConnectionFailed;
            _desktopWindow.RdpHost.LoginCompleted -= OnRdpLoginCompleted;
            TryDisconnectRdpHost();
        }

        if (_instanceService.Context.IsRoot)
        {
            try
            {
                _ = ChildSessionNativeMethods.TerminateChildSession(wait: false);
            }
            catch (Exception exception) when (IsExpectedChildSessionException(exception))
            {
                // 应用正在退出，Child Session 清理失败不应阻止主程序关闭。
            }
        }

        if (_desktopWindow is not null)
        {
            _desktopWindow.AllowClose = true;
            _desktopWindow.Close();
            _desktopWindow = null;
        }

        _launchSemaphore.Dispose();
        _disposeCancellationTokenSource.Dispose();
    }

    private void ConnectCore(string operationMessage, ChildSessionStartupOperation? startup = null)
    {
        var existingSessionId = ChildSessionNativeMethods.TryGetChildSessionId();
        if (CommandLineOptions.Instance.UpgradeSession is { IsReleased: false } binding) binding.VerifyExisting(existingSessionId);
        var window = EnsureDesktopWindow();
        ShowDesktopWindow(window);

        if (window.RdpHost.ConnectedState == 0)
        {
            _autoLaunchBetterGiPending = existingSessionId is null;
            _childConnectionGeneration++;
            _autoLaunchStartup = startup;
            _autoLaunchBetterGiStarted = false;
            _initialConnectionRetriesRemaining = _autoLaunchBetterGiPending
                ? InitialConnectionRetryCount
                : 0;
            _signInTime.Restart();
            _logger.LogInformation("Requesting the Windows child desktop.");
            window.RdpHost.ConnectToChildSession(GetDesktopSize(DesktopResolution));
            _logger.LogInformation("RDP Connect returned after {ElapsedMs} ms.", _signInTime.ElapsedMilliseconds);
        }

        RefreshState(operationMessage);
    }

    /// <summary>Retain the game/session boundary through delayed and manual connection paths until explicit resume.</summary>
    private void VerifyUpgradeSession()
    {
        if (CommandLineOptions.Instance.UpgradeSession is { IsReleased: false } binding)
            binding.VerifyExisting(ChildSessionNativeMethods.TryGetChildSessionId());
    }

    private ChildSessionWindow EnsureDesktopWindow()
    {
        if (_desktopWindow is not null)
        {
            return _desktopWindow;
        }

        _desktopWindow = _serviceProvider.GetRequiredService<ChildSessionWindow>();
        _desktopWindow.RdpHost.BeforeConnect = VerifyUpgradeSession;
        _desktopWindow.RdpHost.UseSavedWindowsSignIn = _config.UseSavedWindowsSignIn;
        _desktopWindow.RdpHost.UnattendedWindowsSignIn = _config.UnattendedWindowsSignIn;
        _desktopWindow.RdpHost.UseVerifiedWindowsSignIn = _config.UseVerifiedWindowsSignIn;
        _desktopWindow.StateChanged += OnAutomationWindowStateChanged;
        _desktopWindow.IsVisibleChanged += OnDesktopWindowVisibilityChanged;
        _desktopWindow.RdpHost.ConnectionFailed += OnRdpConnectionFailed;
        _desktopWindow.RdpHost.LoginCompleted += OnRdpLoginCompleted;
        _desktopWindow.RdpHost.SetSmartSizing(_config.SmartSizingEnabled);
        _desktopWindow.RdpHost.SetSendSystemShortcutsToRemote(SendSystemShortcutsToRemote);
        _desktopWindow.RdpHost.SetAudioMuted(AudioMuted);
        return _desktopWindow;
    }

    private void ShowDesktopWindow(Window window)
    {
        if (_automationKeepMinimized)
        {
            window.ShowActivated = false;
            window.WindowState = WindowState.Minimized;
            if (!window.IsVisible) window.Show();
            return;
        }

        window.ShowActivated = true;
        if (!window.IsVisible)
        {
            window.Show();
        }

        if (window.WindowState == WindowState.Minimized)
        {
            window.WindowState = WindowState.Normal;
        }

        window.Activate();
    }

    private void OnStatusTimerTick(object? sender, EventArgs e)
    {
        if (_statusTickInProgress || _disposed)
        {
            return;
        }

        _statusTickInProgress = true;
        try
        {
            RefreshState();
        }
        catch (Exception exception) when (IsExpectedChildSessionException(exception))
        {
            RefreshState(exception.GetBaseException().Message);
        }
        finally
        {
            _statusTickInProgress = false;
        }
    }

    private async Task LaunchBetterGiCoreAsync(bool isAutomatic, ChildSessionStartupOperation? startup = null,
        long? connectionGeneration = null)
    {
        if (startup is not null)
        {
            await startup.DispatchAsync(_launchSemaphore,
                () => !_disposed && ReferenceEquals(startup, _automationStartup)
                    && startup.Generation == _automationStartGeneration
                    && (connectionGeneration is null || connectionGeneration == _childConnectionGeneration && _autoLaunchBetterGiPending),
                () => LaunchBetterGiUnderGateAsync(isAutomatic, startup));
            return;
        }
        await _launchSemaphore.WaitAsync();
        try
        {
            if (connectionGeneration is not null
                && (connectionGeneration != _childConnectionGeneration || !_autoLaunchBetterGiPending)) return;
            await LaunchBetterGiUnderGateAsync(isAutomatic, null);
        }
        finally { _launchSemaphore.Release(); }
    }

    /// <summary>Both paths hold the launch semaphore; an automated operation has already revalidated its captured generation.</summary>
    private async Task LaunchBetterGiUnderGateAsync(bool isAutomatic, ChildSessionStartupOperation? startup)
    {
            ThrowIfDisposed();
            if (startup is not null && ConnectedState != 1)
                throw new InvalidOperationException("The RDP connection is no longer active.");
            var childSessionId = GetRequiredChildSessionId();
            if (CommandLineOptions.Instance.UpgradeSession is { IsReleased: false } upgrade) upgrade.VerifyExisting(childSessionId);

            // A manual/startup recovery request can race the login callback's automatic launch.
            // Let the pending automatic launch own that session instead of scheduling another copy.
            if (!isAutomatic && _autoLaunchBetterGiPending)
            {
                RefreshState(T("桌面分身登录后将自动启动 BetterGI"));
                return;
            }

            if (startup is null && isAutomatic && _autoLaunchBetterGiPending && _autoLaunchBetterGiStarted)
            {
                return;
            }

            if (IsBetterGiRunningInSession(childSessionId))
            {
                RefreshState(string.Format(T("BetterGI 已在桌面分身（会话 {0}）中运行"), childSessionId));
                _logger.LogInformation(
                    "Skipped launching BetterGI because a live process already exists in child session {ChildSessionId}.",
                    childSessionId);
                return;
            }

            RefreshState(isAutomatic
                ? T("桌面分身已加载，正在自动以管理员权限启动 BetterGI")
                : T("正在以管理员权限启动 BetterGI"));
            if (isAutomatic && _autoLaunchBetterGiPending)
            {
                _autoLaunchBetterGiStarted = true;
            }

            var launchMode = startup?.Mode;
            if (CommandLineOptions.Instance.UpgradeSession is { IsReleased: false } binding)
            {
                binding.VerifyExisting(childSessionId);
                launchMode = binding.SelectStartupMode(launchMode);
            }
            await ChildSessionProcessLauncher.LaunchBetterGiAsync(childSessionId, launchMode, startup?.CancellationToken ?? CancellationToken.None);
            RefreshState(
                string.Format(T("已在桌面分身（会话 {0}）中以管理员权限启动 BetterGI"), childSessionId));
    }

    private static bool IsBetterGiRunningInSession(uint childSessionId)
    {
        var processes = Process.GetProcessesByName("BetterGI");
        try
        {
            foreach (var process in processes)
            {
                try
                {
                    if (!process.HasExited && process.SessionId == childSessionId)
                    {
                        return true;
                    }
                }
                catch (Exception exception) when (exception is InvalidOperationException or Win32Exception)
                {
                    // The process may exit between enumeration and reading its session metadata.
                }
            }

            return false;
        }
        finally
        {
            foreach (var process in processes)
            {
                process.Dispose();
            }
        }
    }

    /// <summary>
    /// 取当前桌面分身会话 ID；没有可用会话时抛出 <see cref="InvalidOperationException"/>。
    /// </summary>
    private uint GetRequiredChildSessionId()
    {
        var childSessionId = ChildSessionNativeMethods.TryGetChildSessionId();
        if (childSessionId is null)
        {
            throw new InvalidOperationException(T("当前没有可用的桌面分身，请先启动桌面分身。"));
        }

        return childSessionId.Value;
    }

    /// <summary>
    /// 收集 Windows 环境结论，供界面在启动前提示用户，也供失败诊断使用。
    /// 这些检查全部是只读的，不会修改系统设置。
    /// </summary>
    public void RefreshEnvironmentCheck()
    {
        ThrowIfDisposed();
        _environmentIssues = ChildSessionEnvironmentCheck.Collect();

        foreach (var issue in _environmentIssues)
        {
            _logger.LogWarning(
                "桌面分身环境预检：{IssueTitle}。{IssueMessage}",
                issue.Title,
                issue.Message);
        }
    }

    private void EnsureChildSessionsEnabled()
    {
        if (!ChildSessionNativeMethods.IsChildSessionsEnabled())
        {
            ChildSessionNativeMethods.EnableChildSessions();
        }
    }

    private void OnDesktopWindowVisibilityChanged(object sender, DependencyPropertyChangedEventArgs e)
    {
        RefreshState();
    }

    private void OnRdpConnectionFailed(
        object? sender,
        ChildSessionConnectionFailedEventArgs e)
    {
        if (_signInTime.IsRunning)
        {
            _signInTime.Stop();
            _logger.LogWarning("RDP disconnected before sign-in, after {ElapsedMs} ms.", _signInTime.ElapsedMilliseconds);
        }

        _lastConnectionFailure = e;

        // A server disconnect does not tell the client whether Windows rejected a
        // sign-in. Allow the controller to inspect the failure before any retry.
        if (_config.UnattendedWindowsSignIn)
        {
            _pendingRdpSettingChanges = RdpSettingChange.None;
            CompleteConnectionFailure(e);
            return;
        }

        if (_pendingRdpSettingChanges != RdpSettingChange.None)
        {
            if (_rdpSettingsReconnectRetryInProgress)
            {
                return;
            }

            if (_rdpSettingsReconnectRetriesRemaining > 0)
            {
                RetryRdpSettingsReconnectAsync(e);
                return;
            }

            _pendingRdpSettingChanges = RdpSettingChange.None;
        }

        if (_autoLaunchBetterGiPending
            && _initialConnectionRetriesRemaining > 0
            && !_connectionRetryInProgress)
        {
            RetryInitialConnectionAsync(e);
            return;
        }

        CompleteConnectionFailure(e);
    }

    // RDP 报告连接成功后稍作等待，让新 Child Session 的桌面初始化完成。
    // 使用 OnLoginComplete 等待实际登录完成，避免依赖固定时长的延时。
    private async void OnRdpLoginCompleted(object? sender, EventArgs e)
    {
        _signInTime.Stop();
        _logger.LogInformation("Windows signed in after {ElapsedMs} ms.", _signInTime.ElapsedMilliseconds);

        // Capture before any await: a delayed callback must not launch a newer
        // operation or clear the newer connection's pending state in finally.
        var startup = _autoLaunchStartup;
        var connectionGeneration = _childConnectionGeneration;
        _lastConnectionFailure = null;
        _initialConnectionRetriesRemaining = 0;
        _connectionRetryInProgress = false;
        _connectionAttemptCompletionSource?.TrySetResult(true);

        // 输入窗口每次连接都会新建，观看模式需要重新施加到新窗口上。
        _desktopWindow?.RdpHost.SetInputBlocked(WatchModeEnabled);

        var completedSettingChanges = _pendingRdpSettingChanges;
        if (completedSettingChanges != RdpSettingChange.None)
        {
            _pendingRdpSettingChanges = RdpSettingChange.None;
            _rdpSettingsReconnectRetriesRemaining = 0;
            _rdpSettingsReconnectRetryInProgress = false;
            RefreshState(T("自动重新连接完成，RDP 设置已生效"));

            if (completedSettingChanges.HasFlag(RdpSettingChange.SystemShortcuts))
            {
                SystemShortcutsReconnectCompleted?.Invoke(this, EventArgs.Empty);
            }

            if (completedSettingChanges.HasFlag(RdpSettingChange.Audio))
            {
                AudioReconnectCompleted?.Invoke(this, EventArgs.Empty);
            }
        }
        else
        {
            RefreshState(T("桌面分身登录初始化完成"));
        }

        if (!_autoLaunchBetterGiPending)
        {
            return;
        }

        try
        {
            await Task.Yield();
            if (_disposed)
            {
                return;
            }

            RefreshState();
            if (ConnectedState == 1 && ChildSessionId is not null)
            {
                await LaunchBetterGiCoreAsync(isAutomatic: true, startup, connectionGeneration);
            }
        }
        catch (OperationCanceledException) when (startup is not null)
        {
            // The owning workflow reports cancellation; an obsolete callback has no state to publish.
        }
        catch (Exception exception) when (IsExpectedChildSessionException(exception))
        {
            RefreshState(string.Format(T("自动启动 BetterGI 失败：{0}"), exception.GetBaseException().Message));
        }
        finally
        {
            if (connectionGeneration == _childConnectionGeneration && ReferenceEquals(startup, _autoLaunchStartup))
            {
                _autoLaunchBetterGiPending = false;
                _autoLaunchBetterGiStarted = false;
            }
        }
    }

    private async void RetryRdpSettingsReconnectAsync(
        ChildSessionConnectionFailedEventArgs firstFailure)
    {
        _rdpSettingsReconnectRetryInProgress = true;
        ChildSessionConnectionFailedEventArgs? retryFailure = null;
        var retryNumber = RdpSettingsReconnectRetryCount
                          - _rdpSettingsReconnectRetriesRemaining
                          + 1;
        _rdpSettingsReconnectRetriesRemaining--;
        var retryDelay = TimeSpan.FromSeconds(1 << retryNumber);

        _logger.LogWarning(
            "Automatic reconnection after changing RDP settings failed. Retrying in {RetryDelaySeconds} seconds (attempt {RetryNumber}). "
            + "Error: {ErrorMessage}; error code: {ErrorCode}; extended error code: {ExtendedErrorCode}.",
            retryDelay.TotalSeconds,
            retryNumber,
            firstFailure.Message,
            firstFailure.ErrorCode,
            firstFailure.ExtendedErrorCode);
        RefreshState(
            string.Format(T("RDP 自动重连暂未成功，{0} 秒后重试（{1}/{2}）"), retryDelay.TotalSeconds.ToString("0"), retryNumber, RdpSettingsReconnectRetryCount));

        try
        {
            await Task.Delay(retryDelay, _disposeCancellationTokenSource.Token);
            if (_disposed || _pendingRdpSettingChanges == RdpSettingChange.None)
            {
                return;
            }

            RefreshState(
                string.Format(T("正在重试 RDP 自动连接（{0}/{1}）"), retryNumber, RdpSettingsReconnectRetryCount));
            _rdpSettingsReconnectRetryInProgress = false;
            EnsureDesktopWindow().RdpHost.ReconnectToChildSession(GetDesktopSize(DesktopResolution));
        }
        catch (OperationCanceledException) when (_disposed)
        {
        }
        catch (Exception exception) when (IsExpectedChildSessionException(exception))
        {
            var actualException = exception.GetBaseException();
            var errorCode = actualException is COMException comException
                ? comException.ErrorCode
                : 0;
            retryFailure = new ChildSessionConnectionFailedEventArgs(
                $"Automatic RDP reconnection failed: {actualException.Message}",
                errorCode);
        }
        finally
        {
            _rdpSettingsReconnectRetryInProgress = false;
        }

        if (retryFailure is not null)
        {
            OnRdpConnectionFailed(this, retryFailure);
        }
    }

    private async void RetryInitialConnectionAsync(ChildSessionConnectionFailedEventArgs firstFailure)
    {
        _connectionRetryInProgress = true;
        ChildSessionConnectionFailedEventArgs? retryFailure = null;
        var retryNumber = InitialConnectionRetryCount - _initialConnectionRetriesRemaining + 1;
        _initialConnectionRetriesRemaining--;
        var retryDelay = TimeSpan.FromSeconds(1 << (retryNumber - 1));

        _logger.LogWarning(
            "Initial desktop session connection failed. Retrying in {RetryDelaySeconds} seconds (attempt {RetryNumber}). "
            + "Error: {ErrorMessage}; error code: {ErrorCode}; extended error code: {ExtendedErrorCode}.",
            retryDelay.TotalSeconds,
            retryNumber,
            firstFailure.Message,
            firstFailure.ErrorCode,
            firstFailure.ExtendedErrorCode);
        RefreshState(
            string.Format(T("桌面分身首次初始化尚未完成，{0} 秒后自动重试（{1}/{2}）"), retryDelay.TotalSeconds.ToString("0"), retryNumber, InitialConnectionRetryCount));

        try
        {
            await Task.Delay(retryDelay, _disposeCancellationTokenSource.Token);
            if (_disposed || !_autoLaunchBetterGiPending)
            {
                return;
            }

            RefreshState();
            if (_desktopWindow is null)
            {
                return;
            }

            RefreshState(
                string.Format(T("正在重试桌面分身连接（{0}/{1}）"), retryNumber, InitialConnectionRetryCount));
            _connectionRetryInProgress = false;
            // OnLogonError 触发后 ActiveX 可能仍处于连接状态，必须先断开再重连。
            // 否则这里直接退出会丢失已捕获的真实错误，最终只剩外层连接超时。
            _desktopWindow.RdpHost.ReconnectToChildSession(GetDesktopSize(DesktopResolution));
        }
        catch (OperationCanceledException) when (_disposed)
        {
        }
        catch (Exception exception) when (IsExpectedChildSessionException(exception))
        {
            var actualException = exception.GetBaseException();
            var errorCode = actualException is COMException comException
                ? comException.ErrorCode
                : 0;
            retryFailure = new ChildSessionConnectionFailedEventArgs(
                $"Desktop session connection retry failed: {actualException.Message}",
                errorCode);
        }
        finally
        {
            _connectionRetryInProgress = false;
        }

        if (retryFailure is not null)
        {
            OnRdpConnectionFailed(this, retryFailure);
        }
    }

    /// <summary>
    /// 连接失败的统一收尾：「重试耗尽」与「连接超时」两条路径都经由这里附加诊断信息，
    /// 再更新状态并通知订阅者。
    /// </summary>
    private void CompleteConnectionFailure(ChildSessionConnectionFailedEventArgs e)
    {
        // 统一在这里补充诊断，让「重试耗尽」和「连接超时」两条失败路径给出同样的信息。
        var diagnosed = new ChildSessionConnectionFailedEventArgs(
            $"{e.Message}{BuildFailureDiagnosis()}",
            e.ErrorCode,
            e.ExtendedErrorCode);
        _lastConnectionFailure = diagnosed;
        _autoLaunchBetterGiPending = false;
        _initialConnectionRetriesRemaining = 0;
        _connectionAttemptCompletionSource?.TrySetResult(false);
        _logger.LogError(
            "Desktop session RDP connection failed: {ErrorMessage}; error code: {ErrorCode}; extended error code: {ExtendedErrorCode}.",
            diagnosed.Message,
            diagnosed.ErrorCode,
            diagnosed.ExtendedErrorCode);
        RefreshState(diagnosed.Message);
        ConnectionFailed?.Invoke(this, diagnosed);
    }

    /// <summary>
    /// 构造连接超时的失败信息，并附上 RDP ActiveX 最后报告的失败原因（如果有）。
    /// </summary>
    private ChildSessionConnectionFailedEventArgs CreateConnectionTimeoutFailure()
    {
        var timeoutMessage =
            $"Desktop session connection and login setup did not complete within {ConnectionTimeout.TotalSeconds:0} seconds.";
        var lastDiagnostic =
            _desktopWindow?.RdpHost.LastConnectionDiagnostic
            ?? _lastConnectionFailure;
        if (lastDiagnostic is null)
        {
            return new ChildSessionConnectionFailedEventArgs(
                $"{timeoutMessage}\n\nRDP ActiveX did not report a more specific failure reason.",
                ErrorTimeout);
        }

        return new ChildSessionConnectionFailedEventArgs(
            $"{timeoutMessage}\n\nLast message from RDP ActiveX:\n{lastDiagnostic.Message}",
            lastDiagnostic.ErrorCode,
            lastDiagnostic.ExtendedErrorCode);
    }

    /// <summary>
    /// 连接失败后的补充诊断：报告是否存在桌面分身会话，并附上环境预检结论。
    /// RDP ActiveX 自身只回报「发生内部错误」和断开原因，单独看这些信息无法定位问题。
    /// </summary>
    private string BuildFailureDiagnosis()
    {
        var builder = new StringBuilder();

        try
        {
            if (ChildSessionNativeMethods.TryGetChildSessionId() is null)
            {
                builder.AppendLine().AppendLine("Windows did not finish setting up the child desktop.");
                builder.Append(_config.UnattendedWindowsSignIn
                    ? "Sign-in prompts are disabled. Check the Winlogon result in Event Viewer."
                    : "Check the Windows sign-in prompt and the connection details above.");
            }
        }
        catch (Win32Exception error)
        {
            // Preserve the original RDP failure even if Windows cannot inspect the session.
            builder.AppendLine().AppendLine(error.Message);
        }

        if (_environmentIssues.Count > 0)
        {
            builder.AppendLine().AppendLine();
            builder.Append(ChildSessionEnvironmentCheck.BuildSummary(_environmentIssues));
        }

        return builder.ToString();
    }

    /// <summary>
    /// 尝试断开 RDP 主机连接。ActiveX 正在自行断开时可能返回 COM 错误，忽略后仍继续注销 Child Session。
    /// </summary>
    private void TryDisconnectRdpHost()
    {
        try
        {
            _desktopWindow?.RdpHost.DisconnectSession();
        }
        catch (Exception exception) when (exception is COMException or TargetInvocationException)
        {
            // ActiveX 正在自行断开时可能返回 COM 错误，仍可继续注销 Child Session。
        }
    }

    private static string T(string key) => I18nService.Instance.Translate(key);

    private static bool IsExpectedChildSessionException(Exception exception)
    {
        return exception is Win32Exception
            or COMException
            or EntryPointNotFoundException
            or TargetInvocationException
            or InvalidCastException
            or InvalidOperationException
            or FileNotFoundException
            or ArgumentException;
    }

    private void ThrowIfDisposed()
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
    }

    private bool ReconnectForRdpSettingChange(
        ChildSessionWindow window,
        RdpSettingChange settingChange,
        string operationMessage)
    {
        RefreshState();
        if (window.RdpHost.ConnectedState == 0 && ChildSessionId is null)
        {
            RefreshState(string.Format(T("{0}，将在下次 RDP 连接后应用"), operationMessage));
            return false;
        }

        var previousSettingChanges = _pendingRdpSettingChanges;
        _pendingRdpSettingChanges |= settingChange;
        _rdpSettingsReconnectRetriesRemaining = RdpSettingsReconnectRetryCount;
        try
        {
            window.RdpHost.ReconnectToChildSession(GetDesktopSize(DesktopResolution));
        }
        catch
        {
            _pendingRdpSettingChanges = previousSettingChanges;
            if (_pendingRdpSettingChanges == RdpSettingChange.None)
            {
                _rdpSettingsReconnectRetriesRemaining = 0;
            }

            throw;
        }

        RefreshState(string.Format(T("{0}，正在自动重新连接 RDP"), operationMessage));
        return true;
    }

    [Flags]
    private enum RdpSettingChange
    {
        None = 0,
        SystemShortcuts = 1,
        Audio = 2,
        DesktopResolution = 4
    }
}
