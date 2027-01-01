using System.Runtime.ExceptionServices;
using System;
using System.IO;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Threading;
using BetterGenshinImpact.Core.Input;
using BetterGenshinImpact.Core.Config;
using BetterGenshinImpact.GameTask;
using BetterGenshinImpact.GameTask.Common;
using BetterGenshinImpact.GameTask.NavigationBaseline;
using BetterGenshinImpact.GameTask.NavigationReset;
using BetterGenshinImpact.GameTask.Runtime;
using BetterGenshinImpact.Helpers;
using BetterGenshinImpact.Service.ChildSession;
using BetterGenshinImpact.Service.GameHosting;
using BetterGenshinImpact.Service.I18n;
using BetterGenshinImpact.Service.Interface;
using Fischless.GameCapture;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace BetterGenshinImpact.Service.ExternalControl;

/// <summary>Opt-in RDP lifecycle commands, separate from the existing fixed pilot ownership protocol.</summary>
public sealed partial class ExternalControlService
{
    /// <summary>Current bounded game-start/stop operation; replacement waits for it to finish.</summary>
    private Task? _automationOperation;
    /// <summary>Cancel game startup before a requested cooperative stop.</summary>
    private CancellationTokenSource? _automationCancellation;
    /// <summary>Prevent completion of an older cancelled operation from overwriting new status.</summary>
    private int _automationGeneration;
    /// <summary>Machine-readable lifecycle state of this child.</summary>
    private string _automationState = "idle";
    /// <summary>Last lifecycle failure reported without a modal dialog.</summary>
    private string? _automationError;
    /// <summary>Read once per process so replacement clients can verify the loaded installation.</summary>
    private readonly Lazy<string> _assemblySha256 = new(ReadAssemblyHash);

    /// <summary>Pure boundary check shared by startup and pipe entry points.</summary>
    internal static string? AutomationTargetError(string command, bool enabled, bool isRoot, bool isRemoteChild)
    {
        if (!enabled) return "automation_disabled";
        var rootCommand = command is "startChildSession" or "cancelChildStart" or "minimizeChildSession"
            or "showChildSession" or "launchChildCommand" or "resumeRootAfterUpgrade";
        return rootCommand ? isRoot ? null : "primary_required" : isRemoteChild ? null : "rdp_child_required";
    }

    /// <summary>Start/attach Genshin only within an explicitly automated, actual RDP child.</summary>
    public void BeginAutomatedGameStart()
    {
        var desktop = RequireAutomatedGameStart();
        _ = StartAutomationOperation("starting_game", "game_ready", TimeSpan.FromSeconds(60), async token =>
        {
            var service = _serviceProvider.GetRequiredService<GameRuntimeService>();
            var runtime = desktop ? await service.StartDesktopAutomationAsync(token) : await service.StartAsync(token);
            token.ThrowIfCancellationRequested();
            if (runtime is null) throw new InvalidOperationException("The configured Genshin game could not be launched or attached.");
        });
    }

    /// <summary>Honor an explicit game verb on a legacy worker shortcut once the control endpoint is running.</summary>
    internal void StartFromWorkerShortcut()
    {
        try
        {
            BeginAutomatedGameStart();
        }
        catch (InvalidOperationException exception)
        {
            // An active start owns its status and cancellation. Do not duplicate or supersede it.
            if (_automationOperation is not { IsCompleted: false })
            {
                _automationState = "failed";
                _automationError = exception.Message;
            }
            _logger.LogWarning(exception, "The worker declined the startup command.");
        }
    }

    /// <summary>Admit startup only on the idle RDP worker before marking this operation active.</summary>
    private bool RequireAutomatedGameStart()
    {
        ThrowIfRestartReserved();
        if (AutomationTargetError("startChildGame", CommandLineOptions.Instance.AutomationMode,
                _instances.Context.IsRoot, IsRemoteChildTarget()) is { } error)
            throw new InvalidOperationException(error);
        if (_automationOperation is { IsCompleted: false })
            throw new InvalidOperationException("A lifecycle operation is already active.");
        var desktop = _serviceProvider.GetRequiredService<IConfigService>().Get().CaptureMode == nameof(CaptureModes.DesktopDc);
        // Only explicit idle startup may request foreground; active owners must never be refocused.
        if (desktop && IsRestartBusy())
            throw new InvalidOperationException("Stop active tasks before automated DesktopDc startup.");
        return desktop;
    }

