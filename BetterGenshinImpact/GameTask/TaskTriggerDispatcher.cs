using BetterGenshinImpact.Core.Config;
using BetterGenshinImpact.Core.Mask;
using BetterGenshinImpact.GameTask.Common;
using BetterGenshinImpact.Helpers;
using BetterGenshinImpact.View;
using Fischless.GameCapture;
using Microsoft.Extensions.Logging;
using OpenCvSharp;
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using BetterGenshinImpact.GameTask.AutoEat;
using BetterGenshinImpact.GameTask.AutoPick;
using BetterGenshinImpact.GameTask.AutoSkip;
using BetterGenshinImpact.GameTask.Common.BgiVision;
using BetterGenshinImpact.GameTask.MapMask.Track;
using BetterGenshinImpact.GameTask.Runtime;
using Fischless.GameCapture.Graphics;
using BetterGenshinImpact.Service;
using BetterGenshinImpact.Service.Instance;
using BetterGenshinImpact.Service.Model;
using BetterGenshinImpact.Service.Model.OverlayMetric;
using Vanara.PInvoke;
using Rect = OpenCvSharp.Rect;

namespace BetterGenshinImpact.GameTask
{
    public class TaskTriggerDispatcher : IDisposable
    {
        private readonly ILogger<TaskTriggerDispatcher> _logger;
        private readonly OverlayMetricsService _metricsService;
        private readonly IMaskWindowHost _maskWindowHost;

        /// <summary>
        /// 配置根，触发器创建时一并传入
        /// </summary>
        private readonly AllConfig _config;

        /// <summary>
        /// 移动轨迹记录，触发器创建时传入，停止截图时结束当前文件
        /// </summary>
        private readonly MapTrackRecorder _mapTrackRecorder;

        /// <summary>Version of the process-lifetime exclusion for configured automatic triggers.</summary>
        public const int ConfiguredTriggerPolicyVersion = 1;

        /// <summary>Automation children exclude configured triggers before the first runtime starts; explicit task leases remain available.</summary>
        public bool ConfiguredTriggersSuppressed { get; }

        private readonly System.Timers.Timer _timer = new();
        private int _inferencePauseCount;
        /// <summary>Opt-in TaskRunner capture suppression, independent of the existing whole-inference pause.</summary>
        private readonly TaskTimerCapturePause _taskCapturePause = new(_locker);
        /// <summary>Bounded retired-cleanup uncertainty; only dispatcher recreation clears it for opt-in admission. No trigger/exception is retained.</summary>
        private string? _retiredDisableFailure;

        /// <summary>Drain timer work before fixed native task input; preserve housekeeping and bind the lease to this runtime.</summary>
        internal Task<IDisposable> PauseTimerCaptureForTaskAsync(GameRuntime runtime, CancellationToken cancellationToken)
        {
            return _taskCapturePause.AcquireAsync(runtime,
                () => ReferenceEquals(_runtime, runtime) && !runtime.IsStopping,
                () =>
                {
                    lock (_leaseLock)
                    {
                        if (!_inTask || _leases.Count != 0)
                            throw new InvalidOperationException("timer_capture_requires_exclusive_task");
                    }
                    // BeginTask only changed the desired state. Finish OnDisabled
                    // under the same tick gate before the native task can send input.
                    _ = SyncTriggerStates(requireDisableSuccess: true);
                }, cancellationToken);
        }

        public IDisposable PauseForInference()
        {
            // Tick 持有此锁执行识别，获取锁后可确保上一帧已结束。
            lock (_locker) _inferencePauseCount++;
            return new InferencePauseLease(this);
        }

        private sealed class InferencePauseLease(TaskTriggerDispatcher owner) : IDisposable
        {
            private int _disposed;
            public void Dispose()
            {
                if (Interlocked.Exchange(ref _disposed, 1) == 0)
                    lock (_locker) owner._inferencePauseCount--;
            }
        }

        /// <summary>
        /// 脚本可以通过 AddTrigger 启用的触发器
        /// </summary>
        private static readonly Dictionary<string, Type> ScriptTriggerTypes = new()
        {
            ["AutoPick"] = typeof(AutoPickTrigger),
            ["AutoSkip"] = typeof(AutoSkipTrigger),
            ["AutoEat"] = typeof(AutoEatTrigger),
        };

