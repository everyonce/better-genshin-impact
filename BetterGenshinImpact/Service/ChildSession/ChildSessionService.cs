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
using System.Windows.Interop;
using System.Windows.Threading;
using BetterGenshinImpact.Core.Config;
using BetterGenshinImpact.Helpers;
using BetterGenshinImpact.View.Controls.ChildSession;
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
    private readonly BackgroundProcessHub _processes;
    private readonly ChildSessionConfig _config;
    private readonly ILogger<ChildSessionService> _logger;
    private readonly DispatcherTimer _statusTimer;
    private readonly ChildSessionOwnership _ownership = new();
    private readonly SemaphoreSlim _launchSemaphore = new(1, 1);
    private readonly CancellationTokenSource _disposeCancellationTokenSource = new();

    private ChildSessionWindow? _desktopWindow;

    /// <summary>
    /// 启动页上希望显示分身画面的位置；没有时为 null
    /// </summary>
    private RdpPreview? _preview;

    /// <summary>
    /// RDP 控件现在所在的预览位置；在分身窗口中时为 null
    /// </summary>
    private RdpPreview? _rdpHostPreview;

    /// <summary>
    /// 正在连接新建的会话：首次初始化可能失败，允许自动重试
    /// </summary>
    private bool _isInitialConnection;

    /// <summary>
    /// 登录完成后自动收起窗口；用户点过窗口后不再收起
    /// </summary>
    private bool _hideAfterLogin;

    /// <summary>
    /// 连接成功后，经过这么久还没有登录完成，就认为停在输入 Windows 密码的界面。
    /// 自动登录通常只要一两秒；控件没有提供更直接的信号，这个时间没有在各种电脑上验证过。
    /// </summary>
    private static readonly TimeSpan PasswordPromptDelay = TimeSpan.FromSeconds(6);

    /// <summary>
    /// 已经开始连接，还没有登录完成
    /// </summary>
    private bool _isLoginPending;

    /// <summary>
    /// 本次连接成功的时刻；还没有连接成功时为 null
    /// </summary>
    private DateTime? _connectedAtUtc;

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

    /// <summary>
    /// 即将注销会话，其中的游戏和后台进程会一起结束。在 UI 线程上触发
    /// </summary>
    public event EventHandler? SessionClosing;

    /// <summary>
    /// 最近一次连接失败的原因；没有失败时为 null
    /// </summary>
    public string? LastConnectionError => _lastConnectionFailure?.Message;

    public string StatusText { get; private set; } = "桌面分身尚未启动";

    public bool IsDesktopVisible => _desktopWindow?.IsVisible == true;

    public int ConnectedState { get; private set; }

    /// <summary>
    /// 是否已经连接并登录，可以看到分身的桌面
    /// </summary>
    public bool IsLoggedIn => ConnectedState == 1 && !_isLoginPending;

    public uint? ChildSessionId { get; private set; }

    public bool SendSystemShortcutsToRemote { get; private set; } = true;

    public bool IsGameMouseModeEnabled => _processes.IsGameMouseModeEnabled;

    public bool TopmostEnabled => _config.TopmostEnabled;

    public bool SmartSizingEnabled => _config.SmartSizingEnabled;

    public bool KeepAspectRatio => _config.KeepAspectRatio;

    public bool AudioMuted => _config.AudioMuted;

    public ChildSessionResolution DesktopResolution => NormalizeDesktopResolution(_config.DesktopResolution);

    public bool WatchModeEnabled => _config.WatchModeEnabled;

    /// <summary>
    /// 是否已在 Windows 凭据管理器中保存桌面分身的登录密码。
    /// </summary>
    public bool HasSavedCredential { get; private set; }

    /// <summary>The verified login has its own setup tool and cannot be edited here.</summary>
    public bool CanManageSavedCredential => ChildSessionCredentials.EditableTarget(_config) is not null;

    /// <summary>Name the entry affected when the user saves or forgets a password.</summary>
    public string WindowsSignInTarget =>
        ChildSessionCredentials.EditableTarget(_config) ?? T("Verified Windows sign-in (managed separately)");

    /// <summary>
    /// 桌面分身已经连接，正停在输入 Windows 密码的界面。
    /// </summary>
    public bool IsWaitingForPassword { get; private set; }

    /// <summary>
    /// 打开桌面分身时是否要用户输入 Windows 密码，以上次打开时为准；还没有打开过时为 null。
    /// </summary>
    public bool? RequiresPassword => _config.RequiresPassword;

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
    /// 系统是否已安装并启用 RDP Wrapper，供用户主动诊断时查询，不参与启动流程。
    /// </summary>
    public bool IsRdpWrapperEnabled()
    {
        // 不能只匹配 rdpwrap.dll：SuperRDP 等改版用的是别的 DLL 名。
        // 判定统一为「ServiceDll 不等于原生 termsrv.dll 就算被接管」。
        return ChildSessionEnvironmentCheck.IsServiceDllHijacked(
            ChildSessionEnvironmentCheck.ReadServiceDll());
    }

    /// <summary>
    /// 最近一次主动环境检查是否发现了可能影响桌面分身的环境设置。
    /// </summary>
    public bool HasEnvironmentIssue => _environmentIssues.Count > 0;

    /// <summary>
    /// 最近一次主动环境检查的结论文本，供界面提示与问题排查使用。
    /// </summary>
    public string EnvironmentIssueSummary =>
        ChildSessionEnvironmentCheck.BuildSummary(_environmentIssues);

    public bool HasActiveOwnedChildSession()
    {
        RefreshState();
        return ChildSessionId.HasValue && ChildSessionId == _ownership.OwnedSessionId;
    }

    public ChildSessionService(
        IServiceProvider serviceProvider,
        InstanceBootstrap bootstrap,
        BackgroundProcessHub processes,
        IConfigService configService,
        ILogger<ChildSessionService> logger)
    {
        _serviceProvider = serviceProvider;
        _bootstrap = bootstrap;
        _processes = processes;
        _config = configService.Get().ChildSessionConfig;
        _config.DesktopResolution = NormalizeDesktopResolution(_config.DesktopResolution);
        SendSystemShortcutsToRemote = _config.SendSystemShortcutsToRemote;
        _logger = logger;
        HasSavedCredential = HasWindowsSignIn();
        _statusTimer = new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromMilliseconds(500)
        };
        _statusTimer.Tick += OnStatusTimerTick;
        _statusTimer.Start();
        RefreshState();
    }

    /// <summary>
    /// 启动桌面分身：确保 Child Sessions 已启用，然后建立 RDP 连接并等待登录完成。
    /// 启动过程不做环境检查，由用户主动打开诊断面板后再检查。
    /// 已经处于已连接状态时直接返回。连接失败时不抛出异常，原因见 <see cref="LastConnectionError"/>。
    /// </summary>
    /// <param name="hideAfterLogin">是否不抢焦点，并在登录完成后收起；需要用户输入密码时窗口保持显示</param>
    public async Task StartAsync(bool hideAfterLogin = false)
    {
        ThrowIfDisposed();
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
                ConnectCore("正在启动 BetterGI 桌面分身", hideAfterLogin);
            }
            catch
            {
                _ownership.CancelConnection();
                _isInitialConnection = false;
                _initialConnectionRetriesRemaining = 0;
                completionSource.TrySetResult(false);
                _connectionAttemptCompletionSource = null;
                throw;
            }
        }

        try
        {
            await completionSource.Task.WaitAsync(
                ConnectionTimeout,
                _disposeCancellationTokenSource.Token);
        }
        catch (TimeoutException)
        {
            if (!completionSource.Task.IsCompleted)
            {
                _isInitialConnection = false;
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

    /// <summary>
    /// 在启动页上显示分身的画面。分身窗口显示着时不受影响，收起后才移到启动页。在 UI 线程上调用
    /// </summary>
    /// <param name="preview">显示的位置</param>
    internal void AttachPreview(RdpPreview preview)
    {
        _preview = preview;
        // 调用方可能正在处理布局，稍后再移动控件
        _statusTimer.Dispatcher.BeginInvoke(PlaceRdpHost);
    }

    /// <summary>
    /// 不再在启动页上显示分身的画面，立即移回分身窗口。在 UI 线程上调用
    /// </summary>
    /// <param name="preview">显示的位置</param>
    internal void DetachPreview(RdpPreview preview)
    {
        if (_preview == preview)
        {
            _preview = null;
            PlaceRdpHost();
        }
    }

    /// <summary>
    /// 决定 RDP 控件放在分身窗口还是启动页：同一个控件只能在一处，分身窗口显示着或没有登录时放在分身窗口。
    /// 移动时控件不会重新创建，连接保持不变
    /// </summary>
    private void PlaceRdpHost()
    {
        if (_desktopWindow is not { } window)
        {
            return;
        }

        var preview = window.IsVisible || !IsLoggedIn ? null : _preview;
        if (preview == _rdpHostPreview)
        {
            return;
        }

        _rdpHostPreview?.SetRdpHost(null);
        _rdpHostPreview = preview;
        if (preview is null)
        {
            window.RdpFormsHost.Child = window.RdpHost;
        }
        else
        {
            window.RdpFormsHost.Child = null;
            preview.SetRdpHost(window.RdpHost);
        }

        // 预览比分身的桌面小得多，必须缩放
        window.RdpHost.SetSmartSizing(preview is not null || SmartSizingEnabled);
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
        _processes.SetGameMouseModeEnabled(enabled);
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

    /// <summary>
    /// 在桌面分身中启动账号的后台进程；已经启动时，后启动的会自己退出。
    /// </summary>
    /// <param name="accountId">账号 ID</param>
    public async Task LaunchBackgroundProcessAsync(
        string accountId, uint session, CancellationToken cancellationToken = default)
    {
        ThrowIfDisposed();
        await _launchSemaphore.WaitAsync(cancellationToken);
        try
        {
            if (!IsLoggedIn || GetRequiredChildSessionId() != session)
            {
                throw new InvalidOperationException(T("Sign in to the BetterGI desktop before starting a worker."));
            }
            VerifyUpgradeSession();
            _serviceProvider.GetRequiredService<IConfigService>().Flush();
            await ChildSessionProcessLauncher.LaunchBetterGiAsync(
                session, accountId, CommandLineOptions.Instance.AutomationMode, cancellationToken);
        }
        finally
        {
            _launchSemaphore.Release();
        }
    }

    /// <summary>
    /// 接回主程序重新启动前创建的会话：此后视为由本程序管理，关闭时一并注销。
    /// </summary>
    /// <param name="sessionId">后台进程所在的会话</param>
    public void AdoptSession(uint sessionId)
    {
        ThrowIfDisposed();
        _ownership.Adopt(sessionId);
        RefreshState();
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
    /// <param name="expectedSessionId">需要注销的预期会话标识；为空时注销本实例创建的桌面分身会话。</param>
    public async Task LogoffAndHideAsync(uint? expectedSessionId = null)
    {
        ThrowIfDisposed();
        SessionClosing?.Invoke(this, EventArgs.Empty);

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
            var ownedSessionId = _ownership.OwnedSessionId;
            _ownership.CancelConnection();
            _isInitialConnection = false;
            _initialConnectionRetriesRemaining = 0;
            _pendingRdpSettingChanges = RdpSettingChange.None;
            _rdpSettingsReconnectRetriesRemaining = 0;
            _connectionAttemptCompletionSource?.TrySetResult(false);

            TryDisconnectRdpHost();
            RefreshState(T("正在断开 RDP 并注销 BetterGI 桌面分身"));

            var terminatedSessionId = ownedSessionId is uint sessionId
                ? await Task.Run(() => ChildSessionNativeMethods.TerminateChildSession(sessionId, wait: true))
                : null;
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
                UpdatePasswordPrompt();
                StatusText = T("Waiting for Windows to finish signing in.");
                StateChanged?.Invoke(this, EventArgs.Empty);
                return;
            }

            var sessionKnown = ChildSessionNativeMethods.TryGetChildSessionId(out var sessionId);
            ChildSessionId = sessionId;
            ConnectedState = host?.ConnectedState ?? 0;
            UpdatePasswordPrompt();
            if (sessionKnown)
            {
                _ownership.Update(sessionId, connected: ConnectedState == 1);
            }

            var enabled = ChildSessionNativeMethods.IsChildSessionsEnabled();
            var connectionText = ConnectedState switch
            {
                0 => T("未连接"),
                1 => T("已连接"),
                2 => T("正在连接"),
                _ => string.Format(T("未知连接状态 {0}"), ConnectedState)
            };
            var sessionText = sessionKnown
                ? ChildSessionId?.ToString() ?? T("None")
                : T("Windows could not verify the session.");
            var mainText = _lastOperationMessage ?? connectionText;

            StatusText =
                string.Format(T("{0} | RDP：{1} | 桌面分身会话：{2} | 功能已启用：{3}"), mainText, connectionText, sessionText, enabled);
        }
        catch (Exception exception) when (IsExpectedChildSessionException(exception))
        {
            StatusText = exception.GetBaseException().Message;
        }

        PlaceRdpHost();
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
        _isInitialConnection = false;
        _connectionAttemptCompletionSource?.TrySetCanceled();
        _connectionAttemptCompletionSource = null;
        _initialConnectionRetriesRemaining = 0;
        _pendingRdpSettingChanges = RdpSettingChange.None;
        _rdpSettingsReconnectRetriesRemaining = 0;

        // 收回 RDP 控件，随分身窗口一起释放
        _preview = null;
        PlaceRdpHost();
        if (_desktopWindow is not null)
        {
            _desktopWindow.IsVisibleChanged -= OnDesktopWindowVisibilityChanged;
            _desktopWindow.StateChanged -= OnAutomationWindowStateChanged;
            _desktopWindow.Activated -= OnDesktopWindowActivated;
            _desktopWindow.RdpHost.ConnectionStarting -= OnRdpConnectionStarting;
            _desktopWindow.RdpHost.ConnectionFailed -= OnRdpConnectionFailed;
            _desktopWindow.RdpHost.LoginCompleted -= OnRdpLoginCompleted;
            TryDisconnectRdpHost();
        }

        if (_ownership.OwnedSessionId is uint sessionId)
        {
            try
            {
                _ = ChildSessionNativeMethods.TerminateChildSession(sessionId, wait: false);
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

    private void ConnectCore(string operationMessage, bool hideAfterLogin)
    {
        var existingSessionId = ChildSessionNativeMethods.TryGetChildSessionId();
        if (CommandLineOptions.Instance.UpgradeSession is { IsReleased: false } binding) binding.VerifyExisting(existingSessionId);
        var window = EnsureDesktopWindow();
        if (hideAfterLogin && !_automationKeepMinimized)
        {
            // RDP 控件要显示过才能连接，但不能打断用户正在做的事
            _hideAfterLogin = !window.IsVisible;
            window.ShowActivated = false;
            window.Show();
            window.ShowActivated = true;
        }
        else
        {
            ShowDesktopWindow(window);
        }

        if (window.RdpHost.ConnectedState == 0)
        {
            _isInitialConnection = existingSessionId is null;
            _initialConnectionRetriesRemaining = _isInitialConnection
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
        _desktopWindow.Activated += OnDesktopWindowActivated;
        _desktopWindow.RdpHost.ConnectionStarting += OnRdpConnectionStarting;
        _desktopWindow.RdpHost.ConnectionFailed += OnRdpConnectionFailed;
        _desktopWindow.RdpHost.LoginCompleted += OnRdpLoginCompleted;
        _desktopWindow.RdpHost.SetSmartSizing(_config.SmartSizingEnabled);
        _desktopWindow.RdpHost.SetSendSystemShortcutsToRemote(SendSystemShortcutsToRemote);
        _desktopWindow.RdpHost.SetAudioMuted(AudioMuted);
        _desktopWindow.RdpHost.UseDesktopCloneCredential = _config.UseDesktopCloneCredential;
        return _desktopWindow;
    }

    /// <summary>
    /// 保存桌面分身登录凭据，下次建立 RDP 连接时自动使用。
    /// </summary>
    internal void SaveCredential(ChildSessionCredential credential)
    {
        RequireEditableWindowsSignIn();
        if (_config.UseDesktopCloneCredential)
        {
            ChildSessionCredentials.Save(credential.UserName, credential.Password);
        }
        else
        {
            ChildSessionCredentialStore.Save(credential);
        }

        HasSavedCredential = true;
        _config.UseSavedWindowsSignIn = true;
        _config.RequiresPassword = null; // Only Windows can confirm the next login.
        _desktopWindow?.RdpHost.UseSavedWindowsSignIn = true;
        RefreshState(string.Format(T("Saved {0} for the next connection."), WindowsSignInTarget));
    }

    /// <summary>
    /// 请用户输入一次 Windows 用户名和密码并保存，之后打开桌面分身时自动登录。
    /// </summary>
    /// <param name="owner">输入框所属的窗口</param>
    /// <returns>是否已保存；用户取消时为 false</returns>
    /// <exception cref="InvalidOperationException">用户名或密码为空，或保存失败</exception>
    public bool PromptAndSaveCredential(Window? owner)
    {
        RequireEditableWindowsSignIn();
        var credential = ChildSessionCredentialStore.Prompt(
            owner is null ? IntPtr.Zero : new WindowInteropHelper(owner).Handle,
            ChildSessionCredentialStore.GetDefaultUserName(), WindowsSignInTarget);
        if (credential is null)
        {
            return false;
        }

        if (string.IsNullOrWhiteSpace(credential.UserName) || string.IsNullOrEmpty(credential.Password))
        {
            throw new InvalidOperationException("用户名和密码都不能为空。");
        }

        SaveCredential(credential);
        return true;
    }

    /// <summary>
    /// 清除已保存的桌面分身登录凭据，恢复为 RDP 默认的登录方式。
    /// </summary>
    public void ClearSavedCredential()
    {
        RequireEditableWindowsSignIn();
        if (_config.UseDesktopCloneCredential)
        {
            ChildSessionCredentials.Forget();
        }
        else
        {
            ChildSessionCredentialStore.Delete();
        }

        HasSavedCredential = false;
        _config.UseSavedWindowsSignIn = false;
        _config.RequiresPassword = null;
        _desktopWindow?.RdpHost.UseSavedWindowsSignIn = false;
        RefreshState(string.Format(T("Removed {0}."), WindowsSignInTarget));
    }

    private bool HasWindowsSignIn()
    {
        try
        {
            return ChildSessionCredentials.IsPresent(_config);
        }
        catch (Exception exception) when (exception is Win32Exception or InvalidOperationException)
        {
            _logger.LogWarning(exception, "读取已保存的桌面分身登录密码失败，将使用默认登录方式");
            return false;
        }
    }

    /// <summary>Check again at the point of use, even if an older menu is open.</summary>
    private void RequireEditableWindowsSignIn()
    {
        ThrowIfDisposed();
        if (!CanManageSavedCredential)
        {
            throw new InvalidOperationException(T("Use Set up BetterGI RDP login to change the verified sign-in."));
        }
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
    /// 用户主动请求检查时收集 Windows 环境结论，供问题诊断使用。
    /// 这些检查全部是只读的，不会修改系统设置。
    /// </summary>
    public void RefreshEnvironmentCheck()
    {
        ThrowIfDisposed();
        _environmentIssues = ChildSessionEnvironmentCheck.Collect();

        foreach (var issue in _environmentIssues)
        {
            _logger.LogWarning(
                "桌面分身环境检查：{IssueTitle}。{IssueSummary}",
                issue.Title,
                issue.Summary);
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

    /// <summary>
    /// 用户正在使用窗口，登录完成后不再自动收起。
    /// </summary>
    private void OnDesktopWindowActivated(object? sender, EventArgs e) => _hideAfterLogin = false;

    /// <summary>
    /// 根据连接后经过的时间判断是否停在输入密码的界面。
    /// </summary>
    private void UpdatePasswordPrompt()
    {
        if (!_isLoginPending || _config.UnattendedWindowsSignIn ||
            _desktopWindow?.RdpHost.TransportConnected != true)
        {
            return;
        }

        _connectedAtUtc ??= DateTime.UtcNow;
        if (DateTime.UtcNow - _connectedAtUtc >= PasswordPromptDelay)
        {
            IsWaitingForPassword = true;
        }
    }

    /// <summary>
    /// 开始或结束一次登录，重新判断是否需要输入密码。
    /// </summary>
    /// <param name="isPending">是否正在等待登录完成</param>
    private void ResetLogin(bool isPending)
    {
        _isLoginPending = isPending;
        _connectedAtUtc = null;
        IsWaitingForPassword = false;
    }

    private void OnRdpConnectionStarting(object? sender, EventArgs e)
    {
        ResetLogin(isPending: true);
        if (ChildSessionNativeMethods.TryGetChildSessionId(out var sessionId))
        {
            _ownership.BeginConnection(sessionId);
        }
        else
        {
            _ownership.CancelConnection();
        }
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

        _ownership.CancelConnection();
        _lastConnectionFailure = e;
        ResetLogin(isPending: false);

        if (e.CredentialRejected)
        {
            // The host blocks automatic reuse. Preserve the entry so the
            // user can inspect it and decide whether to change it.
            _config.RequiresPassword = true;
            _pendingRdpSettingChanges = RdpSettingChange.None;
            _rdpSettingsReconnectRetriesRemaining = 0;
            CompleteConnectionFailure(new ChildSessionConnectionFailedEventArgs(
                e.Message + Environment.NewLine +
                T("Windows rejected the saved sign-in. The password in Credential Manager is unchanged."),
                e.ErrorCode,
                e.ExtendedErrorCode, credentialRejected: true));
            return;
        }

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

        if (_isInitialConnection
            && _initialConnectionRetriesRemaining > 0
            && !_connectionRetryInProgress)
        {
            RetryInitialConnectionAsync(e);
            return;
        }

        CompleteConnectionFailure(e);
    }

    // 使用 OnLoginComplete 等待实际登录完成，避免依赖固定时长的延时。
    private void OnRdpLoginCompleted(object? sender, EventArgs e)
    {
        _signInTime.Stop();
        _logger.LogInformation("Windows signed in after {ElapsedMs} ms.", _signInTime.ElapsedMilliseconds);

        // Capture before any await: a delayed callback must not launch a newer
        // operation or clear the newer connection's pending state in finally.
        // 记住这次有没有让用户输入密码，设置定时时据此提醒
        UpdatePasswordPrompt();
        _config.RequiresPassword = IsWaitingForPassword;
        ResetLogin(isPending: false);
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

        _isInitialConnection = false;
        if (_hideAfterLogin)
        {
            _hideAfterLogin = false;
            if (!_automationKeepMinimized)
            {
                _desktopWindow?.Hide();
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
            if (_disposed || !_isInitialConnection)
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
        _ownership.CancelConnection();
        // 统一在这里补充诊断，让「重试耗尽」和「连接超时」两条失败路径给出同样的信息。
        var diagnosed = new ChildSessionConnectionFailedEventArgs(
            $"{e.Message}{BuildFailureDiagnosis()}",
            e.ErrorCode,
            e.ExtendedErrorCode);
        _lastConnectionFailure = diagnosed;
        _isInitialConnection = false;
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
    /// 连接失败后的补充诊断：报告是否存在桌面分身会话，并附上已有的主动检查结论。
    /// 此处只读取缓存，不触发环境检查。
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