    /// <summary>
    /// Admit the authenticated host request on the worker's UI thread, then
    /// wait until this account has entered the game or that operation fails.
    /// </summary>
    internal async Task OpenAutomatedGameAsync(string? switchTo, CancellationToken ct)
    {
        var outcome = await Application.Current.Dispatcher.InvokeAsync(() =>
        {
            ct.ThrowIfCancellationRequested();
            var desktop = RequireAutomatedGameStart();
            return StartAutomationOperation("starting_game", "game_ready", TimeSpan.FromSeconds(75), token =>
                _serviceProvider.GetRequiredService<GameEntryService>().OpenAsync(switchTo, desktop, token), ct);
        }).Task.Unwrap().ConfigureAwait(false);

        if (outcome is not null)
        {
            ExceptionDispatchInfo.Throw(outcome);
        }
    }

    /// <summary>Dispatch fast control requests; long connection/start/stop work is polled through status.</summary>
    private async Task<ExternalControlResponse> HandleAutomationAsync(ExternalControlRequest request, CancellationToken token)
    {
        if (AutomationTargetError(request.Command!, CommandLineOptions.Instance.AutomationMode,
                _instances.Context.IsRoot, IsRemoteChildTarget()) is { } error)
            return ExternalControlResponse.Failure(request.RequestId, error, "The automation mode or instance role does not permit this command.");
        if (request.Command == "resumeRootAfterUpgrade")
            return await ResumeRootAfterUpgradeAsync(request, token).ConfigureAwait(false);
        var dispatcher = Application.Current?.Dispatcher;
        if (dispatcher is null || dispatcher.HasShutdownStarted)
            return ExternalControlResponse.Failure(request.RequestId, "ui_unavailable", "The lifecycle dispatcher is unavailable.");
        try
        {
            await dispatcher.InvokeAsync(async () =>
            {
                ThrowIfRestartReserved();
                if (_instances.Context.IsRoot)
                {
                    var child = _serviceProvider.GetRequiredService<ChildSessionService>();
                    switch (request.Command)
                    {
                        case "startChildSession": child.BeginAutomationStart(request.ChildStartupMode, request.ChildAccountId); break;
                        case "cancelChildStart": child.CancelAutomationStart(); break;
                        case "minimizeChildSession": child.MinimizeWindow(); break;
                        case "showChildSession": child.ShowWindow(); break;
                        case "launchChildCommand":
                            await child.LaunchStandardCommandAsync(checked((uint)request.ChildSessionId!.Value),
                                request.ExecutablePath!, request.Arguments!, request.WorkingDirectory!);
                            break;
                    }
                }
                else if (request.Command == "startChildGame") BeginAutomatedGameStart();
                else if (request.Command == "stopAutomationTasks") BeginAutomatedStop();
                else if (request.Command == "startAgentStream") BeginAgentStream(request.EnableInput == true, request.ObservationProfile, request.ExperimentalQueuedStepApplications == true);
                else if (request.Command == "stopAgentStream") StopAgentStream();
                else if (request.Command == "setCaptureMode") BeginCaptureModeSwitch(request.CaptureMode!.Value,
                    request.ReadbackMode, request.SourceRetention, request.Conversion, request.DesktopDcSourcePolicy);
                else if (request.Command == "startNavigationReset") BeginNavigationReset(request.TargetYawDegrees ?? 0,
                    request.CapturePolicy ?? NavigationResetCapturePolicy.Shared);
                else if (request.Command == "startNavigationBaseline") BeginNavigationBaseline(request.TimingContract ?? NavigationBaselineTiming.V1,
                    request.CapturePolicy ?? NavigationBaselineCapturePolicy.Shared, routeProfile: request.RouteProfile ?? NavigationBaselineTask.ProfileId,
                    continuationFromRunId: request.ContinuationFromRunId, shadowCapture: request.ShadowCapture);
            }, DispatcherPriority.Normal, token).Task.Unwrap().ConfigureAwait(false);
            return new ExternalControlResponse { RequestId = request.RequestId, Success = true,
                Message = "Command dispatched; inspect status or the command runner result to confirm completion.",
                Status = await BuildStatusAsync(token).ConfigureAwait(false) };
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            _logger.LogWarning(exception, "Automation command {Command} failed", request.Command);
            return ExternalControlResponse.Failure(request.RequestId, "automation_command_failed", exception.GetBaseException().Message);
        }
    }