        /// <summary>
        /// 本次截图会话的触发器，按优先级从高到低排列。Start 时整体替换，之后不再修改；启停状态由 Tick 或任务截图租约在 _locker 下读写
        /// </summary>
        private volatile List<TriggerSlot> _slots = [];

        /// <summary>
        /// 保护 _inTask 与 _leases。任意线程修改，Tick 在锁内拷贝一份后使用，锁内不做其他事
        /// </summary>
        private readonly object _leaseLock = new();

        /// <summary>
        /// 是否正在执行独立任务。任务中不看用户配置，只运行启用名单里的触发器
        /// </summary>
        private bool _inTask;

        /// <summary>
        /// 任务期间的启用名单，按加入顺序排列
        /// </summary>
        private readonly List<TriggerLease> _leases = [];

        /// <summary>
        /// 上一次截图会话留下的触发器，下一帧或任务截图租约对其中仍处于启用状态的调用 OnDisabled。由 _leaseLock 保护
        /// </summary>
        private readonly List<TriggerSlot> _retiredSlots = [];

        /// <summary>
        /// 当前绑定的运行环境，由 GameRuntimeService 通过 Start / Stop 设置。Tick 线程只读
        /// </summary>
        private volatile GameRuntime? _runtime;

        private static readonly object _locker = new();
        private int _frameIndex = 0;

        private RECT _gameRect = RECT.Empty;
        private bool _prevGameActive;

        /// <summary>
        /// 截图器停止或游戏已退出。由 GameRuntimeService 订阅并停止运行环境
        /// </summary>
        public event EventHandler? UiTaskStopTickEvent;

        /// <summary>
        /// 宿主已有帧的只读旁路通知。帧只在回调期间有效；订阅者必须自行复制且不得阻塞识别调度。
        /// 不改变触发器优先级、截图频率或输入行为。
        /// </summary>
        public event Action<Mat>? FrameCaptured;

        /// <summary>隔离旁路订阅者异常，避免影响既有实时触发器。</summary>
        private void NotifyFrameCaptured(Mat frame)
        {
            if (FrameCaptured is not { } handlers) return;
            foreach (Action<Mat> handler in handlers.GetInvocationList())
            {
                try { handler(frame); }
                catch (Exception exception) { _logger.LogWarning(exception, "A subscriber could not process the captured frame."); }
            }
        }

        private GameUiCategory PrevGameUiCategory = GameUiCategory.Unknown; // 上一个UI类别
        private DateTime PrevGameUiChangeTime = DateTime.Now; // 上一次UI变化时间
        

        /// <summary>Bind the configured-trigger policy to the existing immutable startup context before capture starts.</summary>
        public TaskTriggerDispatcher(
            ILogger<TaskTriggerDispatcher> logger,
            OverlayMetricsService metricsService,
            IMaskWindowHost maskWindowHost,
            AllConfig config,
            MapTrackRecorder mapTrackRecorder,
            InstanceBootstrap? bootstrap = null)
            : this(logger, metricsService, maskWindowHost, config, mapTrackRecorder,
                bootstrap is not null && CommandLineOptions.Instance.AutomationMode,
                bootstrap?.Context.InstanceType ?? BetterGiInstanceType.Primary)
        {
        }

        /// <summary>Construct the same policy from inert startup values for dispatcher lifecycle tests.</summary>
        internal TaskTriggerDispatcher(
            ILogger<TaskTriggerDispatcher> logger,
            OverlayMetricsService metricsService,
            IMaskWindowHost maskWindowHost,
            AllConfig config,
            MapTrackRecorder mapTrackRecorder,
            bool automationMode,
            BetterGiInstanceType instanceType)
        {
            ConfiguredTriggersSuppressed = automationMode && instanceType == BetterGiInstanceType.ChildSession;
            _logger = logger;
            _metricsService = metricsService;
            _maskWindowHost = maskWindowHost;
            _config = config;
            _mapTrackRecorder = mapTrackRecorder;
            _timer.Elapsed += Tick;
            //_timer.Tick += Tick;
        }

        public static TaskTriggerDispatcher Instance()
        {
            return App.GetService<TaskTriggerDispatcher>()
                   ?? throw new InvalidOperationException("Dispatcher is not registered");
        }

