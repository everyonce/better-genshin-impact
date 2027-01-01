using BetterGenshinImpact.Core.Config;
using BetterGenshinImpact.Core.Capture;
using BetterGenshinImpact.Core.Input;
using BetterGenshinImpact.Core.Input.Backends.Win32;
using BetterGenshinImpact.Core.Mask;
using BetterGenshinImpact.Helpers;
using BetterGenshinImpact.GameTask.Common;
using BetterGenshinImpact.Service.Instance;
using BetterGenshinImpact.GameTask.Model;
using BetterGenshinImpact.Service.Interface;
using BetterGenshinImpact.Service.I18n;
using BetterGenshinImpact.Service;
using BetterGenshinImpact.View.Windows;
using Fischless.GameCapture;
using Microsoft.Extensions.Logging;
using System;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace BetterGenshinImpact.GameTask.Runtime.Win32;

/// <summary>
/// 本机 Win32 游戏窗口的运行环境：本地原神、Windows 云原神
/// </summary>
public sealed class Win32RuntimeProvider(
    IConfigService configService,
    IMaskWindowDrawingBoard maskWindowDrawingBoard,
    IMaskWindowMapState maskWindowMapState,
    IMaskWindowHost maskWindowHost,
    ILogger<Win32RuntimeProvider> logger)
    : IGameRuntimeProvider
{
    public GameRuntimeKind Kind => GameRuntimeKind.Win32Window;

    /// <summary>
    /// 找到游戏窗口就附着；找不到时，开启了关联启动则启动游戏后附着，否则提示并返回原因
    /// </summary>
    public Task<GameRuntimeAcquisition> AcquireAsync(CancellationToken ct) => AcquireCoreAsync(ct, desktopStartupFocus: false);

    /// <summary>Used only by explicit automated startup while the task gate and runtime start lock are owned.</summary>
    internal Task<GameRuntimeAcquisition> AcquireForDesktopAutomationAsync(CancellationToken ct) => AcquireCoreAsync(ct, desktopStartupFocus: true);

    /// <summary>Find one target; the optional startup action never changes ordinary capture or task focus policy.</summary>
    private async Task<GameRuntimeAcquisition> AcquireCoreAsync(CancellationToken ct, bool desktopStartupFocus)
    {
        var automation = CommandLineOptions.Instance.AutomationMode;
        if (automation && (InstanceBootstrap.Current.Context.InstanceType != BetterGiInstanceType.ChildSession
                           || !System.Windows.Forms.SystemInformation.TerminalServerSession))
            throw new InvalidOperationException("Automated Genshin startup is restricted to the real RDP child.");
        var config = configService.Get();
        var desktop = config.CaptureMode == nameof(CaptureModes.DesktopDc);
        if (desktopStartupFocus && (!automation || !desktop))
            throw new InvalidOperationException("Explicit automated DesktopDc startup is required.");
        var startupPolicy = desktopStartupFocus ? DesktopCapturePolicy.Validate(config.DesktopDcSourcePolicy) : null;
        // Desktop capture observes the already foreground game; it never changes HDR or starts the game.
        if (!desktop) DisableGenshinHdrIfNeeded(config);

        var hWnd = SystemControl.FindGenshinImpactHandle();
        var isLaunched = hWnd == IntPtr.Zero;
        if (hWnd == IntPtr.Zero)
        {
            if (desktop) throw new InvalidOperationException("desktop_capture_target_unavailable");
            var startConfig = config.GenshinStartConfig;
            if (startConfig.LinkedStartEnabled || automation)
            {
                if (automation && (!File.Exists(startConfig.InstallPath)
                    || (!string.Equals(Path.GetFileName(startConfig.InstallPath), "GenshinImpact.exe", StringComparison.OrdinalIgnoreCase)
                        && !string.Equals(Path.GetFileName(startConfig.InstallPath), "YuanShen.exe", StringComparison.OrdinalIgnoreCase))))
                    throw new InvalidOperationException("Configure an existing GenshinImpact.exe or YuanShen.exe path before automated startup.");
                if (string.IsNullOrEmpty(startConfig.InstallPath))
                {
                    return Fail(I18nService.Instance.Translate("没有找到原神的安装路径"));
                }

                if (!File.Exists(startConfig.InstallPath))
                {
                    return Fail(string.Format(I18nService.Instance.Translate("原神启动路径 {0} 不存在，请前往 启动——同时启动原神——原神安装路径 重新进行配置！"),
                        startConfig.InstallPath));
                }

                // 两个设置都只在游戏启动时读取，必须在启动前改
                WindowedOptimizationRegistryHelper.DisableIfEnabled(config, logger, startConfig.InstallPath);
                var autoHdrDisabled = DisableWindowsAutoHdrIfNeeded(config);
                try
                {
                    // 启动参数指定分辨率时游戏会改写自己的注册表，启动前备份，窗口出现后写回
                    var displayRegistryGuard = startConfig.RestoreDisplaySettingsAfterLaunch
                        ? GenshinDisplayRegistryGuard.TryBackup(startConfig.InstallPath, SystemControl.GetGenshinStartArguments(), logger)
                        : null;
                    hWnd = await SystemControl.StartFromLocalAsync(startConfig.InstallPath, ct);
                    displayRegistryGuard?.RestoreAfterLaunch(hWnd);
                }
                finally
                {
                    // After cancellation we may have no window to wait on. The helper
                    // restores Auto HDR immediately if it cannot identify a game process.
                    if (autoHdrDisabled)
                    {
                        RestoreWindowsAutoHdrAfterGameExit(hWnd);
                    }
                }

                if (hWnd == IntPtr.Zero)
                {
                    return GameRuntimeAcquisition.Failure(I18nService.Instance.Translate("已启动原神，但一直没有找到游戏窗口"));
                }
            }

            if (hWnd == IntPtr.Zero)
            {
                return Fail(I18nService.Instance.Translate("未找到原神窗口，请先启动原神！"));
            }
        }

        ct.ThrowIfCancellationRequested();
        if (desktopStartupFocus) await DesktopDcStartupFocus.AcquireAsync(hWnd, ct);
        ct.ThrowIfCancellationRequested();
        if (desktopStartupFocus) CheckDesktopStartupSelection(configService.Get(), startupPolicy!);
        return GameRuntimeAcquisition.Success(AttachTo(hWnd, isLaunched));
    }

    /// <summary>
    /// 提示用户并返回原因。不等待用户关闭提示，否则没有人在电脑前时，后面的启动请求会一直等待
    /// </summary>
    private static GameRuntimeAcquisition Fail(string reason)
    {
        _ = ThemedMessageBox.ErrorAsync(reason);
        return GameRuntimeAcquisition.Failure(reason);
    }

    /// <summary>UI selection may change during read-only confirmation; never attach a different backend or policy.</summary>
    internal static void CheckDesktopStartupSelection(AllConfig config, string expectedPolicy)
    {
        if (config.CaptureMode != nameof(CaptureModes.DesktopDc) || config.DesktopDcSourcePolicy != expectedPolicy)
            throw new InvalidOperationException("desktop_startup_capture_selection_changed");
    }

    /// <summary>
    /// 附着到指定的游戏窗口，手动选窗也走这里。在 UI 线程上调用
    /// </summary>
    /// <param name="hWnd">游戏窗口</param>
    /// <param name="isLaunched">游戏是否刚由 BetterGI 启动，还需要加载和进入</param>
    public GameRuntime AttachTo(nint hWnd, bool isLaunched = false)
    {
        var config = configService.Get();
        var mode = GetCaptureMode(config);
        var desktop = mode == CaptureModes.DesktopDc;
        var policy = desktop ? DesktopCapturePolicy.Validate(config.DesktopDcSourcePolicy) : null;
        // 激活窗口，保证后面能够正常获取窗口信息。DesktopDc only observes an already foreground target.
        if (!desktop) SystemControl.ActivateWindow(hWnd);

        var window = new Win32GameWindow(hWnd);
        IGameCapture? capture = null;
        IDisposable? overlayScope = null;
        try
        {
            if (window.IsMinimized)
            {
                throw new ArgumentException("The game window cannot be minimized");
            }
            if (desktop && !window.IsForeground)
                throw new InvalidOperationException("desktop_capture_target_not_foreground");

            // 先按画面区域构建 SystemInfo：分辨率不合规时在启动截图器之前失败
            var systemInfo = new SystemInfo(window.Viewport, maskWindowDrawingBoard);

            DisableWindowedOptimizationForRunningGame(config, hWnd);
            if (desktop) overlayScope = DesktopCaptureOverlayScope.Acquire(maskWindowHost);
            capture = GameCaptureFactory.Create(mode);
            capture.Start(hWnd, GameCaptureSettings.From(config));
            IInputBackend input = desktop && policy == DesktopCapturePolicy.ObserveOnly
                ? new ObserveOnlyInputBackend() : new Win32InputBackend(hWnd);
            var runtime = new GameRuntime(Kind, window, capture, input, systemInfo,
                maskWindowDrawingBoard, maskWindowMapState, policy, overlayScope) { IsEntering = isLaunched };
            overlayScope = null; // Runtime owns suppression through confirmed capture disposal.

            // 自动查找、关联启动、手动选窗都经过这里；同一个游戏进程只通知一次
            if (!desktop) StarwardPlaytime.TryRecord(window, config.GenshinStartConfig);
            return runtime;
        }
        catch
        {
            capture?.Dispose();
            overlayScope?.Dispose();
            window.Dispose();
            throw;
        }
    }

    /// <summary>
    /// 结束游戏进程：已绑定时只结束绑定窗口所属的进程名
    /// </summary>
    public void CloseGame(GameRuntime? current) => SystemControl.CloseGameProcesses(current?.Window);

    private static CaptureModes GetCaptureMode(AllConfig config)
    {
        try
        {
            return config.CaptureMode.ToCaptureMode();
        }
        catch (Exception)
        {
            config.CaptureMode = CaptureModes.BitBlt.ToString();
            return CaptureModes.BitBlt;
        }
    }

    /// <summary>
    /// 游戏已经在运行时改窗口化优化，只对下次启动生效；这次改到了正在运行的 exe 就提示重启
    /// </summary>
    private void DisableWindowedOptimizationForRunningGame(AllConfig config, nint hWnd)
    {
        if (!WindowedOptimizationRegistryHelper.IsEnabled(config))
        {
            return;
        }

        var runningExePath = SystemControl.GetProcessImagePath(hWnd);
        var changed = WindowedOptimizationRegistryHelper.DisableIfEnabled(config, logger, runningExePath, config.GenshinStartConfig.InstallPath);
        if (runningExePath != null && changed.Contains(runningExePath, StringComparer.OrdinalIgnoreCase))
        {
            logger.LogWarning("Windowed optimization for Genshin has been disabled. Restart the game for reliable BitBlt capture.");
        }
    }

    private void DisableGenshinHdrIfNeeded(AllConfig config)
    {
        if (!config.GenshinStartConfig.AutoDisableGenshinHdrEnabled)
        {
            return;
        }

        if (!GenshinHdrRegistryHelper.TryDisableHdr(out _))
        {
            return;
        }

        // 这行日志可能看不到
        logger.LogWarning("Genshin Impact HDR was enabled and has been turned off automatically. If the game is already running, restart it for the change to take effect.");
    }

    /// <summary>
    /// 由 BetterGI 启动游戏前，临时关闭 Windows 对游戏 exe 的“自动 HDR”。
    /// 游戏内 HDR 关闭时，系统的自动 HDR 仍会把画面转成 HDR，导致截图偏色、识别失败
    /// </summary>
    private bool DisableWindowsAutoHdrIfNeeded(AllConfig config)
    {
        if (!config.GenshinStartConfig.AutoDisableGenshinHdrEnabled)
        {
            return false;
        }

        try
        {
            if (!WindowsAutoHdrRegistryHelper.TryDisableForLaunch(config.GenshinStartConfig.InstallPath, out var message))
            {
                return false;
            }

            logger.LogInformation("Turned off Windows Auto HDR for this game session ({Message}). It will be restored when the game exits.", message);
            return true;
        }
        catch (Exception e)
        {
            logger.LogWarning(e, "Could not turn off Windows Auto HDR.");
            return false;
        }
    }

    /// <summary>
    /// 系统只在游戏启动时读取自动 HDR 设置，游戏进程退出后再写回原值。
    /// 没找到游戏窗口时直接写回；BetterGI 先于游戏退出时由 App.OnExit 写回
    /// </summary>
    private void RestoreWindowsAutoHdrAfterGameExit(nint hWnd)
    {
        var process = hWnd == IntPtr.Zero ? null : SystemControl.GetProcessByHandle(hWnd);
        if (process == null)
        {
            WindowsAutoHdrRegistryHelper.Restore();
            return;
        }

        _ = Task.Run(async () =>
        {
            try
            {
                using (process)
                {
                    await process.WaitForExitAsync();
                }
            }
            catch (Exception e)
            {
                logger.LogDebug(e, "Could not wait for the game process to exit.");
            }

            if (WindowsAutoHdrRegistryHelper.Restore())
            {
                logger.LogInformation("Restored Windows Auto HDR after the game exited.");
            }
        });
    }
}