    /// <summary>Cancel tasks through their registered ownership callbacks, release input, and detach without closing Genshin.</summary>
    private void BeginAutomatedStop()
    {
        ThrowIfRestartReserved();
        _automationCancellation?.Cancel();
        _agentStreamOwner.Cancel();
        _navigationResetOwner.Cancel();
        _navigationBaselineOwner.Cancel();
        StartAutomationOperation("stopping", "stopped", TimeSpan.FromSeconds(20), async token =>
        {
            _serviceProvider.GetRequiredService<TaskStopService>().StopAll(TaskStopReason.UserRequested);
            await _serviceProvider.GetRequiredService<GameRuntimeService>().StopAsync().WaitAsync(token);
            await _agentStreamOwner.StopAsync(token);
            await _navigationResetOwner.StopAsync(token);
            await _navigationBaselineOwner.StopAsync(token);
            InputHub.ReleaseAll();
            // StopAsync detaches immediately; task cleanup/finally must finish before replacement.
            while (TaskControl.TaskSemaphore.CurrentCount == 0 || RunnerContext.Instance.IsContinuousRunGroup || IsOwnedTaskRunning())
                await Task.Delay(50, token);
        });
    }

    /// <summary>Use the Home page's stop/start runtime flow for one typed capture setting, without restarting the game.</summary>
    private void BeginCaptureModeSwitch(CaptureModes mode, string? readbackMode, string? sourceRetention, string? conversion,
        string? desktopDcSourcePolicy)
    {
        if (IsRestartBusy()) throw new InvalidOperationException("Stop active tasks and wait for lifecycle completion before changing capture mode.");
        var runtime = _serviceProvider.GetRequiredService<GameRuntimeService>();
        var config = _serviceProvider.GetRequiredService<IConfigService>();
        _ = StartAutomationOperation("changing_capture", "game_ready", TimeSpan.FromSeconds(60), token =>
            CaptureModeSwitch.ReattachAsync(mode,
                mode == CaptureModes.DesktopDc ? config.Get().WgcV2ReadbackMode : readbackMode ?? "blocking",
                sourceRetention, conversion, desktopDcSourcePolicy, TaskControl.TaskSemaphore, runtime.StopAsync,
                // Use the same shared observable config as the Home dropdown,
                // and flush the selected backend before attaching its new runtime.
                (selected, selectedReadback, selectedRetention, selectedConversion, selectedDesktopPolicy) =>
                {
                    var settings = config.Get();
                    settings.CaptureMode = selected.ToString();
                    settings.WgcV2ReadbackMode = selectedReadback;
                    // Omitted new options preserve the same shared settings used by central startup construction.
                    if (selectedRetention is not null) settings.WgcV2SourceRetention = selectedRetention;
                    if (selectedConversion is not null) settings.WgcV2UseCpuConvert = selectedConversion == "cpu";
                    if (selectedDesktopPolicy is not null) settings.DesktopDcSourcePolicy = selectedDesktopPolicy;
                }, config.Flush,
                async ct => await runtime.StartAsync(ct) is not null, token));
    }

    /// <summary>One bounded operation with generation-aware final status; no request timeout leaves untracked work.</summary>
    private Task<Exception?> StartAutomationOperation(string initialState, string completedState, TimeSpan timeout,
        Func<CancellationToken, Task> operation, CancellationToken ct = default)
    {
        ThrowIfRestartReserved();
        _automationCancellation?.Dispose();
        _automationCancellation = ct.CanBeCanceled
            ? CancellationTokenSource.CreateLinkedTokenSource(ct)
            : new CancellationTokenSource();
        _automationCancellation.CancelAfter(timeout);
        var generation = ++_automationGeneration;
        _automationState = initialState;
        _automationError = null;
        var outcome = RunAutomationOperationAsync(operation, _automationCancellation.Token, generation, completedState);
        _automationOperation = outcome;
        return outcome;
    }

    /// <summary>Block lifecycle admission before cancellation or runtime side effects after restart commitment.</summary>
    private void ThrowIfRestartReserved()
    {
        if (_restartReservation.BlocksAdmission || _applicationRestarting)
            throw new InvalidOperationException("This instance has committed to restart; no lifecycle operation was admitted.");
    }

    /// <summary>Observe lifecycle failures and return them to both status readers and callers waiting for account entry.</summary>
    private async Task<Exception?> RunAutomationOperationAsync(Func<CancellationToken, Task> operation,
        CancellationToken token, int generation, string completedState)
    {
        try
        {
            // Always queue before invoking UI-affine work: an async StopAsync may perform
            // synchronous native teardown before its first await. The pipe only waits
            // for admission; its bounded status reader can report busy during teardown.
            var dispatcher = Application.Current.Dispatcher;
            // The operation owns cancellation of its underlying work. Keep tracking it
            // until cleanup completes instead of abandoning it at an outer timeout.
            await ExternalControlLifecycleScheduler.RunAsync(dispatcher, operation, token);
            if (generation != _automationGeneration)
                return new OperationCanceledException(I18nService.Instance.Translate("有更新的启动请求，本次启动已取消。"));
            _automationState = completedState;
            return null;
        }
        catch (Exception exception)
        {
            if (generation != _automationGeneration) return exception;
            _automationState = "failed";
            _automationError = exception is OperationCanceledException
                ? "Lifecycle operation was cancelled or exceeded its deadline."
                : exception.GetBaseException().Message;
            _logger.LogWarning(exception, "Automated lifecycle operation failed");
            return exception;
        }
    }