        /// <summary>
        /// 兼容旧调用方，从 DI 容器获取调度器；截图器是否已启动应查看当前 GameRuntime
        /// </summary>
        public static TaskTriggerDispatcher? InstanceNullable() => App.GetService<TaskTriggerDispatcher>();

        /// <summary>
        /// 任务开始：进入任务模式并清空启用名单。用户开启的触发器在下一帧停用
        /// </summary>
        public void BeginTask()
        {
            bool changed;
            lock (_leaseLock)
            {
                changed = !_inTask;
                _inTask = true;
                _leases.Clear();
            }

            if (changed)
            {
                RaiseTaskModeChanged(true);
            }
        }

        /// <summary>
        /// 任务结束：退出任务模式并清空启用名单，下一帧按用户配置恢复。重复调用无副作用
        /// </summary>
        public void EndTask()
        {
            bool changed;
            lock (_leaseLock)
            {
                changed = _inTask;
                _inTask = false;
                _leases.Clear();
            }

            if (changed)
            {
                RaiseTaskModeChanged(false);
            }
        }

        /// <summary>
        /// 进入或退出任务模式时触发，参数为是否在任务中。
        /// 在调用 <see cref="BeginTask"/> / <see cref="EndTask"/> 的线程上、锁外触发，订阅方自行切换线程
        /// </summary>
        public event EventHandler<bool>? TaskModeChanged;

        /// <summary>
        /// 是否处于任务模式
        /// </summary>
        public bool IsInTask
        {
            get
            {
                lock (_leaseLock)
                {
                    return _inTask;
                }
            }
        }

        /// <summary>
        /// 通知任务模式变化；订阅方的异常只记录日志，不影响任务的进入和收尾
        /// </summary>
        private void RaiseTaskModeChanged(bool inTask)
        {
            try
            {
                TaskModeChanged?.Invoke(this, inTask);
            }
            catch (Exception e)
            {
                _logger.LogWarning(e, "A task could not handle the mode change.");
            }
        }

        /// <summary>
        /// 任务期间启用一个触发器（加入启用名单）。只接受 "AutoPick"、"AutoSkip"、"AutoEat"。
        /// 同一个触发器在名单里有多条时，使用最后加入那一条的参数。不在任务中时名单不生效
        /// </summary>
        /// <param name="name">触发器名称</param>
        /// <param name="options">脚本传入的参数，AutoPick 为 AutoPickExternalConfig，AutoSkip 为 AutoSkipConfig</param>
        /// <returns>租约，Dispose 时撤销这一条；名称不支持时返回 null。不需要中途撤销的调用方可以忽略返回值</returns>
        public IDisposable? AddTrigger(string name, object? options = null)
        {
            if (!ScriptTriggerTypes.TryGetValue(name, out var triggerType))
            {
                return null;
            }

            var lease = new TriggerLease(this, triggerType, options);
            lock (_leaseLock)
            {
                _leases.Add(lease);
            }

            return lease;
        }

        /// <summary>
        /// 清空启用名单，不销毁任何触发器实例
        /// </summary>
        public void ClearTriggers()
        {
            lock (_leaseLock)
            {
                _leases.Clear();
            }
        }

        /// <summary>
        /// 取当前截图会话中的触发器实例，供诊断等只读场景使用。截图器未启动时返回 null
        /// </summary>
        public T? GetTrigger<T>() where T : class, ITaskTrigger
        {
            foreach (var slot in _slots)
            {
                if (slot.Trigger is T trigger)
                {
                    return trigger;
                }
            }

            return null;
        }

        private void RemoveLease(TriggerLease lease)
        {
            lock (_leaseLock)
            {
                _leases.Remove(lease);
            }
        }

