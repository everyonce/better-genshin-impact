using BetterGenshinImpact.Pulonia.Models;

namespace BetterGenshinImpact.Service.I18n;

/// <summary>
/// 界面和后台错误信息使用同一个游玩位置名称。
/// </summary>
internal static class GamePlaceExtensions
{
    /// <summary>
    /// 返回当前界面语言下的游玩位置名。
    /// </summary>
    public static string DisplayName(this GamePlace place) => place switch
    {
        GamePlace.Desktop => I18nService.Instance.Translate("桌面分身"),
        GamePlace.Cloud => I18nService.Instance.Translate("云原神"),
        _ => I18nService.Instance.Translate("本机")
    };
}