    /// <summary>Read WPF-owned state on its dispatcher and append process/build readiness data.</summary>
    private Task<ExternalControlStatus> AddAutomationStatusAsync(ExternalControlStatus status, CancellationToken token)
    {
        var result = AddAgentStreamStatus(status) with { NavigationReset = _navigationResetOwner.Snapshot(includeDiagnostics: false),
            NavigationBaseline = _navigationBaselineOwner.Snapshot(),
            AutomationEnabled = CommandLineOptions.Instance.AutomationMode,
            ConfiguredTriggerPolicyVersion = TaskTriggerDispatcher.ConfiguredTriggerPolicyVersion,
            ConfiguredTriggersSuppressed = _serviceProvider.GetRequiredService<TaskTriggerDispatcher>().ConfiguredTriggersSuppressed,
            ChildStartupIntentVersion = _instances.Context.IsRoot ? 1 : 0,
            IdleRestartVersion = 2,
            ReadbackVersion = 1, ReadbackModes = ["blocking", "poll_single_v1"],
            CaptureOptionsVersion = 1, SourceRetentions = ["disabled", "hold-until-readback-v1"], ConversionModes = ["gpu", "cpu"],
            DesktopDcSourcePolicyVersion = 1, DesktopDcSourcePolicies = ["observe-only", "host-acquisition-v1"],
            AppVersion = Global.Version, AssemblySha256 = _assemblySha256.Value };
        var dispatcher = Application.Current?.Dispatcher;
        return ExternalControlStatusCollector.ReadAsync(dispatcher, () =>
        {
            var runtime = _serviceProvider.GetRequiredService<GameRuntimeService>();
            var attached = runtime.Current;
            var settings = _serviceProvider.GetRequiredService<IConfigService>().Get();
            var current = result with { RuntimeRunning = attached is not null, TaskRunning = IsRestartBusy() || runtime.IsStarting,
                AutomationState = _automationState, AutomationError = _automationError,
                CaptureMode = settings.CaptureMode, ConfiguredReadbackMode = settings.WgcV2ReadbackMode,
                EffectiveReadbackMode = GameCaptureSettings.GetReadbackModeName(attached?.Capture),
                ConfiguredSourceRetention = settings.WgcV2SourceRetention,
                ConfiguredConversion = settings.WgcV2UseCpuConvert ? "cpu" : "gpu",
                EffectiveSourceRetention = GameCaptureSettings.GetSourceRetentionName(attached?.Capture),
                EffectiveConversion = GameCaptureSettings.GetConversionName(attached?.Capture),
                ConfiguredDesktopDcSourcePolicy = settings.DesktopDcSourcePolicy,
                EffectiveDesktopDcSourcePolicy = GameCaptureSettings.GetDesktopDcSourcePolicy(attached) };
            if (!_instances.Context.IsRoot) return current;
            var child = _serviceProvider.GetRequiredService<ChildSessionService>();
            child.RefreshState();
            return current with { ChildSessionId = child.ChildSessionId, ChildConnectedState = child.ConnectedState,
                ChildWindowMinimized = child.IsWindowMinimized, AutomationState = child.AutomationState,
                CanPrepareUpgradeResume = current.PuloniaSchedulingHeld && current.UpgradeSessionId.HasValue
                    && attached is null && !IsRestartBusy(upgradeResume: true),
                ChildStartupMode = child.AutomationStartupMode, ChildAccountId = child.AutomationAccountId,
                AutomationError = child.AutomationError };
        }, result, token);
    }

    /// <summary>Fingerprint the staged assembly; empty means readiness cannot be verified.</summary>
    private static string ReadAssemblyHash()
    {
        try
        {
            using var stream = File.OpenRead(typeof(App).Assembly.Location);
            return Convert.ToHexString(SHA256.HashData(stream));
        }
        catch (IOException) { return string.Empty; }
        catch (UnauthorizedAccessException) { return string.Empty; }
    }
}