        /// <summary>
        /// 开始调度。运行环境的截图器和输入已由 GameRuntimeService 准备好
        /// </summary>
        public void Start(GameRuntime runtime, int interval = 50)
        {
            ArgumentNullException.ThrowIfNull(runtime);
            ChatUiHotkeyGuard.Reset();
            _runtime = runtime;

            // 创建本次截图会话的触发器，它们在整个会话内只使用这个运行环境。初始全部为停用，第一帧按规则启用。
            // 上一次会话中仍处于启用状态的触发器交给下一帧调用 OnDisabled，清理它们留在遮罩上的内容
            // （退役触发器持有的是旧运行环境，OnDisabled 只能清理借用的遮罩单例）
            var previousSlots = _slots;
            _slots = runtime.IsDesktopCapture ? [] : GameTaskManager.CreateTriggers(runtime, _config, _mapTrackRecorder).Select(t => new TriggerSlot(t)).ToList();
            lock (_leaseLock)
            {
                _retiredSlots.AddRange(previousSlots);
            }

            // 窗口移动、缩放时同步遮罩位置（Tick 中也会轮询）
            runtime.Window.ViewportChanged += OnViewportChanged;

            // 遮罩指标按游戏进程采样，由调度器上报窗口（OverlayMetricsService 不能反向依赖 GameRuntimeService）
            _metricsService.SetGameWindow(runtime.Window);

            // 启动定时器
            _frameIndex = 0;
            _timer.Interval = interval;
            if (!_timer.Enabled)
            {
                _timer.Start();
            }
        }

        /// <summary>
        /// 停止调度。截图器和窗口监听随运行环境一起由 GameRuntimeService 释放
        /// </summary>
        public void Stop()
        {
            _timer.Stop();
            ChatUiHotkeyGuard.Reset();
            var runtime = _runtime;
            if (runtime != null)
            {
                runtime.Window.ViewportChanged -= OnViewportChanged;
                _runtime = null;
            }

            _metricsService.SetGameWindow(null);
            _mapTrackRecorder.Stop();

            _gameRect = RECT.Empty;
            _prevGameActive = false;
            PictureInPictureService.Hide(resetManual: true);
            HtmlMaskWindow.CloseAll();
        }

        public void StartTimer()
        {
            if (!_timer.Enabled)
            {
                _timer.Start();
            }
        }

        public void StopTimer()
        {
            if (_timer.Enabled)
            {
                _timer.Stop();
            }

            ChatUiHotkeyGuard.Reset();
        }

        public void Dispose()
        {
            Stop();
        }

