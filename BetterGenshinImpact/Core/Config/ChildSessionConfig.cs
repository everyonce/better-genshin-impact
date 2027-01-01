using System;
using CommunityToolkit.Mvvm.ComponentModel;

namespace BetterGenshinImpact.Core.Config;

[Serializable]
public partial class ChildSessionConfig : ObservableObject
{
    /// <summary>
    /// 桌面分身的 RDP 桌面分辨率。旧配置缺少此字段时默认使用 2560 × 1440。
    /// </summary>
    [ObservableProperty]
    private ChildSessionResolution _desktopResolution = ChildSessionResolution.Resolution2560x1440;

    /// <summary>
    /// 桌面分身普通窗口模式的位置（物理像素坐标）。
    /// </summary>
    [ObservableProperty]
    private WindowPositionConfig? _normalWindowPosition;

    /// <summary>
    /// 桌面分身小窗模式的位置（物理像素坐标）。
    /// </summary>
    [ObservableProperty]
    private WindowPositionConfig? _smallWindowPosition;

    /// <summary>
    /// 桌面分身窗口是否置顶。
    /// </summary>
    [ObservableProperty]
    private bool _topmostEnabled = false;

    /// <summary>
    /// RDP 画面是否自适应窗口。关闭时使用 1:1 显示。
    /// </summary>
    [ObservableProperty]
    private bool _smartSizingEnabled = true;

    /// <summary>
    /// 桌面分身窗口是否保持 16:9 宽高比。
    /// </summary>
    [ObservableProperty]
    private bool _keepAspectRatio = true;

    /// <summary>
    /// Alt+Tab、Windows 键等系统组合键是否发送到桌面分身。
    /// </summary>
    [ObservableProperty]
    private bool _sendSystemShortcutsToRemote = true;

    /// <summary>
    /// 桌面分身是否启用游戏鼠标模式。默认使用普通鼠标模式。
    /// </summary>
    [ObservableProperty]
    private bool _gameMouseModeEnabled = false;

    /// <summary>
    /// 桌面分身的 RDP 音频是否静音，不影响主桌面的其他程序。
    /// </summary>
    [ObservableProperty]
    private bool _audioMuted = false;

    /// <summary>
    /// 桌面分身是否处于观看模式。开启后键鼠不会在桌面分身内生效，仅显示画面。
    /// </summary>
    [ObservableProperty]
    private bool _watchModeEnabled = false;

    /// <summary>Allow the local RDP client to use a previously saved Windows sign-in.</summary>
    [ObservableProperty]
    private bool _useSavedWindowsSignIn = true;

    /// <summary>Suppress credential prompts when running minimized, unattended RDP sessions.</summary>
    [ObservableProperty]
    private bool _unattendedWindowsSignIn;

    /// <summary>Opt in to the separately provisioned and verified unattended login.</summary>
    [ObservableProperty]
    private bool _useVerifiedWindowsSignIn;

    /// <summary>
    /// 上次打开桌面分身时是否要用户输入 Windows 密码；还没有打开过时为 null。
    /// </summary>
    [ObservableProperty]
    private bool? _requiresPassword;

    /// <summary>Use the original DesktopClone entry for installations migrated from this fork.</summary>
    [ObservableProperty]
    private bool _useDesktopCloneCredential;
}

public enum ChildSessionResolution
{
    Resolution1920x1080 = 1920,
    Resolution2560x1440 = 2560
}

[Serializable]
public sealed class WindowPositionConfig
{
    public int Left { get; set; }

    public int Top { get; set; }

    public WindowPositionConfig()
    {
    }

    public WindowPositionConfig(int left, int top)
    {
        Left = left;
        Top = top;
    }
}