        public void Tick(object? sender, EventArgs e)
        {
            var hasLock = false;
            var tickMetrics = new DispatcherTickMetrics();
            try
            {
                // 上一帧还没处理完时只记录跳过次数，不等待锁；等待时间不应混入本轮处理耗时。
                Monitor.TryEnter(_locker, ref hasLock);
                if (!hasLock)
                {
                    _metricsService?.RecordSkippedTick();
                    // 正在执行时跳过
                    return;
                }
                if (_inferencePauseCount > 0) return;

                var runtime = _runtime;
                if (runtime == null)
                {
                    // Stop 之后残留的一次调度
                    return;
                }

                // 先同步触发器启停状态，再做最小化、前台等判断：游戏在后台时，停用也能及时收尾
                var runnableTriggers = SyncTriggerStates();

                var window = runtime.Window;
                var gameCapture = runtime.Capture;

                // 检查截图器是否在运行、游戏是否已退出
                var alive = window.IsAlive;
                if (!gameCapture.IsCapturing || !alive)
                {
                    if (!ReferenceEquals(_runtime, runtime))
                    {
                        // 本轮调度期间运行环境已被主动停止并释放，不是游戏退出
                        return;
                    }

                    ChatUiHotkeyGuard.Reset();
                    if (alive)
                    {
                        _logger.LogError("Capture service is not initialized!");
                    }
                    else
                    {
                        _logger.LogInformation("The game has exited; BetterGI is stopping the capture service automatically");
                    }

                    PictureInPictureService.Hide(resetManual: true);
                    _maskWindowHost.ReportGameWindow(new GameWindowState(false, false, false, false, default));
                    UiTaskStopTickEvent?.Invoke(sender, e);
                    return;
                }
                
                // 如果是最小化状态，直接不进行截图
                if (window.IsMinimized)
                {
                    ChatUiHotkeyGuard.Reset();
                    PictureInPictureService.Hide();
                    _maskWindowHost.ReportGameWindow(new GameWindowState(true, false, true, false, default));
                    return;
                }

                // 检查游戏是否在前台
                var hasBackgroundTriggerToRun = false;
                var autoSkipConfig = _config.AutoSkipConfig;
                // WebView2 云原神实例始终禁用画中画，不受开关和图像来源配置影响。
                var shouldShowPictureInPicture = runtime.Kind != GameRuntimeKind.WebPage
                                                 && autoSkipConfig.Enabled
                                                 && autoSkipConfig.PictureInPictureEnabled
                                                 && !PictureInPictureService.IsManuallyClosed
                                                 && TaskControl.TaskSemaphore.CurrentCount == 1; // 没有任务持有锁（也就是没有任务正在运行）
                var active = window.IsForeground;
                if (!active)
                {
                    ChatUiHotkeyGuard.Reset();

                    if (_prevGameActive)
                    {
                        Debug.WriteLine("Game window is not in the foreground; stopping screenshots");
                    }

                    // 只上报事实，前台是其他进程时是否隐藏遮罩由遮罩宿主统一判断
                    _maskWindowHost.ReportGameWindow(new GameWindowState(true, false, false,
                        IsForegroundOwnedByBetterGiOrGame(window), default));

                    _prevGameActive = active;

                    // 输入依赖前台时，失焦后只执行后台触发器；
                    // 输入不依赖前台的运行环境（网页版）失焦后照常执行全部触发器
                    if (window.RequiresForeground)
                    {
                        var exclusive = runnableTriggers.FirstOrDefault(t => t.IsExclusive);
                        if (exclusive != null)
                        {
                            hasBackgroundTriggerToRun = exclusive.IsBackgroundRunning;
                        }
                        else
                        {
                            hasBackgroundTriggerToRun = runnableTriggers.Any(t => t.IsBackgroundRunning);
                        }

                        if (!hasBackgroundTriggerToRun && shouldShowPictureInPicture)
                        {
                            hasBackgroundTriggerToRun = true;
                        }

                        if (!hasBackgroundTriggerToRun)
                        {
                            // 没有后台运行的触发器，这次不再进行截图
                            PictureInPictureService.Hide();
                            return;
                        }
                    }
                }
                else
                {
                    PictureInPictureService.Hide(resetManual: true);
                    // 只上报事实，显示、置顶、跟随位置由遮罩宿主去重后决定，不会每帧切 UI 线程
                    _maskWindowHost.ReportGameWindow(new GameWindowState(true, true, false, true,
                        window.Viewport.ScreenRect));

                    _prevGameActive = active;
                    // // 移动游戏窗口的时候同步遮罩窗口的位置,此时不进行捕获
                    if (SyncMaskWindowPosition())
                    {
                        return;
                    }
                }

                var hasEnabledTriggers = runnableTriggers.Count > 0;
                if (!hasEnabledTriggers && !active)
                {
                    // Debug.WriteLine("没有可用的触发器且不处于仅截屏状态, 不再进行截屏");
                    return;
                }

                // The exclusive native task owns its own observations. Keep all
                // trigger/window/liveness housekeeping above; skip only timer
                // capture and its downstream visual work for this exact runtime.
                if (_taskCapturePause.IsPausedFor(runtime)) return;

                // 帧序号自增 1分钟后归零(MaxFrameIndexSecond)
                _frameIndex = (_frameIndex + 1) % (int)(CaptureContent.MaxFrameIndexSecond * 1000d / _timer.Interval);

                var speedTimer = new SpeedTimer();
                // 从真正开始截图处计时，前面的窗口状态检查不计入 BetterGI 本轮处理耗时。
                // 仅在遮罩指标开启时启动采样：未 Begin 时 EndCapture/EndProcessing/Publish 均按设计空转。
                if (_metricsService is { IsEnabled: true })
                {
                    tickMetrics.Begin();
                }
                // 捕获游戏画面
                // Keep frame cleanup scoped before preview/region construction; pooled Mat disposal is idempotent.
                var captureAttempt = GameCaptureReadbackConsumer.Capture(gameCapture, false, out _);
                using var captureFrame = captureAttempt.Frame;
                var bitmap = captureFrame?.Frame;
                tickMetrics.EndCapture();
                speedTimer.Record("Screenshot");

                // Explicit pending work has no pixels; skip this tick quietly without updating visual trigger state.
                if (captureAttempt.Outcome == GameCaptureAttemptOutcome.ReadbackPending) return;

                if (bitmap == null)
                {
                    _logger.LogWarning("Screenshot failed!");
                    return;
                }

                if (shouldShowPictureInPicture && !active)
                {
                    PictureInPictureService.Update(bitmap);
                }
                else
                {
                    PictureInPictureService.Hide();
                }

                NotifyFrameCaptured(bitmap);

                // 循环执行所有触发器 有独占状态的触发器的时候只执行独占触发器
                using var content = new CaptureContent(bitmap, _frameIndex, _timer.Interval, runtime.SystemInfo);
                ChatUiHotkeyGuard.UpdateVisualState(Bv.DetectChatUi(content.CaptureRectArea));

                if (!hasEnabledTriggers)
                {
                    return;
                }

                var needRunTriggers = new List<ITaskTrigger>(); // 最终要执行的触发器列表
                var exclusiveTrigger = runnableTriggers.FirstOrDefault(t => t.IsExclusive);
                if (exclusiveTrigger != null)
                {
                    needRunTriggers.Add(exclusiveTrigger);
                }
                else
                {
                    IEnumerable<ITaskTrigger> runningTriggers = runnableTriggers;
                    if (hasBackgroundTriggerToRun)
                    {
                        runningTriggers = runningTriggers.Where(t => t.IsBackgroundRunning);
                    }

                    needRunTriggers.AddRange(runningTriggers);
                }

                if (needRunTriggers.Count > 0)
                {
                    // 判断当前UI
                    content.CurrentGameUiCategory = Bv.WhichGameUiForTriggers(content.CaptureRectArea);
                    
                    if (content.CurrentGameUiCategory != PrevGameUiCategory)
                    {
                        PrevGameUiChangeTime = DateTime.Now;
                    }

                    foreach (var trigger in needRunTriggers)
                    {
                        if ((PrevGameUiCategory != content.CurrentGameUiCategory || (DateTime.Now - PrevGameUiChangeTime).TotalSeconds <= 30) // UI变化了后的30s内则所有触发器执行一遍
                            || trigger.SupportsGameUiCategory(content.CurrentGameUiCategory))
                        {
                            trigger.OnCapture(content);
                            speedTimer.Record(trigger.Name);
                        }
                    }

                    PrevGameUiCategory = content.CurrentGameUiCategory;
                }

                speedTimer.DebugPrint();
            }
            finally
            {
                tickMetrics.EndProcessing();

                if (hasLock)
                {
                    Monitor.Exit(_locker);
                }

                if (tickMetrics.IsEnabled)
                {
                    // 释放调度锁后再发布指标，避免 UI 订阅回调参与实时触发器锁竞争。
                    tickMetrics.Publish(_metricsService);
                }
            }
        }

        /// <summary>
        /// 算出每个触发器本帧的状态，与上一帧不同时调用 OnEnabled / OnDisabled。由 Tick 或任务截图租约调用（持有 _locker）。
        /// <para>规则：任务中只看启用名单，同一个触发器取最后加入那一条的参数；不在任务中只看用户配置。</para>
        /// </summary>
        /// <returns>本帧可以调用 OnCapture 的触发器，按优先级排列。暂停计数大于 0 时为空</returns>
        private List<ITaskTrigger> SyncTriggerStates(bool requireDisableSuccess = false)
        {
            // Timer ticks retain best-effort cleanup. Task admission rejects any
            // failed disable, after giving every remaining trigger its cleanup.
            string? disableFailure = null;
            bool inTask;
            TriggerLease[] leases;
            TriggerSlot[] retiredSlots;
            lock (_leaseLock)
            {
                inTask = _inTask;
                leases = [.. _leases];
                retiredSlots = [.. _retiredSlots];
                _retiredSlots.Clear();
            }

            // 上一次截图会话留下的触发器：只做收尾，不再运行
            foreach (var slot in retiredSlots)
            {
                if (slot.IsActive)
                {
                    slot.IsActive = false;
                    slot.Options = null;
                    var failure = InvokeSafely(slot.Trigger, nameof(ITaskTrigger.OnDisabled), static t => t.OnDisabled());
                    slot.DisableFailure = failure is null ? null : DescribeDisableFailure(failure);
                }
                // Retired callbacks cannot later demonstrate successful cleanup.
                // Keep only bounded text, never the discarded trigger/exception.
                _retiredDisableFailure ??= slot.DisableFailure;
            }
            disableFailure = _retiredDisableFailure;

            var slots = _slots;
            var disabledByUser = false;
            var activeTriggers = new List<ITaskTrigger>(slots.Count);
            foreach (var slot in slots)
            {
                var trigger = slot.Trigger;
                bool shouldBeActive;
                object? options = null;
                if (inTask)
                {
                    var lease = FindLastLease(leases, trigger.GetType());
                    shouldBeActive = lease != null;
                    options = lease?.Options;
                }
                else
                {
                    // Ending an owned task must not reactivate user-configured input in an automation child.
                    // Keep preferences intact and leave task leases, capture, and liveness housekeeping unchanged.
                    shouldBeActive = !ConfiguredTriggersSuppressed && trigger.IsEnabledByConfig;
                }

                // 参数按引用比较；参数变了等同于重新启用，运行状态随之重置
                if (shouldBeActive != slot.IsActive || !ReferenceEquals(options, slot.Options))
                {
                    if (slot.IsActive)
                    {
                        var failure = InvokeSafely(trigger, nameof(ITaskTrigger.OnDisabled), static t => t.OnDisabled());
                        slot.DisableFailure = failure is null ? null : DescribeDisableFailure(failure);
                        disabledByUser |= !shouldBeActive && !inTask;
                    }

                    slot.IsActive = shouldBeActive;
                    slot.Options = options;
                    if (shouldBeActive)
                    {
                        InvokeSafely(trigger, nameof(ITaskTrigger.OnEnabled), t => t.OnEnabled(options));
                    }

                    _logger.LogDebug("Real-time trigger {Name} {State}", trigger.Name, shouldBeActive ? "Enabled" : "Disabled");
                }

                // A normal Tick can finish this transition before strict task
                // admission gets the gate. Inactivity alone does not prove cleanup.
                disableFailure ??= slot.DisableFailure;

                if (slot.IsActive)
                {
                    activeTriggers.Add(trigger);
                }
            }

            if (disabledByUser)
            {
                // 用户关闭了触发器：擦掉留在遮罩上的识别结果。任务开始、结束时的清理由 TaskRunner 负责
                _runtime?.MaskWindowDrawingBoard.ClearAll();
            }

            if (requireDisableSuccess && disableFailure is not null)
                throw new InvalidOperationException("timer_capture_trigger_disable_failed", new InvalidOperationException(disableFailure));

            // 暂停（热键、战斗、传送、选 F 选项等）：本帧不调用任何 OnCapture，触发器状态保留
            if (RunnerContext.Instance.AutoPickTriggerStopCount > 0)
            {
                return [];
            }

            return activeTriggers;
        }

        private static TriggerLease? FindLastLease(TriggerLease[] leases, Type triggerType)
        {
            for (var i = leases.Length - 1; i >= 0; i--)
            {
                if (leases[i].TriggerType == triggerType)
                {
                    return leases[i];
                }
            }

            return null;
        }

        /// <summary>
        /// 回调抛出的异常只记日志，不影响其他触发器，也不影响状态迁移
        /// 返回异常供显式任务准入检查；普通 Tick 忽略返回值，保持原有尽力收尾行为。
        /// </summary>
        private Exception? InvokeSafely(ITaskTrigger trigger, string callbackName, Action<ITaskTrigger> callback)
        {
            try
            {
                callback(trigger);
                return null;
            }
            catch (Exception e)
            {
                _logger.LogError(e, "Real-time trigger {Name} failed during {Callback}", trigger.Name, callbackName);
                return e;
            }
        }

        /// <summary>Retain bounded type/message evidence without Exception.Data or custom object references.</summary>
        private static string DescribeDisableFailure(Exception error)
        {
            var type = error.GetType().Name;
            var message = error.Message;
            return $"{type[..Math.Min(type.Length, 96)]}: {message[..Math.Min(message.Length, 192)]}";
        }

        /// <summary>
        /// 一个触发器实例，以及它上一帧的启停状态和参数。由 Tick 或任务截图租约在 _locker 下读写
        /// </summary>
        private sealed class TriggerSlot(ITaskTrigger trigger)
        {
            public ITaskTrigger Trigger { get; } = trigger;

            public bool IsActive { get; set; }

            public object? Options { get; set; }

            /// <summary>Last failed disable, cleared only after this exact slot's later OnDisabled succeeds; normal Tick ignores it.</summary>
            public string? DisableFailure { get; set; }
        }

        /// <summary>
        /// 启用名单中的一条。Dispose 时从名单中删除，重复调用无副作用
        /// </summary>
        private sealed class TriggerLease(TaskTriggerDispatcher owner, Type triggerType, object? options) : IDisposable
        {
            public Type TriggerType { get; } = triggerType;

            public object? Options { get; } = options;

            public void Dispose() => owner.RemoveLease(this);
        }

        /// <summary>
        /// / 移动游戏窗口的时候同步遮罩窗口的位置
        /// </summary>
        /// <returns></returns>
        private bool SyncMaskWindowPosition()
        {
            var runtime = _runtime;
            if (runtime == null)
            {
                return false;
            }

            var currentRect = runtime.Window.Viewport.ScreenRect;
            if (_gameRect == RECT.Empty)
            {
                _gameRect = new RECT(currentRect);
                runtime.SystemInfo.CaptureAreaRect = currentRect;
            }
            else if (_gameRect != currentRect)
            {
                // // 后面大概可以取消掉这个判断，支持随意移动变化窗口 —— 现在已经可以取消了，但是一些Assets要重新加载
                // if ((_gameRect.Width != currentRect.Width || _gameRect.Height != currentRect.Height)
                //     && !SizeIsZero(_gameRect) && !SizeIsZero(currentRect))
                // {
                //     _logger.LogError("► 游戏窗口大小发生变化 {W}x{H}->{CW}x{CH}, 自动重启截图器中...", _gameRect.Width, _gameRect.Height, currentRect.Width, currentRect.Height);
                //     UiTaskStopTickEvent?.Invoke(null, EventArgs.Empty);
                //     UiTaskStartTickEvent?.Invoke(null, EventArgs.Empty);
                //     _logger.LogInformation("► 游戏窗口大小发生变化，截图器重启完成！");
                // }

                if ((_gameRect.Width != currentRect.Width || _gameRect.Height != currentRect.Height) && !SizeIsZero(_gameRect) && !SizeIsZero(currentRect))
                {
                    _logger.LogError("► Game window size changed from {W}x{H} to {CW}x{CH}; the capture service does not need to restart.", _gameRect.Width, _gameRect.Height, currentRect.Width, currentRect.Height);
                }

                _gameRect = new RECT(currentRect);
                runtime.SystemInfo.CaptureAreaRect = currentRect;
                // 遮罩和 HTML 遮罩的位置由遮罩宿主统一跟随
                var window = runtime.Window;
                var active = window.IsForeground;
                _maskWindowHost.ReportGameWindow(new GameWindowState(
                    runtime.Capture.IsCapturing,
                    active,
                    window.IsMinimized,
                    active || IsForegroundOwnedByBetterGiOrGame(window),
                    currentRect));
                return true;
            }

            return false;
        }

        private bool SizeIsZero(RECT rect)
        {
            return rect.Width == 0 || rect.Height == 0;
        }

        /// <summary>
        /// 游戏窗口移动或缩放（由 IGameWindow 在 UI 线程上通知）
        /// </summary>
        private void OnViewportChanged(object? sender, EventArgs e)
        {
            SyncMaskWindowPosition();
        }

        /// <summary>
        /// 游戏不在前台时，前台窗口属于 BetterGI 自身或游戏进程（或者没有前台窗口）就保留遮罩。
        /// 按进程 ID 判断，另一个 BetterGI 实例在前台时本实例的遮罩会隐藏，避免多个置顶遮罩叠在一起
        /// </summary>
        private static bool IsForegroundOwnedByBetterGiOrGame(IGameWindow window)
        {
            // 网页版最小化后仍在运行，但桌面上已经没有画面，不保留遮罩
            if (User32.IsIconic(window.Handle))
            {
                return false;
            }

            var foreground = User32.GetForegroundWindow();
            if (foreground.IsNull)
            {
                return true;
            }

            _ = User32.GetWindowThreadProcessId(foreground, out var pid);
            return pid == 0 || pid == (uint)Environment.ProcessId || pid == (uint)window.ProcessId;
        }
    }
}
